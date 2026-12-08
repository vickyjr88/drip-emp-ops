import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { LedgerService } from '../src/ledger/ledger.service';
import { OrderService } from '../src/order/order.service';
import { SalesPostingService } from '../src/sales-posting/sales-posting.service';

/**
 * Marking an order Paid records the money, against a real scratch database (KITS_TEST_DATABASE_URL, with the default chart of accounts in it).
 */
const url = process.env.KITS_TEST_DATABASE_URL;
const db = url ? test : test.skip;
const TAG = 'PAIDTEST';

db('marking an order Paid records the money collected, which also reaches the books', async () => {
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  await prisma.$connect();
  const cleanup = async () => {
    const ids = (await prisma.order.findMany({ where: { orderNumber: { startsWith: TAG } }, select: { id: true } })).map((o) => o.id);
    await prisma.journalEntry.deleteMany({ where: { sourceId: { in: ids } } });
    await prisma.order.deleteMany({ where: { id: { in: ids } } });
    await prisma.store.deleteMany({ where: { code: { startsWith: TAG } } });
  };
  await cleanup();
  const quiet = { notifyOrderPaid: async () => {}, accrue: async () => {}, trackPurchase: async () => {} } as any;
  const orders = new OrderService(prisma as any, {} as any, new SalesPostingService(prisma as any, new LedgerService(prisma as any)), quiet, quiet, quiet, quiet);
  try {
    const store = await prisma.store.create({ data: { code: `${TAG}-A`, name: 'Paid A' } });
    const make = (n: number, total: number) => prisma.order.create({ data: { orderNumber: `${TAG}-${n}`, storeId: store.id, subtotal: total, total } });
    const state = async (id: string) => {
      const row = await prisma.order.findUniqueOrThrow({ where: { id }, include: { payments: { orderBy: { receivedAt: 'asc' } } } });
      return [row.status, Number(row.amountPaid), row.payments.map((p) => `${p.method} ${Number(p.amount)} ${p.receivedBy}`)];
    };
    const till = { method: 'MPESA', actor: 'till@x.test' };

    // One tap: the balance is recorded as collected, and reaches the books.
    const order = await make(1, 2300);
    await orders.setStatus(order.id, 'PAID', undefined, undefined, till);
    assert.deepEqual(await state(order.id), ['PAID', 2300, ['MPESA 2300 till@x.test']]);
    assert.equal(await prisma.journalEntry.count({ where: { sourceId: order.id } }), 1);
    assert.equal((await orders.setStatus(order.id, 'PACKED')).status, 'PACKED');

    // After a deposit, only what was left is recorded.
    const part = await make(2, 2300);
    await orders.recordPayment(part.id, { amount: 2000, method: 'MPESA' } as any, 'till@x.test');
    await orders.setStatus(part.id, 'PAID', undefined, undefined, { method: 'CASH', actor: 'till@x.test' });
    assert.deepEqual(await state(part.id), ['PAID', 2300, ['MPESA 2000 till@x.test', 'CASH 300 till@x.test']]);

    // Someone not allowed to record payments cannot mark it, and nothing changes.
    const other = await make(3, 1000);
    await assert.rejects(orders.setStatus(other.id, 'PAID'), /needs permission to record payments/);
    assert.deepEqual(await state(other.id), ['PENDING', 0, []]);

    // Nothing to collect (given away): no payment is invented.
    const free = await make(4, 0);
    await orders.setStatus(free.id, 'PAID', undefined, undefined, till);
    assert.deepEqual(await state(free.id), ['PAID', 0, []]);
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
});
