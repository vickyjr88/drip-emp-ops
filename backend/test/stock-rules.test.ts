import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adjustmentDelta, countsAt, effectOf, valueRows } from '../src/inventory/stock-rules';

test('each reason moves stock its own way', () => {
  assert.equal(adjustmentDelta({ reason: 'SOLD_UNRECORDED', quantity: 2 }, 5), -2);
  assert.equal(adjustmentDelta({ reason: 'LOST', quantity: 1 }, 5), -1);
  assert.equal(adjustmentDelta({ reason: 'NEW_ARRIVAL', quantity: 6 }, 0), 6);
  assert.equal(adjustmentDelta({ reason: 'RESTOCK', quantity: 3 }, 2), 3);
  assert.equal(adjustmentDelta({ reason: 'FOUND', quantity: 1 }, 0), 1);
  assert.equal(adjustmentDelta({ reason: 'OTHER', quantity: 2, direction: 'out', notes: 'given to a model' }, 4), -2);
  assert.equal(adjustmentDelta({ reason: 'OTHER', quantity: 2, direction: 'in', notes: 'swap' }, 0), 2);
});

test('a count correction sets the count, up or down', () => {
  assert.equal(adjustmentDelta({ reason: 'COUNT_CORRECTION', countedQuantity: 3 }, 7), -4);
  assert.equal(adjustmentDelta({ reason: 'COUNT_CORRECTION', countedQuantity: 9 }, 7), 2);
  assert.equal(adjustmentDelta({ reason: 'COUNT_CORRECTION', countedQuantity: 0 }, 1), -1);
  assert.throws(() => adjustmentDelta({ reason: 'COUNT_CORRECTION', countedQuantity: 7 }, 7), /already says 7/);
  assert.throws(() => adjustmentDelta({ reason: 'COUNT_CORRECTION' }, 7), /quantity counted/);
});

test('bad adjustments are refused with a reason staff can read', () => {
  assert.throws(() => adjustmentDelta({ reason: 'SOLD_UNRECORDED', quantity: 3 }, 2), /Only 2 in stock/);
  assert.throws(() => adjustmentDelta({ reason: 'RESTOCK', quantity: 0 }, 2), /1 or more/);
  assert.throws(() => adjustmentDelta({ reason: 'RESTOCK', quantity: 1.5 }, 2), /1 or more/);
  assert.throws(() => adjustmentDelta({ reason: 'OTHER', quantity: 1, direction: 'in' }, 2), /note/);
  assert.throws(() => adjustmentDelta({ reason: 'OTHER', quantity: 1, notes: 'x' }, 2), /coming in or going out/);
});

test('consignment movements move the two counts in opposite directions', () => {
  const m = (type: any, quantity: number, bucket: any = 'FLOOR') => ({ variantId: 'v', storeId: 's', type, quantity, bucket });
  assert.deepEqual(effectOf(m('CONSIGNMENT_OUT', -2)), { quantity: -2, onConsignment: 2 });
  assert.deepEqual(effectOf(m('CONSIGNMENT_RETURN', 1)), { quantity: 1, onConsignment: -1 });
  assert.deepEqual(effectOf(m('CONSIGNMENT_SOLD', -1, 'CONSIGNMENT')), { quantity: 0, onConsignment: -1 });
  assert.deepEqual(effectOf(m('DAMAGE', -1, 'CONSIGNMENT')), { quantity: 0, onConsignment: -1 });
  assert.deepEqual(effectOf(m('SALE', -1)), { quantity: -1, onConsignment: 0 });
});

test('counts at an earlier date undo every movement since', () => {
  const now = new Map([['v|s', { quantity: 4, onConsignment: 1 }]]);
  const since = [
    { variantId: 'v', storeId: 's', type: 'PURCHASE' as const, bucket: 'FLOOR' as const, quantity: 5 },
    { variantId: 'v', storeId: 's', type: 'SALE' as const, bucket: 'FLOOR' as const, quantity: -2 },
    { variantId: 'v', storeId: 's', type: 'CONSIGNMENT_OUT' as const, bucket: 'FLOOR' as const, quantity: -1 },
    { variantId: 'w', storeId: 's', type: 'PURCHASE' as const, bucket: 'FLOOR' as const, quantity: 3 },
  ];
  const then = countsAt(now, since);
  assert.deepEqual(then.get('v|s'), { quantity: 2, onConsignment: 0 });
  assert.deepEqual(then.get('w|s'), { quantity: -3, onConsignment: 0 });
  assert.deepEqual(now.get('v|s'), { quantity: 4, onConsignment: 1 }, 'today is left untouched');
});

test('stock with no cost is counted apart, never valued at zero', () => {
  const out = valueRows([
    { storeId: 'a', quantity: 3, onConsignment: 1, costKes: 1500, priceKes: 3500 },
    { storeId: 'a', quantity: 2, onConsignment: 0, costKes: null, priceKes: 4000 },
    { storeId: 'a', quantity: 0, onConsignment: 0, costKes: null, priceKes: 4000 },
    { storeId: 'b', quantity: 1, onConsignment: 0, costKes: 0, priceKes: 1000 },
  ]);
  assert.deepEqual(out.get('a'), {
    units: 5, valueAtCost: 4500, valueAtRetail: 18500, unitsWithoutCost: 2, variantsWithoutCost: 1,
    retailWithoutCost: 8000, onConsignmentUnits: 1, onConsignmentAtCost: 1500,
  });
  assert.equal(out.get('b')!.variantsWithoutCost, 1);
});
