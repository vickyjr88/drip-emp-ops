import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { CustomerAnalyticsService } from '../src/customer/customer-analytics.service';
import { ConsignmentService } from '../src/consignment/consignment.service';

/** A customer's analytics against a real scratch database (KITS_TEST_DATABASE_URL). */
const url = process.env.KITS_TEST_DATABASE_URL;
const db = url ? test : test.skip;
const TAG = 'CATEST';
const NOW = new Date('2019-03-20T09:00:00Z');

async function world() {
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  await prisma.$connect();
  const cleanup = async () => {
    const storeIds = (await prisma.store.findMany({ where: { code: { startsWith: TAG } }, select: { id: true } })).map((s) => s.id);
    await prisma.stockMovement.deleteMany({ where: { storeId: { in: storeIds } } });
    await prisma.stockLevel.deleteMany({ where: { storeId: { in: storeIds } } });
    await prisma.order.deleteMany({ where: { storeId: { in: storeIds } } });
    await prisma.consignment.deleteMany({ where: { storeId: { in: storeIds } } });
    await prisma.customer.deleteMany({ where: { email: { startsWith: TAG.toLowerCase() } } });
    await prisma.productVariant.deleteMany({ where: { sku: { startsWith: TAG } } });
    await prisma.product.deleteMany({ where: { sku: { startsWith: TAG } } });
    await prisma.store.deleteMany({ where: { id: { in: storeIds } } });
  };
  await cleanup();
  const store = await prisma.store.create({ data: { code: `${TAG}-A`, name: 'Moi Avenue' } });
  const product = async (key: string, name: string, brand: string, cost: number | null, sizes: string[]) => {
    const p = await prisma.product.create({ data: { sku: `${TAG}-${key}`, slug: `${TAG}-${key}`.toLowerCase(), name, brand, featuredImageUrl: `https://img.test/${key}.jpg` } as any });
    return Promise.all(sizes.map((size) => prisma.productVariant.create({ data: { productId: p.id, sku: `${TAG}-${key}-${size}`, name: `EUR ${size}`, priceKes: 4000, costKes: cost } as any })));
  };
  const [shoe42, shoe43] = await product('NB', 'New Balance 530', 'New Balance', 2500, ['42', '43']);
  const [loafer] = await product('LF', 'Loafers', 'Santoni', null, ['39']);
  const customer = await prisma.customer.create({ data: { firstName: 'Wanjiku', lastName: 'Kamau', email: `${TAG.toLowerCase()}-w@x.test`, phone: '+254712345987' } as any });
  let n = 0;
  const order = (placedAt: string, lines: Array<[{ id: string }, number, number]>, over: { status?: string; paid?: number; channel?: string; customerId?: string | null; phone?: string; shipping?: number } = {}) => {
    const goods = lines.reduce((sum, [, q, price]) => sum + q * price, 0);
    const total = goods + (over.shipping ?? 0);
    const status = over.status ?? 'PAID';
    const paid = over.paid ?? (status === 'PENDING' ? 0 : total);
    return prisma.order.create({
      data: {
        orderNumber: `${TAG}-${++n}`, storeId: store.id, status: status as any, channel: over.channel ?? 'IN_STORE', customerId: over.customerId === undefined ? customer.id : over.customerId,
        customerPhone: over.phone, subtotal: goods, shipping: over.shipping ?? 0, total, amountPaid: paid, placedAt: new Date(placedAt),
        lines: { create: lines.map(([v, quantity, price]) => ({ variantId: v.id, description: 'size only', quantity, unitPrice: price, lineTotal: quantity * price })) },
        ...(paid ? { payments: { create: [{ amount: paid, method: 'MPESA', receivedAt: new Date(placedAt) }] } } : {}),
      },
    });
  };
  const service = new CustomerAnalyticsService(prisma as any);
  const ask = (query: Record<string, string> = {}, withMargin = false) => service.analytics(customer.id, query as any, { withMargin }, NOW);
  return { prisma, service, ask, store, shoe42, shoe43, loafer, customer, order, cleanup };
}
const done = async (w: Awaited<ReturnType<typeof world>>) => { await w.cleanup(); await w.prisma.$disconnect(); };

