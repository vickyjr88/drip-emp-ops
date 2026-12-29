import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { ConsignmentService } from '../src/consignment/consignment.service';
import { InventoryService } from '../src/inventory/inventory.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { OrderService } from '../src/order/order.service';
import { SalesPostingService } from '../src/sales-posting/sales-posting.service';

/**
 * The stock movement log against a real scratch database (KITS_TEST_DATABASE_URL, with the default chart of accounts).
 * The point: every movement says who, when, why and the count before and after, and an adjustment is never a sale.
 */
const url = process.env.KITS_TEST_DATABASE_URL;
const db = url ? test : test.skip;
const TAG = 'STKADJ';

async function world() {
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  await prisma.$connect();
  const cleanup = async () => {
    const stores = (await prisma.store.findMany({ where: { code: { startsWith: TAG } }, select: { id: true } })).map((s) => s.id);
    const orders = (await prisma.order.findMany({ where: { storeId: { in: stores } }, select: { id: true } })).map((o) => o.id);
    const refs = (await prisma.consignment.findMany({ where: { storeId: { in: stores } }, select: { reference: true } })).map((c) => c.reference);
    await prisma.journalEntry.deleteMany({ where: { OR: [{ sourceId: { in: [...orders, ...refs] } }, { memo: { contains: TAG } }] } });
    await prisma.order.deleteMany({ where: { id: { in: orders } } });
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
  const inventory = new InventoryService(prisma as any, posting);
  const quiet = { notifyOrderPaid: async () => {}, accrue: async () => {}, reverseForOrder: async () => {}, trackPurchase: async () => {} } as any;
  const orders = new OrderService(prisma as any, inventory, posting, quiet, quiet, quiet, quiet);
  const consignments = new ConsignmentService(prisma as any, posting);
  const store = await prisma.store.create({ data: { code: `${TAG}-A`, name: 'Adjust shop' } });
  const product = await prisma.product.create({ data: { sku: `${TAG}-P`, slug: `${TAG.toLowerCase()}-p`, name: 'Adjust Shoe', featuredImageUrl: 'https://img.test/a.jpg' } as any });
  const variant = await prisma.productVariant.create({ data: { productId: product.id, sku: `${TAG}-V42`, name: 'EUR 42', priceKes: 4000, resellerPriceKes: 3500, costKes: 1500 } as any });
  const uncosted = await prisma.productVariant.create({ data: { productId: product.id, sku: `${TAG}-V43`, name: 'EUR 43', priceKes: 4000 } as any });
  const count = async (variantId = variant.id) =>
    (await prisma.stockLevel.findUnique({ where: { variantId_storeId: { variantId, storeId: store.id } } }))?.quantity ?? 0;
  const journals = () => prisma.journalEntry.count();
  const log = () => prisma.stockMovement.findMany({ where: { storeId: store.id }, orderBy: { createdAt: 'asc' } });
  return { prisma, inventory, orders, consignments, store, product, variant, uncosted, count, journals, log, cleanup };
}
type World = Awaited<ReturnType<typeof world>>;
const run = (name: string, body: (w: World) => Promise<void>) => db(name, async () => {
  const w = await world();
  try { await body(w); } finally { await w.cleanup(); await w.prisma.$disconnect(); }
});

run('adjustments move the count with a reason, before and after, and make no order, revenue or journal', async (w) => {
  const journalsBefore = await w.journals();
  const adjust = (body: Record<string, unknown>) => w.inventory.adjust({ variantId: w.variant.id, storeId: w.store.id, ...body } as any, 'till@x.test');

  const arrival = await adjust({ reason: 'NEW_ARRIVAL', quantity: 6, reference: 'DN-1', unitCostKes: 1400 });
  assert.deepEqual([arrival.movement.quantityBefore, arrival.movement.quantityAfter, arrival.level.quantity], [0, 6, 6]);
  assert.equal(Number(arrival.movement.unitCostKes), 1400, 'a cost given at arrival is kept');

  const sold = await adjust({ reason: 'SOLD_UNRECORDED', quantity: 2, notes: 'Saturday rush' });
  assert.deepEqual([sold.movement.type, sold.movement.quantity, sold.movement.quantityBefore, sold.movement.quantityAfter], ['ADJUSTMENT', -2, 6, 4]);
  assert.equal(Number(sold.movement.unitCostKes), 1500, 'otherwise the variant cost at the time');

  const counted = await adjust({ reason: 'COUNT_CORRECTION', countedQuantity: 3 });
  assert.deepEqual([counted.movement.quantity, counted.movement.quantityAfter], [-1, 3]);
  await adjust({ reason: 'RESTOCK', quantity: 2 });
  assert.equal(await w.count(), 5);

  await assert.rejects(adjust({ reason: 'LOST', quantity: 9 }), /Only 5 in stock/);
  await assert.rejects(adjust({ reason: 'OTHER', quantity: 1, direction: 'in' }), /note/);
  assert.equal(await w.count(), 5, 'a refused adjustment changes nothing');

  assert.equal(await w.prisma.order.count({ where: { storeId: w.store.id } }), 0, 'never an order');
  assert.equal(await w.journals(), journalsBefore, 'never a journal entry');
  const rows = await w.log();
  assert.deepEqual(rows.map((r) => [r.reason, r.createdBy]), [
    ['NEW_ARRIVAL', 'till@x.test'], ['SOLD_UNRECORDED', 'till@x.test'], ['COUNT_CORRECTION', 'till@x.test'], ['RESTOCK', 'till@x.test'],
  ]);
  for (const r of rows) assert.equal(r.quantityAfter! - r.quantityBefore!, r.quantity, 'after minus before is the movement');
});

run('a plain ADJUSTMENT movement is refused: it needs a reason', async (w) => {
  await assert.rejects(
    w.inventory.record({ variantId: w.variant.id, storeId: w.store.id, type: 'ADJUSTMENT', quantity: 1 } as any, 'x'),
    /needs a reason/,
  );
});

run('sales, returns and consignment movements are logged with before, after and the order', async (w) => {
  await w.inventory.adjust({ variantId: w.variant.id, storeId: w.store.id, reason: 'RESTOCK', quantity: 5 } as any, 'x');
  const order = await w.orders.create({ storeId: w.store.id, channel: 'IN_STORE', lines: [{ variantId: w.variant.id, quantity: 2 }] } as any, 'till@x.test');
  let rows = await w.log();
  const sale = rows.find((r) => r.type === 'SALE')!;
  assert.deepEqual([sale.quantity, sale.quantityBefore, sale.quantityAfter, sale.orderId, sale.reference, sale.createdBy], [-2, 5, 3, order.id, order.orderNumber, 'till@x.test']);

  await w.orders.setStatus(order.id, 'CANCELLED' as any, undefined, 'test');
  rows = await w.log();
  const back = rows.find((r) => r.type === 'RETURN')!;
  assert.deepEqual([back.quantity, back.quantityBefore, back.quantityAfter, back.orderId], [2, 3, 5, order.id]);

  const reseller = await w.prisma.customer.create({ data: { firstName: 'Amina', lastName: 'Trader', email: `${TAG.toLowerCase()}-amina@x.test`, phone: '0712000222', priceTier: 'RESELLER', businessName: 'Amina Shoes' } as any });
  const pickup = await w.consignments.create({ customerId: reseller.id, storeId: w.store.id, lines: [{ variantId: w.variant.id, quantity: 3 }] } as any, 'tester');
  await w.consignments.sell(pickup.id, { lines: [{ lineId: pickup.lines[0].id, sold: 1, returned: 1 }], payment: { amount: 3500, method: 'CASH' } } as any, 'tester', true);
  rows = await w.log();
  const pick = (type: string) => rows.filter((r) => r.type === type).map((r) => [r.bucket, r.quantity, r.quantityBefore, r.quantityAfter]);
  assert.deepEqual(pick('CONSIGNMENT_OUT'), [['FLOOR', -3, 5, 2]]);
  assert.deepEqual(pick('CONSIGNMENT_RETURN'), [['FLOOR', 1, 2, 3]]);
  assert.deepEqual(pick('CONSIGNMENT_SOLD'), [['CONSIGNMENT', -1, 3, 2]], 'the sale is settled before the return');
});

run('stock value: at cost, at retail, uncosted stock apart, and at an earlier date', async (w) => {
  await w.inventory.adjust({ variantId: w.variant.id, storeId: w.store.id, reason: 'RESTOCK', quantity: 4 } as any, 'x');
  await w.inventory.adjust({ variantId: w.uncosted.id, storeId: w.store.id, reason: 'NEW_ARRIVAL', quantity: 2 } as any, 'x');
  // Pretend the uncosted pair arrived after the 1st; the costed ones before it.
  await w.prisma.stockMovement.updateMany({ where: { storeId: w.store.id, variantId: w.variant.id }, data: { createdAt: new Date('2026-11-20T10:00:00Z') } });
  await w.prisma.stockMovement.updateMany({ where: { storeId: w.store.id, variantId: w.uncosted.id }, data: { createdAt: new Date('2026-12-10T10:00:00Z') } });

  const now = await w.inventory.value({ storeId: w.store.id });
  const shop = now.stores[0];
  assert.deepEqual([shop.units, shop.valueAtCost, shop.valueAtRetail, shop.unitsWithoutCost, shop.variantsWithoutCost], [6, 6000, 24000, 2, 1]);
  assert.equal(now.basis.method, 'CURRENT_COST');
  assert.deepEqual(now.withoutCost.items.map((i) => [i.sku, i.quantity]), [[`${TAG}-V43`, 2]]);

  const then = await w.inventory.value({ storeId: w.store.id, asOf: '2026-12-01' });
  assert.deepEqual([then.stores[0].units, then.stores[0].valueAtCost, then.stores[0].unitsWithoutCost], [4, 6000, 0]);
  const before = await w.inventory.value({ storeId: w.store.id, asOf: '2026-11-01' });
  assert.equal(before.stores[0].units, 0);
});
