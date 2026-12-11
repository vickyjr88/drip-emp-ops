import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { ConsignmentService } from '../src/consignment/consignment.service';
import { InventoryService } from '../src/inventory/inventory.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { OrderService } from '../src/order/order.service';
import { SalesPostingService } from '../src/sales-posting/sales-posting.service';

/**
 * A pickup from start to finish, against a real scratch database (KITS_TEST_DATABASE_URL, with the default chart of accounts in it).
 * The point: nothing is an order until it sells, and stock, cost and money each move exactly once.
 */
const url = process.env.KITS_TEST_DATABASE_URL;
const db = url ? test : test.skip;
const TAG = 'CFTEST';

async function world() {
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  await prisma.$connect();
  const cleanup = async () => {
    const stores = (await prisma.store.findMany({ where: { code: { startsWith: TAG } }, select: { id: true } })).map((s) => s.id);
    const ids = (await prisma.order.findMany({ where: { storeId: { in: stores } }, select: { id: true } })).map((o) => o.id);
    const refs = (await prisma.consignment.findMany({ where: { storeId: { in: stores } }, select: { reference: true } })).map((c) => c.reference);
    await prisma.journalEntry.deleteMany({ where: { sourceId: { in: [...ids, ...refs] } } });
    await prisma.order.deleteMany({ where: { id: { in: ids } } });
    await prisma.consignment.deleteMany({ where: { storeId: { in: stores } } });
    await prisma.stockMovement.deleteMany({ where: { storeId: { in: stores } } });
    await prisma.stockLevel.deleteMany({ where: { storeId: { in: stores } } });
    await prisma.productVariant.deleteMany({ where: { sku: { startsWith: TAG } } });
    await prisma.product.deleteMany({ where: { sku: { startsWith: TAG } } });
    await prisma.customer.deleteMany({ where: { email: { startsWith: TAG.toLowerCase() } } });
    await prisma.store.deleteMany({ where: { id: { in: stores } } });
  };
  await cleanup();
  const posting = new SalesPostingService(prisma as any, new LedgerService(prisma as any));
  const quiet = { notifyOrderPaid: async () => {}, accrue: async () => {}, reverseForOrder: async () => {}, trackPurchase: async () => {} } as any;
  const orders = new OrderService(prisma as any, new InventoryService(prisma as any), posting, quiet, quiet, quiet, quiet);
  const service = new ConsignmentService(prisma as any, posting);
  const store = await prisma.store.create({ data: { code: `${TAG}-A`, name: 'Flow A' } });
  const product = await prisma.product.create({ data: { sku: `${TAG}-P`, slug: `${TAG.toLowerCase()}-p`, name: 'Flow Shoe', featuredImageUrl: 'https://img.test/flow.jpg' } as any });
  const variant = await prisma.productVariant.create({ data: { productId: product.id, sku: `${TAG}-V`, name: 'EUR 42', priceKes: 4000, resellerPriceKes: 3500, costKes: 2000 } as any });
  await prisma.stockLevel.create({ data: { variantId: variant.id, storeId: store.id, quantity: 10 } });
  const customer = (key: string, priceTier: string, extra: Record<string, unknown> = {}) =>
    prisma.customer.create({ data: { firstName: key, lastName: 'Trader', email: `${TAG.toLowerCase()}-${key.toLowerCase()}@x.test`, phone: '0712000111', priceTier, ...extra } as any });
  const reseller = await customer('Amina', 'RESELLER', { businessName: 'Amina Shoes' });
  const take = (quantity: number, who = reseller) => service.create({ customerId: who.id, storeId: store.id, lines: [{ variantId: variant.id, quantity }] } as any, 'tester');
  const shelf = async () => {
    const level = await prisma.stockLevel.findUniqueOrThrow({ where: { variantId_storeId: { variantId: variant.id, storeId: store.id } } });
    return [level.quantity, level.onConsignment];
  };
  const orderCount = () => prisma.order.count({ where: { storeId: store.id } });
  /** Net cost of goods booked against an order: its cost entry, less any reversal. */
  const cogs = async (orderId: string) => {
    const entries = await prisma.journalEntry.findMany({ where: { sourceId: orderId, memo: { contains: 'cost of goods' } }, include: { lines: { include: { account: true } } } });
    return entries.flatMap((e) => e.lines).filter((l) => l.account.code === '5300').reduce((n, l) => n + Number(l.debit) - Number(l.credit), 0);
  };
  const money = async (orderId: string) => (await prisma.journalEntry.findMany({ where: { sourceId: orderId, NOT: { memo: { contains: 'cost of goods' } } } })).length;
  return { prisma, service, orders, store, variant, reseller, customer, take, shelf, orderCount, cogs, money, cleanup };
}
type World = Awaited<ReturnType<typeof world>>;
const done = async (w: World) => { await w.cleanup(); await w.prisma.$disconnect(); };
const run = (name: string, body: (w: World) => Promise<void>) => db(name, async () => {
  const w = await world();
  try { await body(w); } finally { await done(w); }
});

