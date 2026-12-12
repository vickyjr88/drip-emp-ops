import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Expense, ExpenseCategory, JournalSource, Prisma } from '@prisma/client';
import { nextReference, retryOnDuplicateReference } from '../common/next-reference';
import { containsAny, paginate, searchOr } from '../common/pagination.util';
import { localDateKey } from '../daily-report/daily-report.window';
import { DEFAULT_ACCOUNT_CODES } from '../ledger/default-accounts';
import { LedgerService } from '../ledger/ledger.service';
import { PrismaService } from '../prisma/prisma.service';
import { MAX_RANGE_DAYS, daysInRange } from '../sales-report/sales-report.metrics';
import { CreateExpenseDto, ExpenseQueryDto, ExpenseSummaryQueryDto, UpdateExpenseDto } from './dto/expense.dto';
import { EXPENSE_ACCOUNT_CODES, EXPENSE_LABELS } from './expense.accounts';
import { defaultFrom, isRealDay, summarise } from './expense.metrics';

type Tx = Prisma.TransactionClient;
/** The parts of an expense the books depend on. A change to any of them means a new ledger entry. */
type Money = { spentOn: string; category: ExpenseCategory; amountKes: number; bankAccountId: string | null; pettyCashBoxId: string | null; storeId: string | null };

const toDate = (day: string) => new Date(`${day}T00:00:00Z`);
const toDay = (date: Date) => date.toISOString().slice(0, 10);
const describe = (category: ExpenseCategory, note: string | null) => [EXPENSE_LABELS[category], note].filter(Boolean).join(' — ');
const moneyOf = (row: Expense): Money => ({
  spentOn: toDay(row.spentOn), category: row.category, amountKes: Number(row.amountKes),
  bankAccountId: row.bankAccountId, pettyCashBoxId: row.pettyCashBoxId, storeId: row.storeId,
});

/**
 * The shop's everyday costs, keyed in by hand and posted to the ledger as they are saved: the expense account for the category is debited,
 * and the account or petty cash box that paid is credited. The expense and its entry are written together or not at all.
 */
