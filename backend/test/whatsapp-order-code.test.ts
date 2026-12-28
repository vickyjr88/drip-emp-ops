import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import {
  ORDER_CODE_ALPHABET, ORDER_CODE_PATTERN, describeOrderCode, normaliseOrderCode, orderCodeFromMessage, sanitiseOrderCodeItems,
} from '../src/whatsapp-order/whatsapp-order-code';
import { ga4PurchaseBody } from '../src/ga4-conversion/ga4-purchase';
import * as web from '../../web/app/lib/whatsapp-order';
import { ga4WhatsAppOrderClickParams } from '../../web/app/lib/ga';
import { CartLeadService } from '../src/cart-lead/cart-lead.service';
import { OrderService } from '../src/order/order.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { SalesPostingService } from '../src/sales-posting/sales-posting.service';

test('the storefront makes codes the backend accepts, from the same alphabet', () => {
  assert.equal(web.ORDER_CODE_ALPHABET, ORDER_CODE_ALPHABET);
  for (let i = 0; i < 500; i += 1) assert.match(web.newOrderCode(), ORDER_CODE_PATTERN);
  // Each byte picks a character directly: 0 is "2", 31 is "Z", 32 wraps to "2".
  assert.equal(web.newOrderCode(() => new Uint8Array([0, 31, 32, 8, 255])), 'WA-2Z2AZ');
});

test('a code typed by staff is read forgivingly, but never guessed', () => {
  assert.equal(normaliseOrderCode('WA-7K3QX'), 'WA-7K3QX');
  assert.equal(normaliseOrderCode(' wa-7k3qx '), 'WA-7K3QX');
  assert.equal(normaliseOrderCode('wa7k3qx'), 'WA-7K3QX');
  assert.equal(normaliseOrderCode('7K3QX'), 'WA-7K3QX');
  assert.equal(normaliseOrderCode('WA 7K3 QX'), 'WA-7K3QX');
  // A five-character body that starts with W, A is still a body, not a prefix.
  assert.equal(normaliseOrderCode('WAB2C'), 'WA-WAB2C');
  // 0, O, 1 and I are not in the alphabet: rejected, not turned into something else.
  assert.equal(normaliseOrderCode('WA-7K3Q0'), null);
  assert.equal(normaliseOrderCode('WA-7K3QO'), null);
  assert.equal(normaliseOrderCode('WA-7K3Q'), null);
  assert.equal(normaliseOrderCode(''), null);
  assert.equal(normaliseOrderCode(undefined), null);
});

test('the code line the storefront writes is the one read back out of a WhatsApp lead', () => {
  const message = ['Hello Drip Emporium, I would like to order:', '- 1 x Air Max 90 (EUR 42) - KES 3,800', '', 'Total: KES 3,800', web.orderCodeLine('WA-7K3QX'), '', 'Name: Wanjiru'].join('\n');
  assert.equal(orderCodeFromMessage(message), 'WA-7K3QX');
  assert.equal(orderCodeFromMessage('Hello, what sizes do you have?'), null);
  assert.equal(orderCodeFromMessage(null), null);
});

test('the GA session id is read from both cookie formats, for the right stream only', () => {
  const gs1 = '_ga=GA1.1.111.222; _ga_ABC123=GS1.1.1735400000.4.1.1735400300.0.0.0; other=1';
  assert.equal(web.gaSessionIdFromCookie(gs1, 'G-ABC123'), '1735400000');
  const gs2 = '_ga_ABC123=GS2.1.s1735400999$o5$g1$t1735401000$j60$l0$h0';
  assert.equal(web.gaSessionIdFromCookie(gs2, 'G-ABC123'), '1735400999');
  assert.equal(web.gaSessionIdFromCookie(gs1, 'G-OTHER'), undefined);
  assert.equal(web.gaSessionIdFromCookie(gs1, undefined), undefined);
  assert.equal(web.gaSessionIdFromCookie('_ga_ABC123=garbage', 'G-ABC123'), undefined);
});

test('the whatsapp_order_click event is in KES with the items, the size only when one was chosen', () => {
  assert.deepEqual(ga4WhatsAppOrderClickParams([{ sku: 'AM90-BLK-42', name: 'Air Max 90 Black', size: 'EUR 42', priceKes: 3800 }], 3800, 'WA-7K3QX'), {
    currency: 'KES', value: 3800, order_code: 'WA-7K3QX',
    items: [{ item_id: 'AM90-BLK-42', item_name: 'Air Max 90 Black', item_variant: 'EUR 42', price: 3800, quantity: 1 }],
  });
  const noSize = ga4WhatsAppOrderClickParams([{ sku: 'p1', name: 'Air Max 90 Black', size: null, priceKes: 3500 }], Number.NaN);
  assert.equal(noSize.value, 0);
  assert.equal('item_variant' in noSize.items[0], false);
  assert.equal('order_code' in noSize, false);
});