run('taking pairs makes no order; a sale makes one, paid and delivered, with stock, cost and money once each', async (w) => {
  const pickup = await w.take(4);
  assert.deepEqual([pickup.status, pickup.unitsStillOut, Number(pickup.totalValue), pickup.balance], ['OPEN', 4, 14000, 0]);
  assert.deepEqual(await w.shelf(), [6, 4]);
  assert.equal(await w.orderCount(), 0);
  assert.match(pickup.slip!.message, /Flow Shoe, size EUR 42 \(x4\): KES 3,500 each/);

  const line = pickup.lines[0];
  const sale = await w.service.sell(pickup.id, { lines: [{ lineId: line.id, sold: 2, returned: 1, unitPrice: 3600 }], payment: { amount: 7200, method: 'MPESA', reference: 'QX1' } }, 'tester', true);
  assert.deepEqual([sale.total, sale.paid, sale.pairs, sale.returned, sale.stillOut], [7200, 7200, 2, 1, 1]);
  const order = await w.orders.findOne(sale.orderId);
  assert.deepEqual([order.status, order.channel, order.priceTier, Number(order.total), Number(order.amountPaid), order.consignment?.reference], ['DELIVERED', 'CONSIGNMENT', 'RESELLER', 7200, 7200, pickup.reference]);
  assert.deepEqual([order.lines[0].quantity, Number(order.lines[0].unitPrice), Number(order.lines[0].listPrice)], [2, 3600, 3500]);
  assert.ok(order.fulfilledAt);
  assert.deepEqual(await w.shelf(), [7, 1]);
  assert.equal(await w.cogs(sale.orderId), 4000);
  assert.equal(await w.money(sale.orderId), 1);
  assert.equal(await w.prisma.stockMovement.count({ where: { storeId: w.store.id, type: 'SALE' } }), 0, 'the pairs were never on the floor');

  // The last pair comes back: closed as sold, and nothing else becomes an order.
  const closed = await w.service.returnPairs(pickup.id, {}, 'tester');
  assert.deepEqual([closed.status, closed.unitsSold, closed.unitsReturned, closed.unitsStillOut, closed.soldTotal, closed.balance], ['SETTLED', 2, 2, 0, 7200, 0]);
  assert.equal(closed.slip, null);
  assert.deepEqual(await w.shelf(), [8, 0]);
  assert.equal(await w.orderCount(), 1);
  await assert.rejects(w.service.returnPairs(pickup.id, {}), /already closed as sold/);
});

run('a pickup that does not sell is cancelled: pairs back on the shelf, no order, no money', async (w) => {
  const pickup = await w.take(2);
  const closed = await w.service.returnPairs(pickup.id, { reason: 'Customer did not like the colour' }, 'tester');
  assert.deepEqual([closed.status, closed.closeReason, closed.unitsReturned, closed.soldTotal], ['CANCELLED', 'Customer did not like the colour', 2, 0]);
  assert.deepEqual(await w.shelf(), [10, 0]);
  assert.equal(await w.orderCount(), 0);
  await assert.rejects(w.service.sell(pickup.id, {}, 'tester'), /already cancelled/);
});

run('an unpaid sale waits as unpaid, and paying it off finishes it as delivered rather than leaving it to be packed', async (w) => {
  const pickup = await w.take(1);
  const sale = await w.service.sell(pickup.id, {}, 'tester');
  const before = await w.orders.findOne(sale.orderId);
  assert.deepEqual([before.status, Number(before.amountPaid), before.fulfilledAt], ['PENDING', 0, null]);
  assert.equal((await w.service.findOne(pickup.id)).balance, 3500);
  assert.equal((await w.service.stats()).owed >= 3500, true);

  await w.orders.setStatus(sale.orderId, 'PAID', undefined, undefined, { method: 'CASH', actor: 'till@x.test' });
  const after = await w.orders.findOne(sale.orderId);
  assert.deepEqual([after.status, Number(after.amountPaid), Boolean(after.fulfilledAt)], ['DELIVERED', 3500, true]);
  assert.equal(await w.cogs(sale.orderId), 2000, 'cost booked once, however many times it is delivered');
});

