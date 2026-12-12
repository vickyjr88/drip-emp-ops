import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import 'reflect-metadata';
import { describeRoute } from '../src/audit/audit.redact';
import { localDateKey, shiftDateKey } from '../src/daily-report/daily-report.window';
import { CreateExpenseDto, UpdateExpenseDto } from '../src/expense/dto/expense.dto';
import { defaultFrom, isRealDay, summarise } from '../src/expense/expense.metrics';
import { EXPENSE_ACCOUNT_CODES } from '../src/expense/expense.accounts';
import { ExpenseService } from '../src/expense/expense.service';
import { FinancialReportsService } from '../src/financial-reports/financial-reports.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { PettyCashBoxService } from '../src/petty-cash-box/petty-cash-box.service';
import { PettyCashVoucherService } from '../src/petty-cash-voucher/petty-cash-voucher.service';

const problems = (type: any, body: object) => validateSync(plainToInstance(type, body) as object).map((e) => e.property);
const good = { spentOn: '2026-12-10', category: 'WAGES', amountKes: 4500, note: 'Week 50' };

test('an entry needs a date, a known category and a sensible amount; the note is optional', () => {
  assert.deepEqual(problems(CreateExpenseDto, good), []);
  assert.deepEqual(problems(CreateExpenseDto, { ...good, note: undefined }), []);
  for (const [field, value] of [['spentOn', '10/12/2026'], ['category', 'RENT'], ['amountKes', 0], ['amountKes', -5], ['amountKes', 1.234], ['amountKes', '4500'], ['amountKes', 99_000_000], ['note', 'x'.repeat(201)]] as const) {
    assert.deepEqual(problems(CreateExpenseDto, { ...good, [field]: value }), [field], `${field}=${value}`);
  }
  assert.deepEqual(problems(UpdateExpenseDto, { amountKes: 10 }), []);
  assert.deepEqual(problems(UpdateExpenseDto, { amountKes: 0 }), ['amountKes']);
});

test('weeks run Monday to Sunday, newest first, and an empty week still shows', () => {
  const s = summarise([
    { day: '2026-12-06', category: 'WAGES', amount: 100.1, count: 1 }, // a Sunday: the week before
    { day: '2026-12-07', category: 'WAGES', amount: 200.2, count: 1 }, // a Monday
    { day: '2026-12-12', category: 'RIDER', amount: 50, count: 2 },
    { day: '2026-11-01', category: 'OTHER', amount: 999, count: 1 }, // outside the period
  ], '2026-11-25', '2026-12-12');
  assert.deepEqual(s.weeks.map((w) => [w.from, w.to, w.total]), [['2026-12-07', '2026-12-12', 250.2], ['2026-11-30', '2026-12-06', 100.1], ['2026-11-25', '2026-11-29', 0]]);
  assert.deepEqual([s.total, s.count, s.byCategory.WAGES, s.byCategory.RIDER, s.byCategory.OTHER], [350.3, 4, 300.3, 50, 0]);
  assert.equal(defaultFrom('2026-12-12'), '2026-10-19');
  assert.deepEqual([isRealDay('2026-02-28'), isRealDay('2026-02-30'), isRealDay('2026-13-01')], [true, false, false]);
});

test('the audit log calls it an expense', () => {
  assert.equal(describeRoute('/expenses').resource, 'expense');
  assert.deepEqual(['/addresses', '/tax-rates', '/inquiries'].map((p) => describeRoute(p).resource), ['address', 'tax-rate', 'inquiry']);
});

/** Against a real scratch database (KITS_TEST_DATABASE_URL), seeded with the default chart of accounts. */
const url = process.env.KITS_TEST_DATABASE_URL;
const who = 'exptest@x.test';
const cents = (n: number) => Math.round(n * 100) / 100;