db('all time: only real purchases are counted, itemised by product with sizes and photo; unpaid and cancelled are kept apart', async () => {
  const w = await world();
  try {
    await w.order('2019-03-01T08:00:00Z', [[w.shoe42, 1, 4000], [w.loafer, 1, 3000]], { shipping: 300 });
    await w.order('2019-03-11T08:00:00Z', [[w.shoe42, 2, 4000], [w.shoe43, 1, 4000]], { status: 'DELIVERED', paid: 10000 });
    await w.order('2019-03-12T08:00:00Z', [[w.loafer, 1, 3000]], { status: 'PENDING', channel: 'WEBSITE' });
    await w.order('2019-03-13T08:00:00Z', [[w.loafer, 1, 3000]], { status: 'CANCELLED' });
    const r = await w.ask();
    assert.deepEqual([r.period, r.range.from, r.range.to, r.comparison], ['all', '2019-03-01', '2019-03-20', null]);
    assert.deepEqual([r.summary.spent, r.summary.purchases, r.summary.units, r.summary.averagePurchase, r.summary.received], [19300, 2, 5, 9650, 20300]);
    assert.deepEqual([r.summary.unpaid, r.summary.closed, r.summary.grossProfit], [{ count: 1, value: 3000 }, { count: 1, value: 3000 }, null]);
    assert.deepEqual(r.items.map((i) => [i.name, i.units, i.amount, i.times]), [['New Balance 530', 4, 16000, 2], ['Loafers', 1, 3000, 1]]);
    assert.deepEqual(r.items[0].sizes, [{ size: 'EUR 42', units: 3 }, { size: 'EUR 43', units: 1 }]);
    assert.equal(r.items[0].imageUrl, 'https://img.test/NB.jpg');
    assert.deepEqual([r.lifetime.owes, r.lifetime.daysSinceLast, r.lifetime.averageDaysBetween, r.lifetime.favourites.brands[0]], [2000, 9, 10, { name: 'New Balance', units: 4 }]);
    assert.deepEqual(r.history.map((h) => [h.status, h.purchase]), [['CANCELLED', false], ['PENDING', false], ['DELIVERED', true], ['PAID', true]]);
    assert.deepEqual([r.history[3].lines[0].name, r.history[3].lines[0].size, r.historyTotal], ['New Balance 530', 'EUR 42', 4]);
    assert.ok(!('unitCost' in r.history[0].lines[0]), 'cost prices are not sent');
  } finally { await done(w); }
});

db('a day, a week, a month and a chosen range each count their own days, in Nairobi time, against the same stretch before', async () => {
  const w = await world();
  try {
    await w.order('2019-02-05T08:00:00Z', [[w.shoe42, 1, 1000]]);
    await w.order('2019-03-04T08:00:00Z', [[w.shoe42, 1, 2000]]);
    await w.order('2019-03-18T08:00:00Z', [[w.shoe42, 1, 4000]]);
    await w.order('2019-03-19T22:30:00Z', [[w.loafer, 2, 3000]]); // 01:30 on the 20th in Nairobi
    const day = await w.ask({ period: 'day', from: '2019-03-20' });
    assert.deepEqual([day.summary.spent, day.summary.units, day.comparison!.from, day.comparison!.spent], [6000, 2, '2019-03-19', 0]);
    const week = await w.ask({ period: 'week', from: '2019-03-18', to: '2019-03-20' });
    assert.deepEqual([week.summary.spent, week.grouping, week.series.map((s) => s.revenue)], [10000, 'day', [4000, 0, 6000]]);
    const month = await w.ask({ period: 'month', from: '2019-03-01', to: '2019-03-20' });
    assert.deepEqual([month.summary.spent, month.comparison!.from, month.comparison!.spent, month.comparison!.changes.spent], [12000, '2019-02-01', 1000, 1100]);
    const range = await w.ask({ from: '2019-02-01', to: '2019-02-28' });
    assert.deepEqual([range.period, range.summary.spent, range.items.length], ['range', 1000, 1]);
    assert.equal(range.lifetime.spent, 13000, 'the all-time figures do not move with the period');
    await assert.rejects(() => w.ask({ from: '2019-03-02', to: '2019-03-01' }), /before the start/);
    await assert.rejects(() => w.service.analytics('nobody', {} as any, { withMargin: false }), NotFoundException);
  } finally { await done(w); }
});

