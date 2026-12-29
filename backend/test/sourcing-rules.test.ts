import assert from 'node:assert/strict';
import { test } from 'node:test';
import { owed, paidStatus, resolve, todo } from '../src/sourcing/sourcing-rules';

const blank = { costKes: null, paidKes: 0, delivered: false, handedOver: false };

test('paid in full, in part, not at all, or against a cost nobody entered', () => {
  assert.equal(paidStatus(2000, 0), 'UNPAID');
  assert.equal(paidStatus(2000, 500), 'PART');
  assert.equal(paidStatus(2000, 2000), 'PAID');
  assert.equal(paidStatus(null, 0), 'UNPAID');
  assert.equal(paidStatus(null, 300), 'NO_COST');
  assert.equal(owed(2000, 500), 1500);
  assert.equal(owed(null, 500), 0);
});

test('cost per pair is multiplied by the quantity; paid in full pays the cost', () => {
  assert.deepEqual(resolve(blank, { unitCostKes: 1500 }, 2), { ...blank, costKes: 3000 });
  assert.deepEqual(resolve({ ...blank, costKes: 3000 }, { paid: 'full' }, 2), { ...blank, costKes: 3000, paidKes: 3000 });
  assert.deepEqual(resolve({ ...blank, costKes: 3000, paidKes: 3000 }, { paid: 'none' }, 2), { ...blank, costKes: 3000, paidKes: 0 });
  assert.equal(resolve({ ...blank, costKes: 3000 }, { paid: 1000 }, 2).paidKes, 1000);
});

test('refused: paying in full with no cost, paying more than the cost, handing over before delivery', () => {
  assert.throws(() => resolve(blank, { paid: 'full' }, 1), /Enter what it cost/);
  assert.throws(() => resolve({ ...blank, costKes: 1000 }, { paid: 1500 }, 1), /more than the cost/);
  assert.throws(() => resolve(blank, { handedOver: true }, 1), /delivered to the shop/);
  assert.throws(() => resolve({ ...blank, delivered: true, handedOver: true }, { handedOver: false }, 1), /already been handed/);
  assert.throws(() => resolve(blank, { costKes: -1 }, 1), /0 or more/);
});

test('what is left to do, in order', () => {
  assert.deepEqual(todo({ supplierId: null, costKes: null, paidKes: 0, delivered: false, handedOver: false }), ['SOURCE', 'COST', 'DELIVERY', 'PAYMENT', 'HANDOVER']);
  assert.deepEqual(todo({ supplierId: 's', costKes: 1000, paidKes: 1000, delivered: true, handedOver: false }), ['HANDOVER']);
  assert.deepEqual(todo({ supplierId: 's', costKes: 1000, paidKes: 1000, delivered: true, handedOver: true }), []);
});