test('items from the open click endpoint are cut to the GA4 shape and size', () => {
  assert.deepEqual(sanitiseOrderCodeItems([
    { item_id: 'A', item_name: 'Air Max', item_variant: 'EUR 42', price: 3800, quantity: 1, extra: 'dropped' },
    { item_id: '', item_name: 'no id' },
    { item_id: 'B', item_name: 'x'.repeat(500), price: -5, quantity: 1000 },
    'not an object',
  ]), [
    { item_id: 'A', item_name: 'Air Max', item_variant: 'EUR 42', price: 3800, quantity: 1 },
    { item_id: 'B', item_name: 'x'.repeat(120), price: 0, quantity: 1 },
  ]);
  assert.deepEqual(sanitiseOrderCodeItems('nope'), []);
  const now = new Date('2026-12-28T12:00:00Z');
  assert.equal(describeOrderCode({ items: [{ item_id: 'A', item_name: 'Air Max', item_variant: 'EUR 42', price: 1, quantity: 1 }], createdAt: new Date('2026-12-28T09:00:00Z') }, now), 'Air Max, EUR 42 · tapped 3 h ago');
});

test('the server purchase carries the session id only with the visitor\'s own client id', () => {
  const base = { orderNumber: 'DE-1', amountPaid: 3800, lines: [{ sku: 'A', description: 'Air Max — EUR 42', quantity: 1, lineTotal: 3800 }] };
  const linked = ga4PurchaseBody({ ...base, gaClientId: '111.222', gaSessionId: '1735400000' });
  assert.equal(linked.client_id, '111.222');
  assert.equal((linked.events[0].params as any).session_id, '1735400000');
  const anonymous = ga4PurchaseBody({ ...base, gaClientId: null, gaSessionId: '1735400000' });
  assert.equal('session_id' in anonymous.events[0].params, false);
  const badSession = ga4PurchaseBody({ ...base, gaClientId: '111.222', gaSessionId: 'x' });
  assert.equal('session_id' in badSession.events[0].params, false);
});

/** The whole path against a scratch database (KITS_TEST_DATABASE_URL, with the default chart of accounts in it). */
const url = process.env.KITS_TEST_DATABASE_URL;
const db = url ? test : test.skip;
const TAG = 'WACODETEST';

