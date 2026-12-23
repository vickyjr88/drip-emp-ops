import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PickupFact, aging, byReseller, debtsOf, figures, pickupMoney } from '../src/consignment/consignment.metrics';

/** The consignment figures without a database: what was taken, sold, returned, paid and owed, how old the debt is, and who owes most. */

const NOW = new Date('2026-12-23T09:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

let seq = 0;
function pickup(over: Partial<PickupFact> & { who?: string } = {}): PickupFact {
  const who = over.who ?? 'A';
  seq += 1;
  return {
    id: `p${seq}`,
    status: 'OPEN',
    issuedAt: daysAgo(2),
    closedAt: null,
    dueDate: daysAgo(-1),
    soldValue: 0,
    amountPaid: 0,
    orders: [],
    customer: { id: who, name: `Shop ${who}`, code: null, priceTier: 'WHOLESALE', phone: '0700000000' },
    lines: [{ quantityOut: 2, quantitySold: 0, quantityReturned: 0, unitPrice: 1000, productId: 'x', name: 'Shoe', imageUrl: null }],
    ...over,
  };
}

test('value consigned, sold, returned, paid, owed and still out add up', () => {
  const p = [
    // Out with nothing decided: 2 pairs at 1,000 still out.
    pickup(),
    // 1 sold on an order half paid, 1 back.
    pickup({
      status: 'SETTLED', closedAt: daysAgo(1),
      lines: [{ quantityOut: 2, quantitySold: 1, quantityReturned: 1, unitPrice: 1500, productId: 'y', name: 'Boot', imageUrl: null }],
      orders: [{ status: 'DELIVERED', total: 1500, amountPaid: 500, placedAt: daysAgo(1) }],
    }),
    // Written off: one pair lost.
    pickup({
      status: 'WRITTEN_OFF', closedAt: daysAgo(1),
      lines: [{ quantityOut: 1, quantitySold: 0, quantityReturned: 0, unitPrice: 800, productId: 'z', name: 'Sandal', imageUrl: null }],
    }),
  ];
  const f = figures(p, NOW);
  assert.equal(f.valueTaken, 2000 + 3000 + 800);
  assert.equal(f.valueSold, 1500);
  assert.equal(f.valueReturned, 1500);
  assert.equal(f.valueWrittenOff, 800);
  assert.equal(f.collected, 500);
  assert.equal(f.owed, 1000);
  assert.equal(f.valueOut, 2000);
  assert.equal(f.exposure, 3000);
  assert.equal(f.pairsSold, 1);
  assert.equal(f.pairsReturned, 1);
  assert.equal(f.pairsLost, 1);
  // 1 sold of 3 whose fate is known.
  assert.equal(f.sellThrough, 1 / 3);
  assert.equal(f.oldestUnpaidDays, 1);
});

test('cancelled and refunded orders count for nothing', () => {
  const m = pickupMoney({
    soldValue: 0, amountPaid: 0,
    orders: [
      { status: 'CANCELLED', total: 2000, amountPaid: 0 },
      { status: 'REFUNDED', total: 1000, amountPaid: 1000 },
      { status: 'DELIVERED', total: 1200, amountPaid: 1200 },
    ],
  });
  assert.deepEqual(m, { sold: 1200, paid: 1200, owed: 0 });
});

test('an overpaid order does not cancel out another that is owing', () => {
  const m = pickupMoney({
    soldValue: 0, amountPaid: 0,
    orders: [
      { status: 'DELIVERED', total: 1000, amountPaid: 1500 },
      { status: 'DELIVERED', total: 2000, amountPaid: 0 },
    ],
  });
  assert.equal(m.owed, 2000);
  assert.equal(m.paid, 1500);
});

test('legacy money recorded on the pickup itself is counted once', () => {
  const m = pickupMoney({ soldValue: 1600, amountPaid: 600, orders: [] });
  assert.deepEqual(m, { sold: 1600, paid: 600, owed: 1000 });
  const debts = debtsOf({ soldValue: 1600, amountPaid: 600, orders: [], issuedAt: daysAgo(40), closedAt: daysAgo(35) });
  assert.deepEqual(debts, [{ amount: 1000, since: daysAgo(35) }]);
});

test('aging puts each debt in the bucket for how long it has been owed', () => {
  const p = [
    pickup({ status: 'SETTLED', closedAt: daysAgo(3), orders: [{ status: 'DELIVERED', total: 1000, amountPaid: 0, placedAt: daysAgo(3) }] }),
    pickup({ status: 'SETTLED', closedAt: daysAgo(7), orders: [{ status: 'DELIVERED', total: 500, amountPaid: 0, placedAt: daysAgo(7) }] }),
    pickup({ status: 'SETTLED', closedAt: daysAgo(8), orders: [{ status: 'DELIVERED', total: 700, amountPaid: 200, placedAt: daysAgo(8) }] }),
    pickup({ status: 'SETTLED', closedAt: daysAgo(45), orders: [{ status: 'DELIVERED', total: 900, amountPaid: 0, placedAt: daysAgo(45) }] }),
    // A paid order and a cancelled one add nothing.
    pickup({ status: 'SETTLED', closedAt: daysAgo(90), orders: [
      { status: 'DELIVERED', total: 900, amountPaid: 900, placedAt: daysAgo(90) },
      { status: 'CANCELLED', total: 900, amountPaid: 0, placedAt: daysAgo(90) },
    ] }),
    // Legacy debt, dated from when the pickup closed.
    pickup({ status: 'SETTLED', soldValue: 300, amountPaid: 0, issuedAt: daysAgo(100), closedAt: daysAgo(61) }),
  ];
  const rows = aging(p, NOW);
  assert.deepEqual(rows.map((r) => [r.key, r.amount, r.debts]), [
    ['0-7', 1500, 2],
    ['8-30', 500, 1],
    ['31-60', 900, 1],
    ['60+', 300, 1],
  ]);
  assert.equal(rows.reduce((n, r) => n + r.amount, 0), figures(p, NOW).owed);
});

test('aging with nothing owed still lists every bucket, all empty', () => {
  const rows = aging([pickup()], NOW);
  assert.equal(rows.length, 4);
  assert.ok(rows.every((r) => r.amount === 0 && r.debts === 0));
  assert.equal(figures([pickup()], NOW).oldestUnpaidDays, null);
});

test('resellers are ranked by what they owe, then by goods still out, then by sales', () => {
  const p = [
    // B owes nothing but holds 3,000 of stock.
    pickup({ who: 'B', lines: [{ quantityOut: 3, quantitySold: 0, quantityReturned: 0, unitPrice: 1000, productId: 'x', name: 'Shoe', imageUrl: null }] }),
    // C owes 500.
    pickup({ who: 'C', status: 'SETTLED', closedAt: daysAgo(1), lines: [{ quantityOut: 1, quantitySold: 1, quantityReturned: 0, unitPrice: 1000, productId: 'x', name: 'Shoe', imageUrl: null }],
      orders: [{ status: 'DELIVERED', total: 1000, amountPaid: 500, placedAt: daysAgo(1) }] }),
    // D owes nothing, holds nothing, sold the most.
    pickup({ who: 'D', status: 'SETTLED', closedAt: daysAgo(1), lines: [{ quantityOut: 5, quantitySold: 5, quantityReturned: 0, unitPrice: 1000, productId: 'x', name: 'Shoe', imageUrl: null }],
      orders: [{ status: 'DELIVERED', total: 5000, amountPaid: 5000, placedAt: daysAgo(1) }] }),
    // A holds 2,000 (the default pickup).
    pickup({ who: 'A' }),
  ];
  const rows = byReseller(p, NOW);
  assert.deepEqual(rows.map((r) => r.id), ['C', 'B', 'A', 'D']);
  assert.equal(rows[0].owed, 500);
  assert.equal(rows[1].exposure, 3000);
});

test('one reseller with several pickups is a single row with the sums', () => {
  const p = [
    pickup({ who: 'E', issuedAt: daysAgo(10) }),
    pickup({ who: 'E', issuedAt: daysAgo(1), status: 'CANCELLED', closedAt: daysAgo(1),
      lines: [{ quantityOut: 2, quantitySold: 0, quantityReturned: 2, unitPrice: 1000, productId: 'x', name: 'Shoe', imageUrl: null }] }),
  ];
  const [row] = byReseller(p, NOW);
  assert.equal(row.pickups, 2);
  assert.equal(row.valueTaken, 4000);
  assert.equal(row.valueReturned, 2000);
  assert.equal(row.valueOut, 2000);
  assert.equal(row.lastPickupAt.getTime(), daysAgo(1).getTime());
});