async function withBooks(run: (b: any) => Promise<void>) {
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  const ledger = new LedgerService(prisma as any);
  const reports = new FinancialReportsService(prisma as any);
  const boxes = new PettyCashBoxService(prisma as any);
  const vouchers = new PettyCashVoucherService(prisma as any, ledger, {} as any);
  const service = new ExpenseService(prisma as any, ledger);
  const cleanup = async () => {
    const ids = (await prisma.expense.findMany({ where: { createdBy: who }, select: { id: true } })).map((e) => e.id);
    await prisma.expense.deleteMany({ where: { id: { in: ids } } });
    await prisma.pettyCashVoucher.deleteMany({ where: { box: { name: 'Exptest till' } } });
    await prisma.pettyCashBox.deleteMany({ where: { name: 'Exptest till' } });
    await prisma.journalEntry.updateMany({ where: { sourceId: { in: ids } }, data: { reversalOfId: null } });
    await prisma.journalEntry.deleteMany({ where: { sourceId: { in: ids } } });
    await prisma.bankAccount.deleteMany({ where: { name: 'Exptest M-Pesa' } });
    await prisma.chartOfAccount.deleteMany({ where: { code: 'EXPT1' } });
    await prisma.store.deleteMany({ where: { code: 'EXPTEST' } });
    await prisma.user.deleteMany({ where: { email: who } });
  };
  await cleanup();
  try {
    await prisma.user.create({ data: { email: who, name: 'Amina Test', password: 'x' } });
    const store = await prisma.store.create({ data: { code: 'EXPTEST', name: 'Exptest shop' } });
    const box = await prisma.pettyCashBox.create({ data: { name: 'Exptest till', custodian: 'Amina', floatAmount: 10_000, storeId: store.id } });
    const gl = await prisma.chartOfAccount.create({ data: { code: 'EXPT1', name: 'Exptest M-Pesa', type: 'ASSET' } });
    const mpesa = await prisma.bankAccount.create({ data: { name: 'Exptest M-Pesa', type: 'MOBILE_MONEY', accountNumber: '1', bankName: 'M-Pesa', glAccountId: gl.id } });
    await run({ prisma, ledger, reports, boxes, vouchers, service, store, box, mpesa });
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

(url ? test : test.skip)('keyed in, listed, totalled, corrected and removed', () => withBooks(async ({ service, store, box }) => {
  const today = localDateKey(new Date());
  const before = await service.summary({});
  const made = await service.create({ spentOn: today, category: 'RIDER', amountKes: 350.5, note: '  Order to Westlands ' }, who);
  assert.deepEqual([made.spentOn, made.amountKes, made.note, made.enteredBy, made.paidFrom, made.storeName], [today, 350.5, 'Order to Westlands', 'Amina Test', 'Main Operating Account', null]);
  assert.match(made.entryNumber, /^JE-/);
  await service.create({ spentOn: shiftDateKey(today, -7), category: 'WAGES', amountKes: 5000 }, who);

  const mine = await service.findAll({ search: who, take: 25 });
  assert.deepEqual([mine.total, mine.items.map((i: any) => i.category)], [2, ['RIDER', 'WAGES']]);
  assert.equal((await service.findAll({ search: who, category: 'WAGES' })).total, 1);
  assert.equal((await service.findAll({ search: who, from: today, to: today })).total, 1);
  const after = await service.summary({});
  assert.equal(cents(after.total - before.total), 5350.5);
  assert.equal(after.weeks.length, 8);

  const fixed = await service.update(made.id, { amountKes: 400, note: '' }, 'boss@x.test');
  assert.deepEqual([fixed.amountKes, fixed.note, fixed.category, fixed.createdBy], [400, null, 'RIDER', who]);
  await service.remove(made.id, 'boss@x.test');
  await assert.rejects(() => service.remove(made.id, who), /no longer exists/);
  await assert.rejects(() => service.update(made.id, { note: 'x' }, who), /no longer exists/);
  assert.equal((await service.findAll({ search: who })).total, 1);
  assert.equal(cents((await service.summary({})).total - before.total), 5000);

  // A box's shop is taken when none was given; "no particular shop" is respected.
  assert.equal((await service.create({ ...good, pettyCashBoxId: box.id }, who)).storeId, store.id);
  assert.equal((await service.create({ ...good, pettyCashBoxId: box.id, storeId: null }, who)).storeId, null);

  await assert.rejects(() => service.create({ ...good, spentOn: shiftDateKey(today, 1) }, who), /future/);
  await assert.rejects(() => service.create({ ...good, spentOn: '2026-02-30' }, who), /not a real date/);
  await assert.rejects(() => service.create({ ...good, pettyCashBoxId: box.id, bankAccountId: 'x' }, who), /one place/);
  await assert.rejects(() => service.create({ ...good, bankAccountId: 'nope' }, who), /account it was paid from/);
  await assert.rejects(() => service.summary({ from: today, to: shiftDateKey(today, -1) }), /before the last day/);
}));

(url ? test : test.skip)('every accounting report follows an expense through create, edit and delete', () => withBooks(async (b) => {
  const { prisma, ledger, reports, boxes, vouchers, service, store, box, mpesa } = b;
  const day = '2026-03-10';
  const march = ['2026-03-01', '2026-03-31'] as const;
  /** What the reports say, and that the books still balance. */
  const read = async () => {
    const [pl, shopPl, cash, sheet, trial, shops] = [
      await reports.profitAndLoss(...march), await reports.profitAndLoss(...march, store.id), await reports.cashFlow(...march),
      await reports.balanceSheet('2026-03-31'), await ledger.trialBalance('2026-03-31'), await reports.storePerformance(...march),
    ];
    const of = (rows: any[], code: string, f: string) => rows.find((r: any) => r.code === code)?.[f] ?? 0;
    const trialOf = (code: string) => of(trial.rows, code, 'debit') - of(trial.rows, code, 'credit');
    assert.equal(sheet.balanced, true);
    assert.ok(Math.abs(trial.totalDebit - trial.totalCredit) < 0.01);
    return {
      pl: pl.totalExpenses, net: pl.netIncome, rider: of(pl.expenses, '5440', 'amount'), airtime: of(pl.expenses, '5460', 'amount'),
      shopPl: shopPl.totalExpenses, shopPerf: shops.rows.find((r: any) => r.storeId === store.id).otherExpense,
      cash: cash.netCashMovement, trialRider: trialOf('5440'), main: trialOf('1000'), petty: trialOf('1010'), mpesa: trialOf('EXPT1'),
      box: (await boxes.currentBalance(box.id)).balance,
    };
  };
  const start = await read();
  /** How far each figure has moved since the start; the ones not named must not have moved. */
  const moved = async (expected: Record<string, number>, when: string) => {
    const now: any = await read();
    const diff = Object.fromEntries(Object.keys(now).map((k) => [k, cents(now[k] - (start as any)[k])]).filter(([, v]) => v !== 0));
    assert.deepEqual(diff, expected, when);
  };

  const made = await service.create({ spentOn: day, category: 'RIDER', amountKes: 350.5, note: 'Stock run', storeId: store.id }, who);
  await moved({ pl: 350.5, net: -350.5, rider: 350.5, shopPl: 350.5, shopPerf: 350.5, cash: -350.5, trialRider: 350.5, main: -350.5 }, 'paid from the bank');

  const live = async () => (await prisma.expense.findUniqueOrThrow({ where: { id: made.id } }));
  const first = (await live()).journalEntryId;
  await service.update(made.id, { note: 'Stock run to CBD' }, who);
  assert.equal((await live()).journalEntryId, first, 'a reworded note keeps its entry');
  assert.match((await ledger.findOne(first)).memo, /Stock run to CBD/);

  await service.update(made.id, { amountKes: 500, pettyCashBoxId: box.id }, 'boss@x.test');
  await moved({ pl: 500, net: -500, rider: 500, shopPl: 500, shopPerf: 500, cash: -500, trialRider: 500, petty: -500, box: -500 }, 'moved to petty cash');
  const voucher = await prisma.pettyCashVoucher.findUniqueOrThrow({ where: { id: (await live()).pettyCashVoucherId } });
  assert.deepEqual([voucher.status, Number(voucher.amount), voucher.createdBy], ['APPROVED', 500, 'boss@x.test']);

  await service.update(made.id, { category: 'AIRTIME', bankAccountId: mpesa.id, storeId: null }, who);
  await moved({ pl: 500, net: -500, airtime: 500, cash: -500, mpesa: -500 }, 'moved to another account, category and no shop');
  assert.equal((await prisma.pettyCashVoucher.findUniqueOrThrow({ where: { id: voucher.id } })).status, 'VOID');

  await service.update(made.id, { spentOn: '2026-04-02' }, who);
  await moved({}, 'moved out of March altogether');
  await service.update(made.id, { spentOn: day, pettyCashBoxId: box.id }, who);
  await service.remove(made.id, 'boss@x.test');
  await moved({}, 'deleted');

  // Nothing is erased: every entry is still there, each voided one beside its mirror, and the general ledger nets to nothing.
  const entries = await prisma.journalEntry.findMany({ where: { sourceId: made.id }, include: { lines: true } });
  assert.deepEqual([entries.length, entries.every((e: any) => e.status === 'REVERSED' && e.source === 'EXPENSE'), entries.filter((e: any) => e.reversalOfId).length], [10, true, 5]);
  const row = await live();
  assert.deepEqual([Boolean(row.voidedAt), row.voidedBy], [true, 'boss@x.test']);

  // The ledger and petty cash pages cannot change an expense behind this page's back.
  const till = await service.create({ spentOn: day, category: 'OTHER', amountKes: 100, pettyCashBoxId: box.id }, who);
  const kept = await prisma.expense.findUniqueOrThrow({ where: { id: till.id } });
  await assert.rejects(() => ledger.reverseJournal(kept.journalEntryId), /Expenses page/);
  await assert.rejects(() => ledger.recategoriseJournal(kept.journalEntryId, { lines: [] }), /Expenses page/);
  await assert.rejects(() => ledger.deleteJournal(kept.journalEntryId), /reverse it|Expenses page/);
  await assert.rejects(() => vouchers.void(kept.pettyCashVoucherId), /Expenses page/);
  assert.equal((await prisma.pettyCashVoucher.findUniqueOrThrow({ where: { id: kept.pettyCashVoucherId } })).status, 'APPROVED');
}));

(url ? test : test.skip)('each category lands on its own expense account', () => withBooks(async ({ prisma, service }) => {
  for (const [category, code] of Object.entries(EXPENSE_ACCOUNT_CODES)) {
    const made = await service.create({ ...good, category }, who);
    const { journalEntryId } = await prisma.expense.findUniqueOrThrow({ where: { id: made.id } });
    const lines = await prisma.journalLine.findMany({ where: { entryId: journalEntryId }, include: { account: true } });
    assert.deepEqual(lines.map((l: any) => [l.account.code, Number(l.debit), Number(l.credit)]).sort(), [['1000', 0, 4500], [code, 4500, 0]], category);
  }
}));

(url ? test : test.skip)('saves and deletes at the same moment neither fail halfway nor count twice', () => withBooks(async ({ prisma, service, box }) => {
  const made = await Promise.all(Array.from({ length: 8 }, (_, i) => service.create({ ...good, amountKes: 100 + i, pettyCashBoxId: box.id }, who)));
  assert.equal(new Set(made.map((m) => m.entryNumber)).size, 8);
  const results = await Promise.allSettled([service.remove(made[0].id, who), service.remove(made[0].id, who), service.update(made[0].id, { amountKes: 900 }, who)]);
  assert.ok(results.some((r) => r.status === 'fulfilled'));
  const posted = await prisma.journalEntry.findMany({ where: { sourceId: made[0].id, status: 'POSTED' } });
  const row = await prisma.expense.findUniqueOrThrow({ where: { id: made[0].id } });
  assert.deepEqual(posted.map((e: any) => e.id), row.voidedAt ? [] : [row.journalEntryId]);
  assert.equal(await prisma.pettyCashVoucher.count({ where: { boxId: box.id, status: 'APPROVED' } }), row.voidedAt ? 7 : 8);
}));
