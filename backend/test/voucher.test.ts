import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { CheckoutService } from '../src/checkout/checkout.service';
import { buildReceipt } from '../src/common/receipt';
import { LedgerService } from '../src/ledger/ledger.service';
import { OrderService } from '../src/order/order.service';
import { SalesPostingService } from '../src/sales-posting/sales-posting.service';
import { applyVoucher, normaliseVoucherCode } from '../src/voucher/voucher.rules';
import { VoucherService } from '../src/voucher/voucher.service';

const END = new Date('2026-12-14T20:59:59.999Z'); // Monday 14 December, midnight in Nairobi
const voucher = { code: 'JAMHURI500', name: 'Jamhuri Day', amountKes: 500, startsAt: null, endsAt: END, isActive: true };
const at = (iso: string) => new Date(iso);

test('a code is read however it is typed', () => {
  assert.equal(normaliseVoucherCode('  jamhuri 500 '), 'JAMHURI500');
  assert.equal(normaliseVoucherCode(undefined), '');
});

test('the code takes 500 off retail goods up to the end of Monday in Nairobi, and nothing after', () => {
  const order = { goods: 4000, priceTier: 'RETAIL' };
  assert.deepEqual(applyVoucher(voucher, { ...order, now: at('2026-12-14T20:59:00Z') }), { ok: true, code: 'JAMHURI500', amount: 500 });
  assert.deepEqual(applyVoucher(voucher, { ...order, now: at('2026-12-14T21:00:00Z') }), { ok: false, message: 'That code ended on Monday 14 December.' });
  assert.deepEqual(applyVoucher({ ...voucher, isActive: false }, order), { ok: false, message: 'That voucher code is not valid.' });
  assert.deepEqual(applyVoucher(null, order), { ok: false, message: 'That voucher code is not valid.' });
});

test('retail only, and never more than the goods come to', () => {
  const now = at('2026-12-12T09:00:00Z');
  assert.equal(applyVoucher(voucher, { goods: 4000, priceTier: 'WHOLESALE', now }).ok, false);
  assert.equal(applyVoucher(voucher, { goods: 0, priceTier: 'RETAIL', now }).ok, false);
  assert.deepEqual(applyVoucher(voucher, { goods: 300, priceTier: 'RETAIL', now }), { ok: true, code: 'JAMHURI500', amount: 300 });
});

test('the receipt names the code apart from any other discount', () => {
  const receipt = buildReceipt({
    orderNumber: 'DE-1', storeName: 'Shop', placedAt: at('2026-12-12T09:00:00Z'), name: 'Ann', phone: '0722000000',
    lines: [{ name: 'Runner', quantity: 1, lineTotal: 4000 }], discount: 700, voucherCode: 'JAMHURI500', voucherDiscount: 500,
    shipping: 0, total: 3300, paid: 3300, payments: [{ method: 'MPESA', amount: 3300 }],
  })!;
  assert.match(receipt.message, /Discount: -KES 200\nVoucher JAMHURI500: -KES 500\nTotal: KES 3,300/);
});

const url = process.env.KITS_TEST_DATABASE_URL;
const db = url ? test : test.skip;
const TAG = 'VCHTEST';

