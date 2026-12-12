import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import 'reflect-metadata';
import { BankAccountService } from '../src/bank-account/bank-account.service';
import { FinancialReportsService } from '../src/financial-reports/financial-reports.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { PettyCashVoucherService } from '../src/petty-cash-voucher/petty-cash-voucher.service';
import { SupplierService } from '../src/supplier/supplier.service';

/** Against a real scratch database (KITS_TEST_DATABASE_URL), seeded with the default chart of accounts. */
const url = process.env.KITS_TEST_DATABASE_URL;
const cents = (n: number) => Math.round(n * 100) / 100;
const day = (d: Date) => d.toISOString().slice(0, 10);
const BY = 'revtest@x.test';

async function withBooks(run: (b: any) => Promise<void>) {
  const prisma = new PrismaClient({ datasources: { db: { url } } }) as any;
  const ledger = new LedgerService(prisma);
  const reports = new FinancialReportsService(prisma);
  const banks = new BankAccountService(prisma);
  const cleanup = async () => {
    await prisma.pettyCashVoucher.deleteMany({ where: { box: { name: 'Revtest till' } } });
    await prisma.pettyCashBox.deleteMany({ where: { name: 'Revtest till' } });
    const mine = { OR: [{ postedBy: BY }, { memo: { contains: 'Revtest' } }] };
    await prisma.journalEntry.updateMany({ where: mine, data: { reversalOfId: null } });
    await prisma.journalEntry.deleteMany({ where: mine });
    await prisma.supplier.deleteMany({ where: { name: 'Revtest supplier' } });
    await prisma.store.deleteMany({ where: { code: 'REVTEST' } });
  };
  await cleanup();
  try {
    const store = await prisma.store.create({ data: { code: 'REVTEST', name: 'Revtest shop' } });
    const id = async (code: string) => (await ledger.getAccountByCode(code)).id;
    const [cash, sales, other, dep, vat] = await Promise.all(['1000', '4000', '5430', '5900', '2300'].map(id));
    const main = await prisma.bankAccount.findFirstOrThrow({ where: { glAccountId: cash } });
    const last = async (rows: any[], code: string) => cents((rows.find((r) => r.code === code)?.debit ?? 0) - (rows.find((r) => r.code === code)?.credit ?? 0));
    /** Every figure the accounting pages show for a period. */
    const read = async (from: string, to: string) => {
      const pl = await reports.profitAndLoss(from, to);
      const shopPl = await reports.profitAndLoss(from, to, store.id);
      const cf = await reports.cashFlow(from, to);
      const bs = await reports.balanceSheet(to);
      const tb = await ledger.trialBalance(to);
      const perf = (await reports.storePerformance(from, to)).rows.find((r: any) => r.storeId === store.id)!;
      const tax = await reports.taxReport(from, to);
      assert.equal(bs.balanced, true);
      assert.ok(Math.abs(tb.totalDebit - tb.totalCredit) < 0.01);
      return {
        revenue: pl.totalRevenue, expenses: pl.totalExpenses, shop: shopPl.netIncome, perf: perf.netProfit,
        cash: cf.netCashMovement, depreciation: cf.addBackDepreciation, assets: bs.totalAssets, vat: tax.vatOutput,
        trialCash: await last(tb.rows, '1000'), glCash: (await ledger.generalLedger({ accountId: cash, from, to })).closingBalance,
        bank: (await banks.balance(main.id)).balance,
      } as Record<string, number>;
    };
    const diff = (a: Record<string, number>, b: Record<string, number>) =>
      Object.fromEntries(Object.keys(b).map((k) => [k, cents(b[k] - a[k])]).filter(([, v]) => v !== 0));
    await run({ prisma, ledger, reports, store, cash, sales, other, dep, vat, read, diff });
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

const today = day(new Date());

(url ? test : test.skip)('an entry reversed the same day leaves every report where it was', () => withBooks(async (b) => {
  const { ledger, store, read, diff } = b;
  const start = await read(today, today);
  const post = (memo: string, lines: any[]) => ledger.postJournal({ memo: `Revtest ${memo}`, source: 'MANUAL', postedBy: BY, lines });
  const storeId = store.id;
  const entries = [
    await post('cost', [{ accountId: b.other, debit: 100, storeId }, { accountId: b.cash, credit: 100, storeId }]),
    await post('sale', [{ accountId: b.cash, debit: 1160, storeId }, { accountId: b.sales, credit: 1000, storeId }, { accountId: b.vat, credit: 160, storeId }]),
    await post('depreciation', [{ accountId: b.dep, debit: 50, storeId }, { accountId: b.cash, credit: 50, storeId }]),
  ];
  assert.deepEqual(diff(start, await read(today, today)), { revenue: 1000, expenses: 150, shop: 850, perf: 850, cash: 1010, depreciation: 50, assets: 1010, vat: 160, trialCash: 1010, glCash: 1010, bank: 1010 });
  const mirrors = [];
  for (const e of entries) mirrors.push(await ledger.reverseJournal(e.id, BY));
  assert.deepEqual(diff(start, await read(today, today)), {});

  // Taking back a reversal puts the entry's figures back.
  await ledger.reverseJournal(mirrors[0].id, BY);
  assert.deepEqual(diff(start, await read(today, today)), { expenses: 100, shop: -100, perf: -100, cash: -100, assets: -100, trialCash: -100, glCash: -100, bank: -100 });
}));

(url ? test : test.skip)('reversing an old entry leaves its own month alone and corrects the month of the reversal', () => withBooks(async (b) => {
  const { ledger, read, diff } = b;
  const march = ['2026-03-01', '2026-03-31'];
  const [marchStart, todayStart] = [await read(march[0], march[1]), await read(today, today)];
  const e = await ledger.postJournal({ entryDate: new Date('2026-03-10'), memo: 'Revtest old', source: 'MANUAL', postedBy: BY, lines: [{ accountId: b.other, debit: 70 }, { accountId: b.cash, credit: 70 }] });
  const marchPosted = await read(march[0], march[1]);
  assert.equal(diff(marchStart, marchPosted).expenses, 70);
  await ledger.reverseJournal(e.id, BY);
  const marchAfter = await read(march[0], march[1]);
  // The bank balance is as of now, not of March, so it alone moves back.
  assert.deepEqual(diff(marchPosted, marchAfter), { bank: 70 });
  const now = diff(todayStart, await read(today, today));
  assert.deepEqual([now.expenses, now.cash, now.assets, now.bank], [-70, 70, undefined, undefined]);
}));

(url ? test : test.skip)('voiding a petty cash voucher takes its cost off once', () => withBooks(async (b) => {
  const { prisma, ledger, read, diff } = b;
  const vouchers = new PettyCashVoucherService(prisma, ledger, {} as any);
  const box = await prisma.pettyCashBox.create({ data: { name: 'Revtest till', custodian: 'x' } });
  const start = await read(today, today);
  const v = await vouchers.create({ boxId: box.id, type: 'EXPENSE', amount: 80, purpose: 'Revtest tea' } as any);
  assert.deepEqual(diff(start, await read(today, today)), { expenses: 80, cash: -80, assets: -80 });
  await vouchers.void(v.id);
  assert.deepEqual(diff(start, await read(today, today)), {});
}));

(url ? test : test.skip)('an entry cannot be reversed twice at once, nor a reversal moved away from what it cancels', () => withBooks(async (b) => {
  const { prisma, ledger } = b;
  const supplier = await prisma.supplier.create({ data: { name: 'Revtest supplier' } });
  const e = await ledger.postJournal({ memo: 'Revtest race', source: 'MANUAL', postedBy: BY, lines: [{ accountId: b.other, debit: 10 }, { accountId: b.cash, credit: 10 }] });
  await prisma.journalLine.update({ where: { id: e.lines[0].id }, data: { supplierId: supplier.id } });
  const statement = async () => (await new SupplierService(prisma).account(supplier.id)).summary.directSpend;
  assert.equal(await statement(), 10);
  const tries = await Promise.allSettled([1, 2, 3].map(() => ledger.reverseJournal(e.id, BY)));
  assert.equal(tries.filter((t) => t.status === 'fulfilled').length, 1);
  assert.equal(await prisma.journalEntry.count({ where: { memo: { startsWith: `Reversal of ${e.entryNumber} ` } } }), 1);
  assert.equal(await statement(), 0);
  const mirror = await prisma.journalEntry.findFirstOrThrow({ where: { memo: { startsWith: `Reversal of ${e.entryNumber} ` } } });
  await assert.rejects(() => ledger.recategoriseJournal(mirror.id, { lines: [] }), /is a reversal/);
  await assert.rejects(() => ledger.reverseJournal(e.id, BY), /already been reversed/);
}));