db('a WhatsApp tap\'s code, entered on New order, sends the paid sale to GA4 under the tapping visitor', async () => {
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  await prisma.$connect();
  const codes = ['WA-TSTA2', 'WA-TSTB3', 'WA-TSTC4'];
  const cleanup = async () => {
    const ids = (await prisma.order.findMany({ where: { store: { code: TAG } }, select: { id: true } })).map((o) => o.id);
    await prisma.whatsAppOrderCode.deleteMany({ where: { code: { in: codes } } });
    await prisma.journalEntry.deleteMany({ where: { sourceId: { in: ids } } });
    await prisma.order.deleteMany({ where: { id: { in: ids } } });
    await prisma.product.deleteMany({ where: { sku: `${TAG}-P` } });
    await prisma.store.deleteMany({ where: { code: TAG } });
    await prisma.whatsAppClick.deleteMany({ where: { source: { startsWith: TAG } } });
  };
  await cleanup();
  const quiet = new Proxy({}, { get: () => async () => undefined }) as any;
  const sent: any[] = [];
  const ga4 = { configured: true, trackPurchase: async (order: any) => { sent.push(order); return true; } } as any;
  try {
    const store = await prisma.store.create({ data: { code: TAG, name: 'WA code shop' } });
    const category = await prisma.productCategory.upsert({ where: { slug: 'wacodetest' }, update: {}, create: { name: 'WACODETEST', slug: 'wacodetest' } });
    const product = await prisma.product.create({
      data: { sku: `${TAG}-P`, name: 'Air Max 90 Black', slug: 'wacodetest-am90', brand: 'Nike', categoryId: category.id, variants: { create: [{ sku: `${TAG}-42`, name: 'EUR 42', attributes: {}, priceKes: 3800 }] } },
      include: { variants: true },
    });
    const variantId = product.variants[0].id;

    // The tap: the click endpoint stores the code with the visitor's GA ids. A second report of the same code keeps the first.
    const leads = new CartLeadService(prisma as any, quiet, quiet, quiet, quiet, quiet, quiet);
    const tap = { source: `${TAG}-product-page`, orderCode: codes[0], gaClientId: '111.222', gaSessionId: '1735400000', items: [{ item_id: `${TAG}-42`, item_name: 'Air Max 90 Black', item_variant: 'EUR 42', price: 3800, quantity: 1 }], valueKes: 3800, productSlug: 'wacodetest-am90' };
    await leads.recordWhatsAppClick(tap as any);
    await leads.recordWhatsAppClick({ ...tap, gaClientId: '999.999' } as any);
    const stored = await prisma.whatsAppOrderCode.findUniqueOrThrow({ where: { code: codes[0] } });
    assert.deepEqual([stored.gaClientId, stored.gaSessionId, Number(stored.valueKes)], ['111.222', '1735400000', 3800]);
    // A plain tap (the floating button) stores no code, as before.
    await leads.recordWhatsAppClick({ source: `${TAG}-float` } as any);
    assert.equal(await prisma.whatsAppOrderCode.count({ where: { code: { in: codes } } }), 1);

    const orders = new OrderService(prisma as any, quiet, new SalesPostingService(prisma as any, new LedgerService(prisma as any)), quiet, quiet, quiet, quiet, undefined, ga4);
    const sale = (extra: Record<string, unknown>) => orders.create({ storeId: store.id, channel: 'WHATSAPP', shippingAddress: 'Kilimani', lines: [{ variantId, quantity: 1 }], ...extra } as any, 'till@x.test');

    // What New order shows while the code is typed (lower case, no dash, as staff might).
    const check = await orders.lookupOrderCode('wa tsta2');
    assert.equal(check.found, true);
    assert.equal(check.usedBy, null);
    assert.match(check.message, /^Air Max 90 Black, EUR 42 · tapped \d+ min ago$/);
    assert.equal('gaClientId' in check, false, 'the till never sees the GA ids');
    assert.equal((await orders.lookupOrderCode('WA-TSTB3')).found, false);
    assert.equal((await orders.lookupOrderCode('hello')).found, false);

    // Recording the sale with the code: the order takes the visitor's GA ids, and the code is spent.
    const order = await sale({ whatsappOrderCode: 'wa-tsta2' });
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { whatsappOrderCode: true } });
    assert.deepEqual([row.gaClientId, row.gaSessionId, row.whatsappOrderCode?.code], ['111.222', '1735400000', codes[0]]);
    assert.equal((await orders.lookupOrderCode(codes[0])).usedBy?.orderNumber, order.orderNumber);

    // Not paid yet: nothing goes to GA. Paid: one purchase, under the visitor and visit, items named like the website's.
    assert.equal(sent.length, 0);
    await orders.recordPayment(order.id, { amount: 3800, method: 'MPESA' } as any, 'till@x.test');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(sent.length, 1);
    assert.deepEqual(
      { ...sent[0], lines: sent[0].lines },
      { orderNumber: order.orderNumber, amountPaid: 3800, voucherCode: null, gaClientId: '111.222', gaSessionId: '1735400000', lines: [{ sku: `${TAG}-42`, description: 'Air Max 90 Black — EUR 42', quantity: 1, lineTotal: 3800 }] },
    );

    // The same code again, an unknown one and a malformed one are refused, and place no order.
    const before = await prisma.order.count({ where: { storeId: store.id } });
    await assert.rejects(sale({ whatsappOrderCode: codes[0] }), new RegExp(`already on order ${order.orderNumber}`));
    await assert.rejects(sale({ whatsappOrderCode: codes[1] }), /No WhatsApp tap with the code WA-TSTB3/);
    await assert.rejects(sale({ whatsappOrderCode: 'WA-0000' }), /is not a WhatsApp order code/);
    assert.equal(await prisma.order.count({ where: { storeId: store.id } }), before);

    // A WhatsApp sale without a code (the field is optional) is recorded as before and, with no visitor behind it, not sent to GA.
    const plain = await sale({ whatsappOrderCode: '  ' });
    await orders.setStatus(plain.id, 'PAID', undefined, undefined, { method: 'CASH', actor: 'till@x.test' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(sent.length, 1);
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
});
