import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeCustomerBi,
  computeExecutiveBi,
  computeExplorer,
  computeForecast,
  computeMerchandisingBi,
  computeOperationsBi,
  payrollOverlapFactor,
  type BiConsignmentFact,
  type BiOrderFact,
  type BiProductSnapshot,
} from '../src/bi/bi.metrics';

let seq = 0;
function makeOrder(over: Partial<BiOrderFact> = {}): BiOrderFact {
  const id = `ord-${++seq}`;
  return {
    id,
    orderNumber: `ORD-${seq}`,
    status: 'PAID',
    channel: 'WHATSAPP',
    priceTier: 'RETAIL',
    storeId: 's1',
    storeName: 'Nairobi CBD',
    createdBy: 'staff@drip.test',
    customerId: null,
    customerName: 'Amina',
    customerPhone: '0712345678',
    customerEmail: null,
    sessionId: null,
    source: 'facebook',
    medium: 'cpc',
    subtotal: 4000,
    discount: 0,
    voucherDiscount: 0,
    shipping: 0,
    tax: 0,
    total: 4000,
    amountPaid: 4000,
    closeReason: null,
    placedAt: new Date('2026-11-10T10:00:00Z'),
    firstPaymentAt: new Date('2026-11-10T10:30:00Z'),
    paymentMethods: ['MPESA'],
    lines: [
      {
        productId: 'p1',
        productName: 'Air Force 1',
        productSlug: 'air-force-1',
        line: 'SHOP',
        categoryName: 'Sneakers',
        brand: 'Nike',
        variantId: 'v1',
        variantName: 'EUR 42',
        quantity: 1,
        lineTotal: 4000,
        discount: 0,
        unitCost: 2200,
      },
    ],
    ...over,
  };
}

test('executive waterfall computes true net contribution and hides financials when unpermitted', () => {
  const orders = [
    makeOrder({ total: 4300, shipping: 300, discount: 200, voucherDiscount: 200 }),
    makeOrder({ total: 4000 }),
    makeOrder({ status: 'PENDING', total: 4000, amountPaid: 0 }),
    makeOrder({ status: 'CANCELLED', total: 4000, closeReason: 'Never paid' }),
  ];

  const withFin = computeExecutiveBi({
    from: '2026-11-01',
    to: '2026-11-15',
    prevFrom: '2026-10-17',
    prevTo: '2026-10-31',
    todayKey: '2026-11-15',
    orders,
    prevOrders: [makeOrder({ total: 4000, placedAt: new Date('2026-10-20T10:00:00Z') })],
    expenses: [{ spentOn: new Date('2026-11-05'), category: 'RIDER', amountKes: 500, storeId: 's1' }],
    prevExpenses: [],
    adSpend: [{ day: new Date('2026-11-05'), source: 'Facebook', amountKes: 600 }],
    prevAdSpend: [],
    commissions: [{ orderId: 'ord-1', amount: 300, status: 'ACCRUED', accruedAt: new Date('2026-11-05T10:00:00Z'), resellerId: 'r1' }],
    prevCommissions: [],
    payroll: [{ periodMonth: new Date('2026-11-01'), grossTotal: 1000, employerCostTotal: 100 }],
    prevPayroll: [],
    refunds: [{ amount: 200, processedAt: new Date('2026-11-08T10:00:00Z') }],
    prevRefunds: [],
    withFinancials: true,
  });

  // Confirmed orders: 4300 + 4000 = 8300 total, 8000 goodsRevenue, COGS = 4400 -> GP = 3600
  // Opex = 500 + 600 + 300 + 1100 = 2500; refunds = 200 -> Net = 3600 - 2500 - 200 = 900
  assert.equal(withFin.kpis.revenue.value, 8300);
  assert.equal(withFin.kpis.grossProfit?.value, 3600);
  assert.equal(withFin.kpis.netContribution?.value, 900);
  assert.equal(withFin.kpis.totalOpex?.value, 2500);
  assert.equal(withFin.waterfall.at(-1)?.amount, 900);
  assert.equal(withFin.expenseBreakdown[0].category, 'RIDER');

  const noFin = computeExecutiveBi({
    from: '2026-11-01',
    to: '2026-11-15',
    prevFrom: '2026-10-17',
    prevTo: '2026-10-31',
    todayKey: '2026-11-15',
    orders,
    prevOrders: [],
    expenses: [{ spentOn: new Date('2026-11-05'), category: 'RIDER', amountKes: 500, storeId: 's1' }],
    prevExpenses: [],
    adSpend: [],
    prevAdSpend: [],
    commissions: [],
    prevCommissions: [],
    payroll: [],
    prevPayroll: [],
    refunds: [],
    prevRefunds: [],
    withFinancials: false,
  });

  assert.equal(noFin.kpis.grossProfit, null);
  assert.equal(noFin.kpis.netContribution, null);
  assert.equal(noFin.waterfall.length, 0);
  assert.equal(noFin.expenseBreakdown.length, 0);
});