db('the till and the website take the code off, charge the rest, and refuse a code that has ended', async () => {
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  await prisma.$connect();
  const cleanup = async () => {
    const orders = await prisma.order.findMany({ where: { OR: [{ store: { code: TAG } }, { voucherCode: { startsWith: TAG } }] }, select: { id: true } });
    const ids = orders.map((o) => o.id);
    await prisma.journalEntry.deleteMany({ where: { sourceId: { in: ids } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: ids } } });
    await prisma.order.deleteMany({ where: { id: { in: ids } } });
    await prisma.productVariant.deleteMany({ where: { sku: { startsWith: TAG } } });
    await prisma.product.deleteMany({ where: { sku: { startsWith: TAG } } });
    await prisma.customer.deleteMany({ where: { lastName: TAG } });
    await prisma.voucher.deleteMany({ where: { code: { startsWith: TAG } } });
    await prisma.store.deleteMany({ where: { code: TAG } });
  };
  await cleanup();
  try {
    // The migration puts the real code in, ending at midnight on Monday in Nairobi.
    const seeded = await prisma.voucher.findUniqueOrThrow({ where: { code: 'JAMHURI500' } });
    // Still usable, but off the banner once the Christmas code came in.
    assert.deepEqual([Number(seeded.amountKes), seeded.endsAt.toISOString(), seeded.isActive, seeded.showOnSite], [500, END.toISOString(), true, false]);
    // Christmas: KES 300, to the end of Thursday 31 December in Nairobi, on the banner.
    const xmas = await prisma.voucher.findUniqueOrThrow({ where: { code: 'XMAS300' } });
    assert.deepEqual([Number(xmas.amountKes), xmas.endsAt.toISOString(), xmas.isActive, xmas.showOnSite], [300, '2026-12-31T20:59:59.999Z', true, true]);

    const soon = new Date(Date.now() + 86_400_000);
    await prisma.voucher.create({ data: { code: `${TAG}LIVE`, name: 'Live', amountKes: 500, endsAt: soon } });
    await prisma.voucher.create({ data: { code: `${TAG}OVER`, name: 'Over', amountKes: 500, endsAt: new Date(Date.now() - 1000) } });
    const store = await prisma.store.create({ data: { code: TAG, name: 'Voucher shop' } });
    const category = await prisma.productCategory.upsert({ where: { slug: 'vchtest' }, update: {}, create: { name: 'VCHTEST', slug: 'vchtest' } });
    const product = await prisma.product.create({
      data: { sku: `${TAG}-P`, name: `${TAG} Runner`, slug: 'vchtest-runner', brand: 'Nike', categoryId: category.id, variants: { create: [{ sku: `${TAG}-42`, name: 'EUR 42', attributes: {}, priceKes: 4000, wholesalePriceKes: 3000 }] } },
      include: { variants: true },
    });
    const variantId = product.variants[0].id;

    const quiet = new Proxy({}, { get: () => async () => undefined }) as any;
    const posting = new SalesPostingService(prisma as any, new LedgerService(prisma as any));
    const orders = new OrderService(prisma as any, quiet, posting, quiet, quiet, quiet, quiet);
    const sale = (extra: Record<string, unknown>) => orders.create({ storeId: store.id, channel: 'IN_STORE', lines: [{ variantId, quantity: 2 }], ...extra } as any, 'till@x.test');
    const money = (o: any) => [Number(o.subtotal), Number(o.discount), o.voucherCode, Number(o.voucherDiscount), Number(o.total)];

    // One code per order, however many pairs are on it, alongside a discount given by hand.
    const counter = await sale({ voucherCode: `${TAG.toLowerCase()}live `, discount: 100 });
    assert.deepEqual(money(counter), [8000, 600, `${TAG}LIVE`, 500, 7400]);
    // Paying it records what was charged, not the price before the code.
    await orders.setStatus(counter.id, 'PAID', undefined, undefined, { method: 'MPESA', actor: 'till@x.test' });
    const paid = await orders.findOne(counter.id);
    assert.deepEqual([Number(paid.amountPaid), paid.balance], [7400, 0]);

    assert.deepEqual(money(await sale({})), [8000, 0, null, 0, 8000]);

    const before = await prisma.order.count({ where: { storeId: store.id } });
    await assert.rejects(sale({ voucherCode: `${TAG}OVER` }), /That code ended on/);
    await assert.rejects(sale({ voucherCode: 'NOPE' }), /not valid/);
    await assert.rejects(sale({ voucherCode: `${TAG}LIVE`, priceTier: 'WHOLESALE' }), /retail orders/);
    assert.equal(await prisma.order.count({ where: { storeId: store.id } }), before, 'a refused code places no order');

    // The website: Paystack is asked for the discounted figure.
    const asked: number[] = [];
    const paystack: any = { configured: true, initialise: async (o: any) => { asked.push(o.amountKes); return { authorization_url: 'https://pay.test/x', reference: o.reference }; } };
    const checkout = new CheckoutService(prisma as any, quiet, posting, paystack, quiet, quiet, quiet, quiet, quiet, quiet, quiet);
    const shopper = { firstName: 'Voucher', lastName: TAG, phone: '0722999111', storeId: store.id, lines: [{ variantId, quantity: 1 }] };
    const online = await checkout.start({ ...shopper, voucherCode: `${TAG}live` } as any, 'https://shop.test');
    assert.deepEqual([online.total, asked], [3500, [3500]]);
    const row = await prisma.order.findUniqueOrThrow({ where: { orderNumber: online.orderNumber } });
    assert.deepEqual(money(row), [4000, 500, `${TAG}LIVE`, 500, 3500]);
    await assert.rejects(checkout.start({ ...shopper, voucherCode: `${TAG}OVER` } as any, 'https://shop.test'), /That code ended on/);
    await assert.rejects(checkout.checkVoucher(`${TAG}live`, 'RESELLER'), /retail orders/);
    assert.equal((await checkout.checkVoucher(` ${TAG}live`)).amountKes, 500);
    await assert.rejects(checkout.checkVoucher('NOPE'), /not valid/);

    // The portal's count, and the off switch.
    const portal = new VoucherService(prisma as any);
    const mine = async () => (await portal.findAll()).find((v) => v.code === `${TAG}LIVE`)!;
    assert.deepEqual([(await mine()).orders, (await mine()).unpaidOrders, (await mine()).given], [2, 1, 1000]);
    await portal.update((await mine()).id, { isActive: false });
    await assert.rejects(sale({ voucherCode: `${TAG}LIVE` }), /not valid/);
    assert.equal((await mine()).isActive, false);
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
});