run('cancelling the order made from a pickup puts the pairs back and stops the pickup claiming a sale', async (w) => {
  const pickup = await w.take(1);
  const sale = await w.service.sell(pickup.id, {}, 'tester');
  assert.equal(await w.cogs(sale.orderId), 2000);
  await w.orders.setStatus(sale.orderId, 'CANCELLED', undefined, 'Changed their mind');
  const after = await w.service.findOne(pickup.id);
  assert.deepEqual([after.status, after.unitsSold, after.unitsReturned, after.soldTotal, after.balance], ['CANCELLED', 0, 1, 0, 0]);
  assert.deepEqual(await w.shelf(), [10, 0]);
  assert.equal(await w.cogs(sale.orderId), 0, 'the cost came back off the books');
});

run('mistakes are refused and change nothing', async (w) => {
  const retail = await w.customer('Walk', 'RETAIL');
  await assert.rejects(w.take(1, retail), /retail customer/);
  await assert.rejects(w.take(11), /Only 10 of Flow Shoe EUR 42 on the shop floor/);
  const pickup = await w.take(2);
  const line = pickup.lines[0];
  await assert.rejects(w.service.sell(pickup.id, { lines: [{ lineId: line.id, sold: 2, returned: 1 }] }, 't'), /only 2 still with them/);
  await assert.rejects(w.service.sell(pickup.id, { lines: [{ lineId: line.id, sold: 0 }] }, 't'), /Nothing is marked as sold/);
  await assert.rejects(w.service.sell(pickup.id, { payment: { amount: 100 } }, 't', false), /permission to record payments/);
  await assert.rejects(w.service.sell(pickup.id, { payment: { amount: 9000 } }, 't', true), /more than the 7,000/);
  await assert.rejects(w.service.returnPairs(pickup.id, { lines: [{ lineId: line.id, quantity: 3 }] }), /only 2 still with them/);
  assert.deepEqual(await w.shelf(), [8, 2]);
  assert.equal(await w.orderCount(), 0);
});

run('two people reporting the same pair at once sell it only once', async (w) => {
  const pickup = await w.take(1);
  await w.take(1); // a second pair out, so the stock guard alone would not stop a double sale
  const results = await Promise.allSettled([w.service.sell(pickup.id, {}, 'a'), w.service.sell(pickup.id, {}, 'b')]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(await w.orderCount(), 1);
  assert.deepEqual(await w.shelf(), [8, 1]);
});

run('writing off what never came back is a loss, not a sale', async (w) => {
  const pickup = await w.take(2);
  const written = await w.service.writeOff(pickup.id, 'Lost', 'tester');
  assert.deepEqual([written.status, written.closeReason, written.unitsStillOut, written.soldTotal], ['WRITTEN_OFF', 'Lost', 0, 0]);
  assert.deepEqual(await w.shelf(), [8, 0]);
  assert.equal(await w.orderCount(), 0);
});

run('analytics: what each reseller and wholesaler took, sold, returned and owes', async (w) => {
  const bulk = await w.customer('Brian', 'WHOLESALE');
  const a = await w.take(2);
  await w.service.sell(a.id, { lines: [{ lineId: a.lines[0].id, sold: 1, returned: 1 }], payment: { amount: 3000 } }, 't', true);
  const b = await w.take(3, bulk);
  await w.service.returnPairs(b.id, {});
  await w.take(1);

  const all = await w.service.analytics({ storeId: w.store.id });
  const s = all.summary;
  assert.deepEqual([s.pickups, s.pairsTaken, s.pairsSold, s.pairsReturned, s.pairsOut, s.notSoldPickups], [3, 6, 1, 4, 1, 1]);
  assert.deepEqual([s.sellThrough, s.valueSold, s.collected, s.owed, s.valueOut], [0.2, 3500, 3000, 500, 3500]);
  assert.deepEqual(all.resellers.map((r) => [r.name, r.priceTier, r.pairsTaken, r.pairsSold]), [['Amina Shoes', 'RESELLER', 3, 1], ['Brian Trader', 'WHOLESALE', 3, 0]]);
  assert.deepEqual(all.products.map((p) => [p.name, p.taken, p.sold, p.returned, p.out, p.imageUrl]), [['Flow Shoe', 6, 1, 4, 1, 'https://img.test/flow.jpg']]);
  assert.deepEqual(all.pickups, []);

  const one = await w.service.analytics({ customerId: bulk.id });
  assert.deepEqual([one.summary.pickups, one.pickups.length, one.pickups[0].status], [1, 1, 'CANCELLED']);
  assert.equal((await w.service.analytics({ storeId: w.store.id, priceTier: 'WHOLESALE' })).summary.pickups, 1);
  assert.equal((await w.service.analytics({ storeId: w.store.id, from: '2019-01-01', to: '2019-01-31' })).summary.pickups, 0);
  await assert.rejects(w.service.analytics({ from: '2019-02-01', to: '2019-01-01' }), /before the start/);
});