test('anomaly detection flags cancellation spikes and unpaid order share', () => {
  const now = '2026-11-10';
  const orders = [
    makeOrder({ total: 5000 }),
    makeOrder({ status: 'PENDING', total: 3000, amountPaid: 0 }),
    makeOrder({ status: 'PENDING', total: 3000, amountPaid: 0 }),
    makeOrder({ status: 'PENDING', total: 3000, amountPaid: 0 }),
    makeOrder({ status: 'CANCELLED', total: 4000, closeReason: 'Out of stock' }),
    makeOrder({ status: 'CANCELLED', total: 4000, closeReason: 'Out of stock' }),
  ];

  const res = computeExecutiveBi({
    from: '2026-11-01',
    to: now,
    prevFrom: '2026-10-22',
    prevTo: '2026-10-31',
    todayKey: now,
    orders,
    prevOrders: [],
    expenses: [],
    prevExpenses: [],
    adSpend: [],
    prevAdSpend: [],
    commissions: [],
    prevCommissions: [],
    payroll: [],
    prevPayroll: [],
    refunds: [],
    prevRefunds: [],
    withFinancials: true,
  });

  const ids = res.anomalies.map((a) => a.id);
  assert.ok(ids.includes('cancellation-spike'));
  assert.ok(ids.includes('unpaid-share'));
  assert.ok(res.anomalies.find((a) => a.id === 'cancellation-spike')?.detail.includes('Out of stock'));
});

test('customer BI builds cohorts, RFM segments, time-to-second-order, and LTV:CAC', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const orders: BiOrderFact[] = [
    // Buyer A (phone 0712...): 3 orders across Oct, Nov, Dec -> Champion
    makeOrder({ customerPhone: '0712000111', customerName: 'Jane', total: 4000, placedAt: new Date('2026-10-05T10:00:00Z'), source: 'facebook', medium: 'cpc' }),
    makeOrder({ customerPhone: '+254712000111', customerName: 'Jane', total: 4500, placedAt: new Date('2026-11-10T10:00:00Z'), source: 'direct', medium: null }),
    makeOrder({ customerPhone: '254712000111', customerName: 'Jane', total: 5000, placedAt: new Date('2026-12-01T10:00:00Z'), source: 'direct', medium: null }),
    // Buyer B: 1 order 10 days ago -> Promising
    makeOrder({ customerPhone: '0722000222', customerName: 'Brian', total: 3500, placedAt: new Date('2026-11-30T10:00:00Z'), source: 'facebook', medium: 'cpc' }),
    // Buyer C: 2 orders long ago -> Hibernating
    makeOrder({ customerPhone: '0733000333', customerName: 'Grace', total: 3000, placedAt: new Date('2026-04-01T10:00:00Z'), source: 'google', medium: 'organic' }),
    makeOrder({ customerPhone: '0733000333', customerName: 'Grace', total: 3000, placedAt: new Date('2026-04-20T10:00:00Z'), source: 'google', medium: 'organic' }),
  ];

  const bi = computeCustomerBi(
    orders,
    [{ day: new Date('2026-11-01'), source: 'Facebook', amountKes: 2000 }],
    now,
  );

  assert.equal(bi.summary.trackedBuyers, 3);
  assert.equal(bi.summary.repeatBuyers, 2);
  assert.equal(bi.summary.medianDaysToSecondOrder, 36);

  const champ = bi.rfmSegments.find((s) => s.segment === 'Champions');
  const hib = bi.rfmSegments.find((s) => s.segment === 'Hibernating');
  assert.equal(champ?.customers, 1);
  assert.equal(hib?.customers, 1);

  const octCohort = bi.cohorts.find((c) => c.cohortMonth === '2026-10');
  assert.equal(octCohort?.cohortSize, 1);
  assert.equal(octCohort?.periods[1].retentionPct, 100);

  const fbAcq = bi.acquisition.find((a) => a.source === 'facebook / cpc');
  assert.equal(fbAcq?.buyers, 2);
  assert.equal(fbAcq?.blendedCac, 1000);
});