db('orders rung up under their number without linking them are included and marked; a filler number matches nobody', async () => {
  const w = await world();
  try {
    await w.order('2019-03-10T08:00:00Z', [[w.shoe42, 1, 4000]], { customerId: null, phone: '0712 345 987' });
    await w.order('2019-03-11T08:00:00Z', [[w.shoe42, 1, 4000]], { customerId: null, phone: '0733000111' });
    const r = await w.ask({}, true);
    assert.deepEqual([r.summary.purchases, r.linkedByPhone, r.history[0].linkedByPhone, r.summary.grossProfit], [1, 1, true, 1500]);
    await w.prisma.customer.update({ where: { id: w.customer.id }, data: { phone: '0700000000' } });
    await w.order('2019-03-12T08:00:00Z', [[w.shoe42, 1, 4000]], { customerId: null, phone: '0700000000' });
    assert.equal((await w.ask()).summary.purchases, 0);
  } finally { await done(w); }
});

db('a reseller’s pickup: pairs recorded sold on the pickup (before sales became orders) count once, pairs sold into an order count once, and what is owed and still out is shown', async () => {
  const w = await world();
  try {
    await w.prisma.stockLevel.create({ data: { variantId: w.shoe42.id, storeId: w.store.id, quantity: 20 } });
    const posting = { postConsignmentPayment: async () => undefined, postOrderCost: async () => undefined } as any;
    const consignments = new ConsignmentService(w.prisma as any, posting);
    const issue = async (quantity: number) => w.prisma.$transaction(async (tx) => {
      const c = await tx.consignment.create({ data: { reference: `${TAG}-C${quantity}`, customerId: w.customer.id, storeId: w.store.id, totalValue: quantity * 3000, lines: { create: [{ variantId: w.shoe42.id, description: 'EUR 42', quantityOut: quantity, unitPrice: 3000 }] } }, include: { lines: true } });
      await (consignments as any).moveStock(tx, { variantId: w.shoe42.id, storeId: w.store.id, quantity, direction: 'OUT', reference: c.reference, actor: 'test' });
      return c;
    });

    const kept = await issue(5);
    // As the old screen recorded it: two reported sold and part paid, on the pickup itself.
    await w.prisma.$transaction(async (tx) => {
      await (consignments as any).moveStock(tx, { variantId: w.shoe42.id, storeId: w.store.id, quantity: 2, direction: 'SOLD', reference: kept.reference, actor: 'test' });
      await tx.consignmentLine.update({ where: { id: kept.lines[0].id }, data: { quantitySold: 2 } });
      await tx.consignment.update({ where: { id: kept.id }, data: { soldValue: 6000, amountPaid: 4000, payments: { create: [{ amount: 4000, method: 'CASH' }] } } });
    });
    // And the rest, as it is done now: an order.
    await consignments.sell(kept.id, {});
    await issue(3);

    const now = new Date();
    const r = await w.service.analytics(w.customer.id, {} as any, { withMargin: false }, now);
    assert.deepEqual([r.summary.units, r.summary.spent, r.summary.purchases], [5, 15000, 2], '2 recorded on the pickup and 3 sold into an order: five pairs, once');
    assert.deepEqual(r.history.map((h) => [h.kind, h.total, h.purchase]).sort(), [['ORDER', 9000, true], ['PICKUP', 6000, true]]);
    assert.equal(r.lifetime.owes, 11000, '6,000 reported sold less 4,000 paid, plus the 9,000 order');
    assert.deepEqual(r.lifetime.outOnPickup, { units: 3, value: 9000 });
    assert.equal(r.summary.received, 4000);
  } finally { await done(w); }
});
