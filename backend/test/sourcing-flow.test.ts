import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { InventoryService } from '../src/inventory/inventory.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { OrderService } from '../src/order/order.service';
import { SalesPostingService } from '../src/sales-posting/sales-posting.service';
import { SourcingService } from '../src/sourcing/sourcing.service';

/**
 * Sourcing against a real scratch database (KITS_TEST_DATABASE_URL). The point: which shop, cost, delivered, paid and
 * handed over are recorded per line or in bulk, the movement log shows the item passing through, and the shop's own
 * count, its stock value and the ledger are untouched.
 */
const url = process.env.KITS_TEST_DATABASE_URL;
const db = url ? test : test.skip;
const TAG = 'SRCTEST';

async function world() {
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  await prisma.$connect();
  const cleanup = async () => {
    const stores = (await prisma.store.findMany({ where: { code: { startsWith: TAG } }, select: { id: true } })).map((s) => s.id);
    const orders = (await prisma.order.findMany({ where: { storeId: { in: stores } }, select: { id: true } })).map((o) => o.id);
    await prisma.journalEntry.deleteMany({ where: { sourceId: { in: orders } } });
    await prisma.order.deleteMany({ where: { id: { in: orders } } });
    await prisma.stockMovement.deleteMany({ where: { storeId: { in: stores } } });
    await prisma.stockLevel.deleteMany({ where: { storeId: { in: stores } } });
    await prisma.productVariant.deleteMany({ where: { sku: { startsWith: TAG } } });
    await prisma.product.deleteMany({ where: { sku: { startsWith: TAG } } });
    await prisma.supplier.deleteMany({ where: { name: { startsWith: TAG } } });
    await prisma.store.deleteMany({ where: { id: { in: stores } } });
  };
  await cleanup();
  const posting = new SalesPostingService(prisma as any, new LedgerService(prisma as any));
  const inventory = new InventoryService(prisma as any, posting);
  const quiet = { notifyOrderPaid: async () => {}, accrue: async () => {}, reverseForOrder: async () => {}, trackPurchase: async () => {} } as any;
  const orders = new OrderService(prisma as any, inventory, posting, quiet, quiet, quiet, quiet);
  const sourcing = new SourcingService(prisma as any, inventory);
  const store = await prisma.store.create({ data: { code: `${TAG}-A`, name: 'Source shop' } });
  const product = await prisma.product.create({ data: { sku: `${TAG}-P`, slug: `${TAG.toLowerCase()}-p`, name: 'Sourced Shoe', featuredImageUrl: 'https://img.test/s.jpg' } as any });
  const variant = await prisma.productVariant.create({ data: { productId: product.id, sku: `${TAG}-V42`, name: 'EUR 42', priceKes: 4000, costKes: 1800, isDropShip: true } as any });
  const sell = (quantity = 1) => orders.create({ storeId: store.id, channel: 'IN_STORE', customerName: 'Wanjiru', lines: [{ variantId: variant.id, quantity }] } as any, 'till@x.test');
  const lineOf = async (orderId: string) => (await prisma.orderLine.findFirstOrThrow({ where: { orderId } })).id;
  return { prisma, inventory, orders, sourcing, store, variant, sell, lineOf, cleanup };
}
type World = Awaited<ReturnType<typeof world>>;
const run = (name: string, body: (w: World) => Promise<void>) => db(name, async () => {
  const w = await world();
  try { await body(w); } finally { await w.cleanup(); await w.prisma.$disconnect(); }
});