test('merchandising BI computes ABC tiers, broken-size phantom stock, aging, and basket affinity', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const orders = [
    makeOrder({
      total: 10000,
      lines: [
        {
          productId: 'p1', productName: 'Air Force 1', productSlug: 'af1', line: 'SHOP',
          categoryName: 'Sneakers', brand: 'Nike', variantId: 'v1', variantName: 'EUR 42',
          quantity: 2, lineTotal: 7000, discount: 0, unitCost: 2000,
        },
        {
          productId: 'p2', productName: 'Classic Watch', productSlug: 'watch-1', line: 'WATCH',
          categoryName: 'Watches', brand: 'Casio', variantId: 'v2', variantName: 'Black',
          quantity: 1, lineTotal: 3000, discount: 0, unitCost: 1500,
        },
      ],
    }),
  ];

  const products: BiProductSnapshot[] = [
    {
      id: 'p1', name: 'Air Force 1', slug: 'af1', line: 'SHOP', brand: 'Nike', categoryName: 'Sneakers',
      createdAt: new Date('2026-09-01'), lastSoldAt: new Date('2026-12-01'), views: 120, whatsappTaps: 15,
      variants: [
        { id: 'v1a', name: 'EUR 38', priceKes: 3500, costKes: 2000, sellable: 4, onHand: 4, onConsignment: 0 },
        { id: 'v1b', name: 'EUR 41', priceKes: 3500, costKes: 2000, sellable: 0, onHand: 0, onConsignment: 0 },
        { id: 'v1c', name: 'EUR 42', priceKes: 3500, costKes: 2000, sellable: 0, onHand: 0, onConsignment: 0 },
        { id: 'v1d', name: 'EUR 43', priceKes: 3500, costKes: 2000, sellable: 0, onHand: 0, onConsignment: 0 },
      ],
    },
    {
      id: 'p2', name: 'Classic Watch', slug: 'watch-1', line: 'WATCH', brand: 'Casio', categoryName: 'Watches',
      createdAt: new Date('2026-07-01'), lastSoldAt: new Date('2026-08-01'), views: 30, whatsappTaps: 2,
      variants: [
        { id: 'v2', name: 'Black', priceKes: 3000, costKes: 1500, sellable: 5, onHand: 5, onConsignment: 0 },
      ],
    },
  ];

  const res = computeMerchandisingBi(orders, products, 30, now, true);
  assert.equal(res.abcProducts[0].tier, 'A');
  assert.equal(res.brokenSizes.length, 1);
  assert.equal(res.brokenSizes[0].outVariants, 3);
  assert.equal(res.basketPairs.length, 1);
  assert.equal(res.basketPairs[0].orders, 1);
  assert.ok(res.summary.overallGmroi !== null && res.summary.overallGmroi > 0);
});

