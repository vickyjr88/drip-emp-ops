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