run('one line: source, cost, delivered, paid, handed over, with the log and nothing else moved', async (w) => {
  const order = await w.sell(2);
  const lineId = await w.lineOf(order.id);
  const journals = await w.prisma.journalEntry.count();
  const valueBefore = await w.inventory.value({ storeId: w.store.id });

  let line = await w.sourcing.update(lineId, { newSupplier: { name: `${TAG} Kamau Kicks` }, unitCostKes: 1700 } as any, 'till@x.test');
  assert.deepEqual([line.source?.name, line.source?.kind, line.costKes, line.paid, line.fulfillmentStatus], [`${TAG} Kamau Kicks`, 'SHOP', 3400, 'UNPAID', 'ORDERED_FROM_SUPPLIER']);
  assert.deepEqual(line.todo, ['DELIVERY', 'PAYMENT', 'HANDOVER']);

  line = await w.sourcing.update(lineId, { delivered: true, paid: 1000 } as any, 'till@x.test');
  assert.deepEqual([line.delivered, line.paid, line.owedKes, line.fulfillmentStatus], [true, 'PART', 2400, 'RECEIVED']);
  await assert.rejects(w.sourcing.update(lineId, { paid: 5000 } as any, 'x'), /more than the cost/);

  line = await w.sourcing.update(lineId, { paid: 'full', handedOver: true } as any, 'till@x.test');
  assert.deepEqual([line.paid, line.owedKes, line.handedOver, line.fulfillmentStatus, line.todo], ['PAID', 0, true, 'HANDED_TO_CUSTOMER', []]);

  const moves = await w.prisma.stockMovement.findMany({ where: { storeId: w.store.id }, orderBy: { createdAt: 'asc' } });
  assert.deepEqual(moves.map((m) => [m.type, m.bucket, m.quantity, m.quantityBefore, m.quantityAfter, m.orderId, m.createdBy]), [
    ['SOURCED_IN', 'SOURCED', 2, 0, 2, order.id, 'till@x.test'],
    ['SOURCED_OUT', 'SOURCED', -2, 2, 0, order.id, 'till@x.test'],
  ]);
  assert.equal(moves[0].notes, `From ${TAG} Kamau Kicks`);
  assert.equal(Number(moves[0].unitCostKes), 1700);
  assert.equal(await w.prisma.stockLevel.count({ where: { storeId: w.store.id } }), 0, 'never on the shop floor');
  assert.deepEqual((await w.inventory.value({ storeId: w.store.id })).totals, valueBefore.totals, 'stock value unchanged');
  assert.equal(await w.prisma.journalEntry.count(), journals, 'no journal entry');
});

run('bulk: one shop for many lines at once, and the summary owed per shop', async (w) => {
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push(await w.lineOf((await w.sell()).id));
  const summaryBefore = await w.sourcing.summary();
  assert.ok(summaryBefore.needsSource >= 3);

  const done = await w.sourcing.bulk({ lineIds: ids, newSupplier: { name: `${TAG} Gikomba Stall` }, unitCostKes: 1500, delivered: true } as any, 'boss@x.test');
  assert.equal(done.updated, 3);
  assert.equal(await w.prisma.supplier.count({ where: { name: `${TAG} Gikomba Stall` } }), 1, 'one new shop for the batch');
  const summary = await w.sourcing.summary();
  const shop = summary.suppliers.find((s) => s.name === `${TAG} Gikomba Stall`)!;
  assert.deepEqual([shop.lines, shop.owed], [3, 4500]);
  assert.equal(summary.needsSource, summaryBefore.needsSource - 3);

  const list = await w.sourcing.list({ status: 'unpaid', search: TAG } as any);
  assert.equal(list.total, 3);
  await assert.rejects(w.sourcing.bulk({ lineIds: ids, paid: 9999 } as any, 'x'), /more than the cost/);
  const after = await w.sourcing.list({ status: 'unpaid', search: TAG } as any);
  assert.equal(after.total, 3, 'a refused bulk change changes none of them');
});

run('the order screen buttons accept the sourcing record and log arrival and handover', async (w) => {
  const order = await w.sell();
  const lineId = await w.lineOf(order.id);
  await assert.rejects(w.orders.updateLineFulfillment(order.id, lineId, { status: 'ORDERED_FROM_SUPPLIER' } as any), /which shop or supplier/);
  await w.sourcing.update(lineId, { newSupplier: { name: `${TAG} Importer`, kind: 'SUPPLIER' } } as any, 'x');
  await w.orders.updateLineFulfillment(order.id, lineId, { status: 'RECEIVED' } as any, 'till@x.test');
  const line = (await w.sourcing.list({ status: 'all', search: order.orderNumber } as any)).items[0];
  assert.equal(line.delivered, true);
  const moves = await w.prisma.stockMovement.findMany({ where: { orderId: order.id } });
  assert.deepEqual(moves.map((m) => [m.type, m.quantity]), [['SOURCED_IN', 1]]);
});