test('operations BI scores resellers and computes channel unit economics', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const orders = [
    makeOrder({ channel: 'WEBSITE', total: 5000, placedAt: new Date('2026-12-09T10:00:00Z'), firstPaymentAt: new Date('2026-12-09T10:15:00Z') }),
    makeOrder({ channel: 'WHATSAPP', status: 'PENDING', total: 4000, amountPaid: 0, placedAt: new Date('2026-12-01T10:00:00Z'), firstPaymentAt: null }),
  ];
  const consignments: BiConsignmentFact[] = [
    {
      id: 'cg1',
      resellerId: 'r1',
      resellerName: 'Kicks Hub',
      resellerPhone: '254711111111',
      status: 'SETTLED',
      totalValue: 10000,
      soldValue: 8000,
      amountPaid: 8000,
      issuedAt: new Date('2026-12-01T09:00:00Z'),
      dueDate: new Date('2026-12-04T09:00:00Z'),
      closedAt: new Date('2026-12-03T09:00:00Z'),
      unitsOut: 5,
      unitsSold: 4,
      unitsReturned: 1,
    },
  ];

  const ops = computeOperationsBi(orders, consignments, [], now, true, true);
  assert.equal(ops.channels[0].channel, 'WEBSITE');
  assert.equal(ops.resellers[0].sellThroughPct, 80);
  assert.equal(ops.resellers[0].avgSettleDays, 2);
  assert.equal(ops.unpaidAging.find((b) => b.bucket === '7–14 days')?.count, 1);
});

test('explorer slices metrics by dimension and forecast projects 30 days + reorder plan', () => {
  const today = '2026-12-10';
  const orders = [
    makeOrder({ channel: 'WHATSAPP', total: 4000, placedAt: new Date('2026-12-08T10:00:00Z') }),
    makeOrder({ channel: 'WEBSITE', total: 6000, placedAt: new Date('2026-12-09T10:00:00Z') }),
  ];

  const exp = computeExplorer(orders, [], 'revenue', 'channel', true);
  assert.equal(exp.rows[0].key, 'WEBSITE');
  assert.equal(exp.totalValue, 10000);

  const products: BiProductSnapshot[] = [
    {
      id: 'p1', name: 'Air Force 1', slug: 'af1', line: 'SHOP', brand: 'Nike', categoryName: 'Sneakers',
      createdAt: new Date('2026-09-01'), lastSoldAt: new Date('2026-12-09'), views: 50, whatsappTaps: 5,
      variants: [{ id: 'v1', name: 'EUR 42', priceKes: 4000, costKes: 2000, sellable: 1, onHand: 1, onConsignment: 0 }],
    },
  ];
  // 14 units over 56 days = 0.25/day -> 1 sellable = 4 days cover -> suggest reorder
  const trailing = Array.from({ length: 14 }, (_, i) =>
    makeOrder({ placedAt: new Date(`2026-11-${String(10 + i).padStart(2, '0')}T10:00:00Z`) }),
  );
  const fc = computeForecast(trailing, products, today, 56, 30);
  assert.equal(fc.forecast.length, 30);
  assert.ok(fc.projectedTotal > 0);
  assert.equal(fc.reorderPlan.length, 1);
  assert.equal(fc.reorderPlan[0].daysCover, 4);
});

test('payroll is charged only for the days of each month inside the window', () => {
  const nov = new Date('2026-11-01T00:00:00Z');
  const dec = new Date('2026-12-01T00:00:00Z');
  // 30-day window spanning two months: 16 Nov days + 14 Dec days, not two full months.
  assert.equal(Math.round(payrollOverlapFactor(nov, '2026-11-15', '2026-12-14') * 30), 16);
  assert.equal(Math.round(payrollOverlapFactor(dec, '2026-11-15', '2026-12-14') * 31), 14);
  assert.equal(payrollOverlapFactor(dec, '2026-12-01', '2026-12-31'), 1);
  assert.equal(payrollOverlapFactor(nov, '2026-12-01', '2026-12-31'), 0);
  assert.equal(payrollOverlapFactor(nov, '2026-01-01', '2026-12-31'), 1);
});

function execInputs(over: Partial<Parameters<typeof computeExecutiveBi>[0]> = {}): Parameters<typeof computeExecutiveBi>[0] {
  return {
    from: '2026-11-01', to: '2026-11-15', prevFrom: '2026-10-17', prevTo: '2026-10-31', todayKey: '2026-11-15',
    orders: [makeOrder({ total: 4000 })], prevOrders: [],
    expenses: [], prevExpenses: [], adSpend: [], prevAdSpend: [], commissions: [], prevCommissions: [],
    payroll: [], prevPayroll: [], refunds: [], prevRefunds: [], withFinancials: true,
    ...over,
  };
}