@Injectable()
export class ExpenseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  async create(dto: CreateExpenseDto, createdBy: string) {
    this.checkSpentOn(dto.spentOn);
    const note = dto.note?.trim() || null;
    const row = await this.write(async (tx) => {
      const money = await this.settle(tx, {
        spentOn: dto.spentOn, category: dto.category, amountKes: dto.amountKes,
        bankAccountId: dto.bankAccountId || null, pettyCashBoxId: dto.pettyCashBoxId || null, storeId: dto.storeId || null,
      }, { isNew: true, shopLeftOut: dto.storeId === undefined });
      const made = await tx.expense.create({ data: { ...this.columns(money), note, createdBy } });
      return tx.expense.update({ where: { id: made.id }, data: await this.post(tx, made.id, money, note, createdBy) });
    });
    return (await this.present([row]))[0];
  }

  /**
   * Corrects an entry. Who first keyed it in stays; the audit log and the new ledger entry have who changed it.
   *
   * A new note only rewords what is already in the books. Anything else voids the old entry and posts another, so the ledger keeps both.
   */
  async update(id: string, dto: UpdateExpenseDto, changedBy: string) {
    if (dto.spentOn) this.checkSpentOn(dto.spentOn);
    const row = await this.write(async (tx) => {
      const old = await this.mustExist(tx, id);
      const before = moneyOf(old);
      const note = dto.note !== undefined ? dto.note?.trim() || null : old.note;
      const paidFromGiven = dto.bankAccountId !== undefined || dto.pettyCashBoxId !== undefined;
      const wanted: Money = {
        spentOn: dto.spentOn || before.spentOn,
        category: dto.category || before.category,
        amountKes: dto.amountKes ?? before.amountKes,
        bankAccountId: paidFromGiven ? dto.bankAccountId || null : before.bankAccountId,
        pettyCashBoxId: paidFromGiven ? dto.pettyCashBoxId || null : before.pettyCashBoxId,
        storeId: dto.storeId !== undefined ? dto.storeId || null : before.storeId,
      };
      const same = (Object.keys(before) as Array<keyof Money>).every((key) => before[key] === wanted[key]);
      if (same) {
        if (note === old.note) return old;
        const words = describe(old.category, note);
        if (old.journalEntryId) await tx.journalEntry.update({ where: { id: old.journalEntryId }, data: { memo: words } });
        if (old.pettyCashVoucherId) await tx.pettyCashVoucher.update({ where: { id: old.pettyCashVoucherId }, data: { purpose: words } });
        return tx.expense.update({ where: { id }, data: { note } });
      }

      const money = await this.settle(tx, wanted);
      await this.unpost(tx, old, changedBy);
      const posted = await this.post(tx, id, money, note, changedBy);
      return tx.expense.update({ where: { id }, data: { ...this.columns(money), note, ...posted } });
    });
    return (await this.present([row]))[0];
  }

  /** Takes it off the page and out of the reports. The row and its voided entry stay, so the ledger never points at nothing. */
  async remove(id: string, voidedBy: string) {
    await this.write(async (tx) => {
      const row = await this.mustExist(tx, id);
      await this.unpost(tx, row, voidedBy);
      await tx.expense.update({ where: { id }, data: { voidedAt: new Date(), voidedBy } });
    });
    return { id, deleted: true };
  }

  async options() {
    const [accounts, boxes, stores] = await Promise.all([
      this.prisma.bankAccount.findMany({
        where: { isActive: true, currencyCode: 'KES' }, orderBy: { name: 'asc' }, select: { id: true, name: true, glAccount: { select: { code: true } } },
      }),
      this.prisma.pettyCashBox.findMany({ where: { isActive: true, currency: 'KES' }, orderBy: { name: 'asc' }, select: { id: true, name: true, storeId: true } }),
      this.prisma.store.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    ]);
    return {
      bankAccounts: accounts.map((a) => ({ id: a.id, name: a.name, isDefault: a.glAccount.code === DEFAULT_ACCOUNT_CODES.CASH_AND_BANK })),
      pettyCashBoxes: boxes,
      stores,
    };
  }

  async findAll(query: ExpenseQueryDto) {
    const { skip, take, search, from, to, category } = query;
    for (const day of [from, to]) if (day) this.checkDay(day);
    const where: Prisma.ExpenseWhereInput = {
      voidedAt: null,
      ...(from || to ? { spentOn: { ...(from ? { gte: toDate(from) } : {}), ...(to ? { lte: toDate(to) } : {}) } } : {}),
      ...(category ? { category } : {}),
      ...searchOr(search, (term) => containsAny(['note', 'createdBy'], term)),
    };
    const page = await paginate(
      (args) => this.prisma.expense.findMany({ where, orderBy: [{ spentOn: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }], ...args }),
      () => this.prisma.expense.count({ where }),
      skip,
      take,
    );
    return { ...page, items: await this.present(page.items) };
  }

  async summary(query: ExpenseSummaryQueryDto, now = new Date()) {
    const today = localDateKey(now);
    const to = query.to ?? today;
    const from = query.from ?? defaultFrom(to);
    this.checkDay(from);
    this.checkDay(to);
    if (from > to) throw new BadRequestException('The first day must come before the last day.');
    if (daysInRange(from, to) > MAX_RANGE_DAYS) throw new BadRequestException(`Choose a period of ${MAX_RANGE_DAYS} days or less.`);
    const rows = await this.prisma.expense.groupBy({
      by: ['spentOn', 'category'],
      where: { voidedAt: null, spentOn: { gte: toDate(from), lte: toDate(to) } },
      _sum: { amountKes: true },
      _count: { _all: true },
    });
    const facts = rows.map((r) => ({ day: toDay(r.spentOn), category: r.category, amount: Number(r._sum.amountKes ?? 0), count: r._count._all }));
    return { today, ...summarise(facts, from, to) };
  }

  // --- the books ------------------------------------------------------------------------------------------------------

  /** Fills in what was left out (the main account, the box's shop) and refuses what cannot be posted. */
  private async settle(tx: Tx, money: Money, { isNew = false, shopLeftOut = false } = {}): Promise<Money> {
    const settled = { ...money };
    if (money.bankAccountId && money.pettyCashBoxId) throw new BadRequestException('Choose one place it was paid from, not two.');
    if (money.pettyCashBoxId) {
      const box = await tx.pettyCashBox.findUnique({ where: { id: money.pettyCashBoxId } });
      // One switched off since can still have its old entries corrected, but takes no new ones.
      if (!box || box.currency !== 'KES' || (isNew && !box.isActive)) throw new BadRequestException('That petty cash box cannot be used.');
      if (shopLeftOut) settled.storeId = box.storeId;
    } else {
      const account = await tx.bankAccount.findFirst({
        where: money.bankAccountId ? { id: money.bankAccountId } : { glAccount: { code: DEFAULT_ACCOUNT_CODES.CASH_AND_BANK } },
      });
      if (!account || account.currencyCode !== 'KES' || (isNew && !account.isActive)) throw new BadRequestException('Choose the account it was paid from.');
      settled.bankAccountId = account.id;
    }
    if (settled.storeId && !(await tx.store.findUnique({ where: { id: settled.storeId }, select: { id: true } }))) {
      throw new BadRequestException('That shop no longer exists.');
    }
    return settled;
  }

  /** The ledger entry, and the petty cash voucher when a box paid: the box's balance is worked out from its vouchers. */
  private async post(tx: Tx, expenseId: string, money: Money, note: string | null, by: string) {
    const code = EXPENSE_ACCOUNT_CODES[money.category];
    const account = await tx.chartOfAccount.findUnique({ where: { code } });
    if (!account || account.type !== 'EXPENSE' || !account.isActive) {
      throw new BadRequestException(`Account ${code} is missing, switched off or not an expense account. Check it under Chart of Accounts.`);
    }
    const paidFromId = money.pettyCashBoxId
      ? (await tx.chartOfAccount.findUniqueOrThrow({ where: { code: DEFAULT_ACCOUNT_CODES.PETTY_CASH } })).id
      : (await tx.bankAccount.findUniqueOrThrow({ where: { id: money.bankAccountId as string } })).glAccountId;
    const words = describe(money.category, note);
    const entry = await this.ledger.postJournal(
      {
        entryDate: toDate(money.spentOn),
        memo: words,
        source: JournalSource.EXPENSE,
        sourceId: expenseId,
        postedBy: by,
        // Both sides carry the shop, as sales do, so a report for one shop shows the cost and the money leaving.
        lines: [
          { accountId: account.id, debit: money.amountKes, storeId: money.storeId },
          { accountId: paidFromId, credit: money.amountKes, storeId: money.storeId },
        ],
      },
      tx,
    );
    const voucher = money.pettyCashBoxId
      ? await tx.pettyCashVoucher.create({
          data: {
            voucherNumber: await nextReference(tx.pettyCashVoucher, 'voucherNumber', 'PCV'),
            boxId: money.pettyCashBoxId, type: 'EXPENSE', amount: money.amountKes, purpose: words,
            glAccountId: account.id, journalEntryId: entry.id, createdBy: by,
          },
        })
      : null;
    return { journalEntryId: entry.id as string, pettyCashVoucherId: voucher?.id ?? null };
  }

  private async unpost(tx: Tx, row: Expense, by: string) {
    if (row.journalEntryId) await this.ledger.voidJournal(row.journalEntryId, by, tx);
    if (row.pettyCashVoucherId) await tx.pettyCashVoucher.update({ where: { id: row.pettyCashVoucherId }, data: { status: 'VOID' } });
  }

  /**
   * One transaction, tried again if someone else took the same entry number in the same moment. The whole of it is retried: Postgres
   * refuses everything after a failed statement, so the ledger's own retry cannot recover from inside a transaction.
   */
  private write<T>(run: (tx: Tx) => Promise<T>): Promise<T> {
    return retryOnDuplicateReference(async () => {
      try {
        return await this.prisma.$transaction(run, { timeout: 15_000, maxWait: 10_000 });
      } catch (error: any) {
        if (/25P02|current transaction is aborted/.test(String(error?.message))) throw Object.assign(new Error('Entry number taken'), { code: 'P2002' });
        throw error;
      }
    }, 10);
  }

  private columns({ spentOn, amountKes, ...rest }: Money) {
    return { ...rest, spentOn: toDate(spentOn), amountKes: new Prisma.Decimal(amountKes) };
  }

  // --- reading --------------------------------------------------------------------------------------------------------

  /** Names rather than ids: who keyed it in, what paid, which shop, and the ledger entry to look up. */
  private async present(rows: Expense[]) {
    const ids = (key: 'createdBy' | 'bankAccountId' | 'pettyCashBoxId' | 'storeId' | 'journalEntryId') => [...new Set(rows.map((r) => r[key]).filter((v): v is string => Boolean(v)))];
    const [users, accounts, boxes, stores, entries] = await Promise.all([
      this.prisma.user.findMany({ where: { email: { in: ids('createdBy') } }, select: { email: true, name: true } }),
      this.prisma.bankAccount.findMany({ where: { id: { in: ids('bankAccountId') } }, select: { id: true, name: true } }),
      this.prisma.pettyCashBox.findMany({ where: { id: { in: ids('pettyCashBoxId') } }, select: { id: true, name: true } }),
      this.prisma.store.findMany({ where: { id: { in: ids('storeId') } }, select: { id: true, name: true } }),
      this.prisma.journalEntry.findMany({ where: { id: { in: ids('journalEntryId') } }, select: { id: true, entryNumber: true } }),
    ]);
    const people = new Map(users.map((u) => [u.email, u.name]));
    const names = new Map([...accounts, ...boxes, ...stores].map((x) => [x.id, x.name]));
    const numbers = new Map(entries.map((e) => [e.id, e.entryNumber]));
    const nameOf = (id: string | null) => (id ? names.get(id) ?? null : null);
    return rows.map((r) => ({
      id: r.id, spentOn: toDay(r.spentOn), category: r.category, amountKes: Number(r.amountKes), note: r.note,
      bankAccountId: r.bankAccountId, pettyCashBoxId: r.pettyCashBoxId, paidFrom: nameOf(r.pettyCashBoxId ?? r.bankAccountId),
      storeId: r.storeId, storeName: nameOf(r.storeId), entryNumber: r.journalEntryId ? numbers.get(r.journalEntryId) ?? null : null,
      createdBy: r.createdBy, enteredBy: people.get(r.createdBy) || r.createdBy, createdAt: r.createdAt,
    }));
  }

  private async mustExist(tx: Tx, id: string) {
    const row = await tx.expense.findUnique({ where: { id } });
    if (!row || row.voidedAt) throw new NotFoundException('That expense no longer exists.');
    return row;
  }

  private checkDay(day: string) {
    if (!isRealDay(day)) throw new BadRequestException(`${day} is not a real date.`);
  }

  private checkSpentOn(day: string) {
    this.checkDay(day);
    if (day > localDateKey(new Date())) throw new BadRequestException('The date cannot be in the future.');
  }
}
