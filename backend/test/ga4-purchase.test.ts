import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ga4Item, ga4PurchaseParams } from '../../web/app/lib/ga';

test('a paid order becomes a GA4 purchase in KES with its order number as transaction_id', () => {
  const params = ga4PurchaseParams({
    orderNumber: 'DE-10234',
    amountPaid: 6700,
    voucherCode: 'XMAS300',
    lines: [
      { sku: 'AF1-WHT-42', description: 'Nike Air Force 1 — White / 42', quantity: 1, lineTotal: 4000 },
      { sku: 'SOCK-BLK', description: 'Crew Socks — Black', quantity: 3, lineTotal: 3000 },
    ],
  });
  assert.equal(params.transaction_id, 'DE-10234');
  assert.equal(params.value, 6700);
  assert.equal(params.currency, 'KES');
  assert.equal(params.coupon, 'XMAS300');
  assert.deepEqual(params.items, [
    { item_id: 'AF1-WHT-42', item_name: 'Nike Air Force 1', item_variant: 'White / 42', price: 4000, quantity: 1 },
    { item_id: 'SOCK-BLK', item_name: 'Crew Socks', item_variant: 'Black', price: 1000, quantity: 3 },
  ]);
});

test('no coupon key when no voucher was used', () => {
  const params = ga4PurchaseParams({ orderNumber: 'DE-1', amountPaid: 100, voucherCode: null, lines: [] });
  assert.equal('coupon' in params, false);
  assert.deepEqual(params.items, []);
});

test('a line without a variant keeps the whole description as its name', () => {
  assert.deepEqual(ga4Item({ sku: 'X', description: 'Gift card', quantity: 2, lineTotal: 1001 }), {
    item_id: 'X', item_name: 'Gift card', price: 500.5, quantity: 2,
  });
});

test('the steps before a purchase: view_item, add_to_cart and begin_checkout, in KES, named like the purchase items', async () => {
  const { ga4ViewItemParams, ga4AddToCartParams, ga4BeginCheckoutParams } = await import('../../web/app/lib/ga');
  assert.deepEqual(ga4ViewItemParams({ id: 'p1', name: 'Air Max 90 Black', price: 3800, brand: 'Nike', category: 'Sneakers' }), {
    currency: 'KES', value: 3800,
    items: [{ item_id: 'p1', item_name: 'Air Max 90 Black', item_brand: 'Nike', item_category: 'Sneakers', price: 3800, quantity: 1 }],
  });
  // A product with no price yet is reported at zero, never NaN.
  assert.equal(ga4ViewItemParams({ id: 'p2', name: 'X', price: Number.NaN }).value, 0);
  assert.deepEqual(ga4AddToCartParams({ sku: 'AM90-BLK-42', name: 'Air Max 90 Black', size: 'EUR 42', priceKes: 3800, quantity: 2 }), {
    currency: 'KES', value: 7600,
    items: [{ item_id: 'AM90-BLK-42', item_name: 'Air Max 90 Black', item_variant: 'EUR 42', price: 3800, quantity: 2 }],
  });
  const checkout = ga4BeginCheckoutParams([
    { sku: 'AM90-BLK-42', name: 'Air Max 90 Black', size: 'EUR 42', priceKes: 3800, quantity: 1 },
    { sku: 'W-1', name: 'Curren 8407', size: '', priceKes: 3000, quantity: 1 },
  ], 6800);
  assert.equal(checkout.value, 6800);
  assert.deepEqual(checkout.items.map((i) => i.item_id), ['AM90-BLK-42', 'W-1']);
  assert.equal('item_variant' in checkout.items[1], false);
});

test('an event waits for the GA config command, then queues as gtag arguments', async () => {
  process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID = 'G-TEST';
  const { trackGa4AddToCart, gaConfigured } = await import('../../web/app/lib/ga');
  const args = function (..._a: unknown[]) { return arguments; } as (...a: unknown[]) => IArguments;
  // The live bug: view_item ahead of js/config.
  assert.equal(gaConfigured([args('set', 'developer_id', true), args('event', 'view_item', {})]), false);
  assert.equal(gaConfigured([args('js', new Date()), args('config', 'G-TEST'), { event: 'gtm.dom' }]), true);
  assert.equal(gaConfigured(undefined), false);

  const g = globalThis as any;
  g.window = { dataLayer: [args('js', new Date()), args('config', 'G-TEST')] };
  trackGa4AddToCart({ sku: 'S', name: 'Shoe', size: 'EUR 41', priceKes: 3500 });
  const entry = g.window.dataLayer[2];
  assert.equal(Object.prototype.toString.call(entry), '[object Arguments]');
  assert.equal(entry[0], 'event');
  assert.equal(entry[1], 'add_to_cart');
  delete g.window;
});