test('a refund on an order already marked REFUNDED or CANCELLED is not deducted again', () => {
  const at = new Date('2026-11-08T10:00:00Z');
  const res = computeExecutiveBi(execInputs({
    refunds: [
      { amount: 1000, processedAt: at, orderStatuses: ['REFUNDED'] }, // revenue already excluded
      { amount: 300, processedAt: at, orderStatuses: ['DELIVERED'] }, // partial refund on a kept sale
      { amount: 200, processedAt: at, orderStatuses: [] }, // not linked to any order
      { amount: 50, processedAt: at }, // older shape, no link info
    ],
  }));
  // GP = 4000 - 2200 = 1800; counted refunds = 300 + 200 + 50 = 550
  assert.equal(res.kpis.netContribution?.value, 1250);
  assert.equal(res.waterfall.find((w) => w.key === 'refunds')?.amount, -550);
});

test('payroll and WAGES expenses in the same period raise a double-count warning', () => {
  const both = computeExecutiveBi(execInputs({
    payroll: [{ periodMonth: new Date('2026-11-01'), grossTotal: 1000, employerCostTotal: 0 }],
    expenses: [{ spentOn: new Date('2026-11-05'), category: 'WAGES', amountKes: 700, storeId: 's1' }],
  }));
  assert.ok(both.anomalies.some((a) => a.id === 'wages-and-payroll'));

  const payrollOnly = computeExecutiveBi(execInputs({
    payroll: [{ periodMonth: new Date('2026-11-01'), grossTotal: 1000, employerCostTotal: 0 }],
    expenses: [{ spentOn: new Date('2026-11-05'), category: 'RIDER', amountKes: 700, storeId: 's1' }],
  }));
  assert.ok(!payrollOnly.anomalies.some((a) => a.id === 'wages-and-payroll'));
});

test('stock with no cost price is left out of inventory cost and GMROI, never guessed', () => {
  const product = (id: string, costKes: number | null): BiProductSnapshot => ({
    id, name: id, slug: id, line: 'SHOP', brand: 'Nike', categoryName: 'Sneakers',
    createdAt: new Date('2026-10-01'), lastSoldAt: null, views: 0, whatsappTaps: 0,
    variants: [{ id: `${id}-v`, name: 'EUR 42', priceKes: 4000, costKes, sellable: 10, onHand: 10, onConsignment: 0 }],
  });
  const orders = [makeOrder()]; // p1: 4000 revenue, cost 2200
  const res = computeMerchandisingBi(orders, [product('p1', 2000), product('p2', null)], 30, new Date('2026-11-15'), true);

  assert.equal(res.summary.totalInventoryCost, 20000); // p1 only: 10 x 2000
  assert.equal(res.summary.uncostedInventoryUnits, 10);
  assert.equal(res.summary.uncostedInventoryRetail, 40000);
  // Overall GMROI over fully-costed products: (1800 / 30 * 365) / 20000
  assert.equal(res.summary.overallGmroi, Math.round(((1800 / 30) * 365 / 20000) * 100) / 100);
  // Aging cost value matches the same rule
  assert.equal(res.agingBuckets.reduce((s, b) => s + (b.costValue ?? 0), 0), 20000);
});

test('customer figures count buyers inside the chosen period, new vs returning', () => {
  const o = (phone: string, day: string) =>
    makeOrder({ customerPhone: phone, placedAt: new Date(`${day}T10:00:00Z`) });
  const orders = [
    o('0711000001', '2026-09-10'), // returning: first order before the period
    o('0711000001', '2026-11-05'),
    o('0711000002', '2026-11-06'), // new in period
    o('0711000003', '2026-09-20'), // not in period
  ];
  const res = computeCustomerBi(orders, [], new Date('2026-11-15T20:00:00Z'), { from: '2026-11-01', to: '2026-11-15' });
  assert.equal(res.summary.trackedBuyers, 3);
  assert.equal(res.summary.periodBuyers, 2);
  assert.equal(res.summary.periodNewBuyers, 1);
  assert.equal(res.summary.periodReturningBuyers, 1);
});
