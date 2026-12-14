/**
 * Pure Business Intelligence arithmetic for Drip Emporium.
 *
 * Kept separate from Prisma so every calculation — net contribution waterfall,
 * RFM segmentation, monthly cohort retention, ABC/GMROI, broken-size detection,
 * basket affinity, channel unit economics, reseller scoring, and forecasting —
 * can be unit-tested deterministically without a database.
 */
import { CONFIRMED_STATUSES, pctChange } from '../daily-report/daily-report.metrics';
import { EAT_OFFSET_MINUTES, localDateKey, shiftDateKey } from '../daily-report/daily-report.window';
import { autoGrouping, bucketKey, buckets, daysInRange, Grouping } from '../sales-report/sales-report.metrics';
import { buyerKey, phoneKey } from '../insights/buyers.service';

export const CLOSED_STATUSES = ['CANCELLED', 'REFUNDED'];
const DAY_MS = 86_400_000;
const round2 = (n: number) => Math.round(n * 100) / 100;
const round1 = (n: number) => Math.round(n * 10) / 10;
const safeDiv = (num: number, den: number): number | null => (den > 0 ? round2(num / den) : null);

export type BiLineFact = {
  productId: string;
  productName: string;
  productSlug: string;
  line: string;
  categoryName: string;
  brand: string;
  variantId: string;
  variantName: string;
  quantity: number;
  lineTotal: number;
  discount: number;
  unitCost: number | null;
};

export type BiOrderFact = {
  id: string;
  orderNumber: string;
  status: string;
  channel: string;
  priceTier: string;
  storeId: string;
  storeName: string;
  createdBy: string;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
  sessionId: string | null;
  source: string | null;
  medium: string | null;
  subtotal: number;
  discount: number;
  voucherDiscount: number;
  shipping: number;
  tax: number;
  total: number;
  amountPaid: number;
  closeReason: string | null;
  placedAt: Date;
  firstPaymentAt: Date | null;
  paymentMethods: string[];
  lines: BiLineFact[];
};

export type BiExpenseFact = {
  spentOn: Date;
  category: string;
  amountKes: number;
  storeId: string | null;
};

export type BiAdSpendFact = {
  day: Date;
  source: string;
  amountKes: number;
};

export type BiPayrollFact = {
  periodMonth: Date;
  grossTotal: number;
  employerCostTotal: number;
};

export type BiCommissionFact = {
  orderId: string;
  amount: number;
  status: string;
  accruedAt: Date;
  resellerId: string;
};

export type BiRefundFact = {
  amount: number;
  processedAt: Date;
  /** Status of each shop order the refund is linked to (via receipt -> invoice). Empty when not linked to an order. */
  orderStatuses?: string[];
  storeIds?: string[];
};

/**
 * A processed refund is taken off profit unless every order it belongs to is already REFUNDED or
 * CANCELLED: those orders' revenue is already left out of sales, so deducting the refund too would
 * count the same money twice.
 */
export const refundAlreadyExcluded = (r: BiRefundFact) =>
  (r.orderStatuses?.length ?? 0) > 0 && r.orderStatuses!.every((s) => CLOSED_STATUSES.includes(s));

/** Cost of one unit of stock, or null when the variant has no cost price. Missing costs are never guessed. */
export const stockUnitCost = (v: { costKes: number | null }) => v.costKes;

export const isConfirmed = (o: { status: string }) => CONFIRMED_STATUSES.includes(o.status);

/** Share of a payroll month (0..1) whose days fall inside the inclusive day window [from, to]. */
export function payrollOverlapFactor(periodMonth: Date, from: string, to: string): number {
  const y = periodMonth.getUTCFullYear();
  const m = periodMonth.getUTCMonth();
  const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const monthFirst = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  const monthLast = new Date(Date.UTC(y, m, daysInMonth)).toISOString().slice(0, 10);
  const start = from > monthFirst ? from : monthFirst;
  const end = to < monthLast ? to : monthLast;
  if (end < start) return 0;
  return Math.min(1, daysInRange(start, end) / daysInMonth);
}

// ---------------------------------------------------------------------------
// 1. Executive Command & Net Profit Waterfall
// ---------------------------------------------------------------------------

export type ExecutiveInputs = {
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
  todayKey: string;
  orders: BiOrderFact[];
  prevOrders: BiOrderFact[];
  expenses: BiExpenseFact[];
  prevExpenses: BiExpenseFact[];
  adSpend: BiAdSpendFact[];
  prevAdSpend: BiAdSpendFact[];
  commissions: BiCommissionFact[];
  prevCommissions: BiCommissionFact[];
  payroll: BiPayrollFact[];
  prevPayroll: BiPayrollFact[];
  refunds: BiRefundFact[];
  prevRefunds: BiRefundFact[];
  withFinancials: boolean;
};

function summariseWindow(
  orders: BiOrderFact[],
  expenses: BiExpenseFact[],
  adSpend: BiAdSpendFact[],
  commissions: BiCommissionFact[],
  payroll: BiPayrollFact[],
  refunds: BiRefundFact[],
) {
  const sales = orders.filter(isConfirmed);
  const unpaid = orders.filter((o) => o.status === 'PENDING');
  const closed = orders.filter((o) => CLOSED_STATUSES.includes(o.status));

  const revenue = round2(sales.reduce((s, o) => s + o.total, 0));
  const shipping = round2(sales.reduce((s, o) => s + o.shipping, 0));
  const tax = round2(sales.reduce((s, o) => s + o.tax, 0));
  const goodsRevenue = round2(revenue - shipping - tax);

  let discounts = 0;
  let voucherDiscounts = 0;
  let cogs = 0;
  let costedUnits = 0;
  let totalUnits = 0;

  for (const o of sales) {
    voucherDiscounts += o.voucherDiscount;
    discounts += o.discount + o.lines.reduce((s, l) => s + l.discount, 0);
    for (const l of o.lines) {
      totalUnits += l.quantity;
      if (l.unitCost !== null) {
        cogs += l.unitCost * l.quantity;
        costedUnits += l.quantity;
      }
    }
  }

  discounts = round2(discounts);
  voucherDiscounts = round2(voucherDiscounts);
  cogs = round2(cogs);

  const grossProfit = round2(goodsRevenue - cogs);
  const grossMarginPct = goodsRevenue > 0 ? round2((grossProfit / goodsRevenue) * 100) : null;

  const activeCommissions = commissions.filter((c) => c.status !== 'CANCELLED');
  const commissionCost = round2(activeCommissions.reduce((s, c) => s + c.amount, 0));
  const adCost = round2(adSpend.reduce((s, a) => s + a.amountKes, 0));
  const operatingExpenses = round2(expenses.reduce((s, e) => s + e.amountKes, 0));
  const payrollCost = round2(payroll.reduce((s, p) => s + p.grossTotal + p.employerCostTotal, 0));
  const countedRefunds = refunds.filter((r) => !refundAlreadyExcluded(r));
  const refundTotal = round2(countedRefunds.reduce((s, r) => s + r.amount, 0));
  const refundsOnClosedOrders = round2(refunds.filter(refundAlreadyExcluded).reduce((s, r) => s + r.amount, 0));
  const wagesExpenses = round2(expenses.filter((e) => e.category === 'WAGES').reduce((s, e) => s + e.amountKes, 0));

  const totalOpex = round2(commissionCost + adCost + operatingExpenses + payrollCost);
  const netContribution = round2(grossProfit - totalOpex - refundTotal);
  const netMarginPct = goodsRevenue > 0 ? round2((netContribution / goodsRevenue) * 100) : null;

  const collectedOnSales = round2(sales.reduce((s, o) => s + Math.min(o.amountPaid, o.total), 0));
  const outstandingOnSales = round2(sales.reduce((s, o) => s + Math.max(0, o.total - o.amountPaid), 0));

  const byExpenseCategory = new Map<string, number>();
  for (const e of expenses) {
    byExpenseCategory.set(e.category, round2((byExpenseCategory.get(e.category) ?? 0) + e.amountKes));
  }

  return {
    ordersCount: orders.length,
    salesCount: sales.length,
    unitsSold: totalUnits,
    costedUnits,
    costCoveragePct: totalUnits > 0 ? round1((costedUnits / totalUnits) * 100) : 100,
    revenue,
    goodsRevenue,
    shipping,
    tax,
    discounts,
    voucherDiscounts,
    grossListValue: round2(goodsRevenue + discounts),
    aov: sales.length > 0 ? round2(revenue / sales.length) : 0,
    unpaidCount: unpaid.length,
    unpaidValue: round2(unpaid.reduce((s, o) => s + o.total, 0)),
    closedCount: closed.length,
    closedValue: round2(closed.reduce((s, o) => s + o.total, 0)),
    cancellationRate: orders.length > 0 ? round2((closed.length / orders.length) * 100) : null,
    collectedOnSales,
    outstandingOnSales,
    cogs,
    grossProfit,
    grossMarginPct,
    commissionCost,
    adCost,
    operatingExpenses,
    payrollCost,
    refundTotal,
    refundsOnClosedOrders,
    wagesExpenses,
    totalOpex,
    netContribution,
    netMarginPct,
    expenseBreakdown: [...byExpenseCategory.entries()]
      .map(([category, amount]) => ({ category, amount }))
      .sort((a, b) => b.amount - a.amount),
  };
}

export type BiAnomaly = {
  id: string;
  severity: 'warn' | 'bad' | 'info';
  title: string;
  detail: string;
  metric?: string;
};

export function detectAnomalies(
  cur: ReturnType<typeof summariseWindow>,
  prev: ReturnType<typeof summariseWindow>,
  orders: BiOrderFact[],
  withFinancials: boolean,
): BiAnomaly[] {
  const alerts: BiAnomaly[] = [];

  if (cur.ordersCount >= 5 && cur.cancellationRate !== null) {
    const prevRate = prev.cancellationRate ?? 0;
    if (cur.cancellationRate >= 15 || (prev.ordersCount >= 5 && cur.cancellationRate - prevRate >= 5)) {
      const reasons = new Map<string, number>();
      for (const o of orders) {
        if (!CLOSED_STATUSES.includes(o.status)) continue;
        const r = (o.closeReason ?? '').trim() || 'No reason recorded';
        reasons.set(r, (reasons.get(r) ?? 0) + 1);
      }
      const topReason = [...reasons.entries()].sort((a, b) => b[1] - a[1])[0];
      alerts.push({
        id: 'cancellation-spike',
        severity: cur.cancellationRate >= 25 ? 'bad' : 'warn',
        title: `Cancellation & refund rate at ${cur.cancellationRate}%`,
        detail: `${cur.closedCount} of ${cur.ordersCount} orders closed${prev.ordersCount >= 5 ? ` (was ${prevRate}% in prior period)` : ''}${topReason ? `. Top reason: "${topReason[0]}" (${topReason[1]}).` : '.'}`,
        metric: `${cur.closedCount} orders`,
      });
    }
  }

  if (withFinancials && cur.grossMarginPct !== null && prev.grossMarginPct !== null && cur.salesCount >= 5 && prev.salesCount >= 5) {
    const drop = round1(prev.grossMarginPct - cur.grossMarginPct);
    if (drop >= 4) {
      alerts.push({
        id: 'margin-compression',
        severity: drop >= 8 ? 'bad' : 'warn',
        title: `Gross margin compressed by ${drop} pp`,
        detail: `Gross margin is ${cur.grossMarginPct}% vs ${prev.grossMarginPct}% in the prior period. Check discount levels (${cur.discounts.toLocaleString('en-KE')} KES) and product mix.`,
        metric: `${cur.grossMarginPct}%`,
      });
    }
  }

  if (withFinancials && cur.costCoveragePct < 85 && cur.unitsSold > 0) {
    alerts.push({
      id: 'incomplete-cost',
      severity: 'info',
      title: `${round1(100 - cur.costCoveragePct)}% of sold units lack cost price`,
      detail: `${cur.unitsSold - cur.costedUnits} of ${cur.unitsSold} units have no costKes on the variant, so profit reads higher than true cost.`,
      metric: `${cur.costCoveragePct}% costed`,
    });
  }

  if (withFinancials && cur.payrollCost > 0 && cur.wagesExpenses > 0) {
    alerts.push({
      id: 'wages-and-payroll',
      severity: 'info',
      title: 'Payroll and shop wages are both in this period',
      detail: `Payroll runs add KES ${Math.round(cur.payrollCost).toLocaleString('en-KE')} and WAGES expenses add KES ${Math.round(cur.wagesExpenses).toLocaleString('en-KE')}. Both are counted. If any shop attendant is paid through payroll and also keyed in as a WAGES expense, their pay is counted twice: remove one of the two entries.`,
      metric: `KES ${Math.round(cur.wagesExpenses).toLocaleString('en-KE')} wages`,
    });
  }

  if (cur.unpaidCount >= 3 && cur.revenue > 0 && cur.unpaidValue / cur.revenue >= 0.2) {
    alerts.push({
      id: 'unpaid-share',
      severity: 'warn',
      title: `KES ${Math.round(cur.unpaidValue).toLocaleString('en-KE')} sitting in unpaid orders`,
      detail: `${cur.unpaidCount} pending orders equal ${Math.round((cur.unpaidValue / cur.revenue) * 100)}% of confirmed revenue. Follow up before stock stays locked.`,
      metric: `${cur.unpaidCount} pending`,
    });
  }

  if (withFinancials && cur.revenue > 0 && cur.adCost > 0) {
    const roas = cur.revenue / cur.adCost;
    if (roas < 2.5) {
      alerts.push({
        id: 'low-blended-roas',
        severity: roas < 1.5 ? 'bad' : 'warn',
        title: `Blended ROAS is ${roas.toFixed(2)}x`,
        detail: `Total ad spend of KES ${Math.round(cur.adCost).toLocaleString('en-KE')} against KES ${Math.round(cur.revenue).toLocaleString('en-KE')} total revenue.`,
        metric: `${roas.toFixed(2)}x ROAS`,
      });
    }
  }

  return alerts;
}

export function computeExecutiveBi(input: ExecutiveInputs) {
  const cur = summariseWindow(
    input.orders,
    input.expenses,
    input.adSpend,
    input.commissions,
    input.payroll,
    input.refunds,
  );
  const prev = summariseWindow(
    input.prevOrders,
    input.prevExpenses,
    input.prevAdSpend,
    input.prevCommissions,
    input.prevPayroll,
    input.prevRefunds,
  );

  const grouping: Grouping = autoGrouping(input.from, input.to);
  const bucketRows = buckets(input.from, input.to, grouping).map((b) => ({
    ...b,
    revenue: 0,
    goodsRevenue: 0,
    cogs: 0,
    grossProfit: 0,
    expenses: 0,
    adSpend: 0,
    netContribution: 0,
    orders: 0,
    movingAvgRevenue: null as number | null,
  }));
  const byBucket = new Map(bucketRows.map((b) => [b.key, b]));

  for (const o of input.orders) {
    if (!isConfirmed(o)) continue;
    const row = byBucket.get(bucketKey(o.placedAt, grouping));
    if (!row) continue;
    row.orders += 1;
    row.revenue = round2(row.revenue + o.total);
    row.goodsRevenue = round2(row.goodsRevenue + (o.total - o.shipping - o.tax));
    const orderCogs = o.lines.reduce((s, l) => s + (l.unitCost ?? 0) * l.quantity, 0);
    row.cogs = round2(row.cogs + orderCogs);
  }

  if (input.withFinancials) {
    for (const e of input.expenses) {
      const key = bucketKey(new Date(`${e.spentOn.toISOString().slice(0, 10)}T12:00:00Z`), grouping);
      const row = byBucket.get(key);
      if (row) row.expenses = round2(row.expenses + e.amountKes);
    }
    for (const a of input.adSpend) {
      const key = bucketKey(new Date(`${a.day.toISOString().slice(0, 10)}T12:00:00Z`), grouping);
      const row = byBucket.get(key);
      if (row) row.adSpend = round2(row.adSpend + a.amountKes);
    }
  }

  for (let i = 0; i < bucketRows.length; i++) {
    const row = bucketRows[i];
    row.grossProfit = round2(row.goodsRevenue - row.cogs);
    row.netContribution = round2(row.grossProfit - row.expenses - row.adSpend);
    const windowSize = grouping === 'day' ? 7 : 3;
    const slice = bucketRows.slice(Math.max(0, i - windowSize + 1), i + 1);
    row.movingAvgRevenue = round2(slice.reduce((s, x) => s + x.revenue, 0) / slice.length);
  }

  const totalDays = daysInRange(input.from, input.to);
  const elapsedDays = input.to >= input.todayKey && input.from <= input.todayKey
    ? daysInRange(input.from, input.todayKey)
    : totalDays;
  const dailyRunRate = elapsedDays > 0 ? round2(cur.revenue / elapsedDays) : 0;
  const projectedPeriodRevenue = round2(dailyRunRate * totalDays);

  const waterfall = input.withFinancials
    ? [
        { key: 'grossList', label: 'Gross list value', amount: cur.grossListValue, kind: 'total' as const },
        { key: 'discounts', label: 'Discounts & vouchers', amount: -cur.discounts, kind: 'deduction' as const },
        { key: 'goodsRevenue', label: 'Net goods revenue', amount: cur.goodsRevenue, kind: 'subtotal' as const },
        { key: 'cogs', label: 'Cost of goods (COGS)', amount: -cur.cogs, kind: 'deduction' as const },
        { key: 'grossProfit', label: 'Gross profit', amount: cur.grossProfit, kind: 'subtotal' as const },
        { key: 'commissions', label: 'Reseller commissions', amount: -cur.commissionCost, kind: 'deduction' as const },
        { key: 'adSpend', label: 'Ad spend', amount: -cur.adCost, kind: 'deduction' as const },
        { key: 'opex', label: 'Operating expenses', amount: -cur.operatingExpenses, kind: 'deduction' as const },
        { key: 'payroll', label: 'Payroll', amount: -cur.payrollCost, kind: 'deduction' as const },
        { key: 'refunds', label: 'Processed refunds', amount: -cur.refundTotal, kind: 'deduction' as const },
        { key: 'netContribution', label: 'Net contribution', amount: cur.netContribution, kind: 'total' as const },
      ]
    : [];

  const anomalies = detectAnomalies(cur, prev, input.orders, input.withFinancials);

  return {
    period: { from: input.from, to: input.to, prevFrom: input.prevFrom, prevTo: input.prevTo, grouping, totalDays, elapsedDays },
    withFinancials: input.withFinancials,
    kpis: {
      revenue: { value: cur.revenue, prev: prev.revenue, changePct: pctChange(cur.revenue, prev.revenue) },
      salesCount: { value: cur.salesCount, prev: prev.salesCount, changePct: pctChange(cur.salesCount, prev.salesCount) },
      aov: { value: cur.aov, prev: prev.aov, changePct: pctChange(cur.aov, prev.aov) },
      unitsSold: { value: cur.unitsSold, prev: prev.unitsSold, changePct: pctChange(cur.unitsSold, prev.unitsSold) },
      collectedOnSales: { value: cur.collectedOnSales, prev: prev.collectedOnSales, changePct: pctChange(cur.collectedOnSales, prev.collectedOnSales) },
      outstandingOnSales: { value: cur.outstandingOnSales, prev: prev.outstandingOnSales, changePct: pctChange(cur.outstandingOnSales, prev.outstandingOnSales) },
      cancellationRate: { value: cur.cancellationRate, prev: prev.cancellationRate },
      grossProfit: input.withFinancials ? { value: cur.grossProfit, prev: prev.grossProfit, changePct: pctChange(cur.grossProfit, prev.grossProfit), marginPct: cur.grossMarginPct } : null,
      netContribution: input.withFinancials ? { value: cur.netContribution, prev: prev.netContribution, changePct: pctChange(cur.netContribution, prev.netContribution), marginPct: cur.netMarginPct } : null,
      totalOpex: input.withFinancials ? { value: cur.totalOpex, prev: prev.totalOpex, changePct: pctChange(cur.totalOpex, prev.totalOpex) } : null,
      blendedRoas: input.withFinancials && cur.adCost > 0 ? round2(cur.revenue / cur.adCost) : null,
      costCoveragePct: input.withFinancials ? cur.costCoveragePct : null,
    },
    pacing: {
      dailyRunRate,
      projectedPeriodRevenue,
      elapsedDays,
      totalDays,
    },
    waterfall,
    expenseBreakdown: input.withFinancials ? cur.expenseBreakdown : [],
    trend: bucketRows.map((b) => ({
      key: b.key,
      label: b.label,
      revenue: b.revenue,
      movingAvgRevenue: b.movingAvgRevenue,
      orders: b.orders,
      grossProfit: input.withFinancials ? b.grossProfit : null,
      netContribution: input.withFinancials ? b.netContribution : null,
    })),
    anomalies,
  };
}

// ---------------------------------------------------------------------------
// 2. Customer, Cohort & LTV Intelligence
// ---------------------------------------------------------------------------

export type RfmSegmentName =
  | 'Champions'
  | 'Loyal'
  | 'Promising'
  | 'At Risk'
  | 'Hibernating'
  | 'One-Time';

function classifyRfm(recencyDays: number, frequency: number, monetary: number, medianSpend: number): RfmSegmentName {
  const highValue = monetary >= Math.max(medianSpend, 6000);
  if (frequency >= 3 && recencyDays <= 45) return 'Champions';
  if (frequency >= 2 && recencyDays <= 60) return 'Loyal';
  if (frequency === 1 && recencyDays <= 30) return 'Promising';
  if (frequency >= 2 && recencyDays <= 120) return 'At Risk';
  if (frequency >= 2 && recencyDays > 120) return 'Hibernating';
  return highValue && recencyDays <= 60 ? 'Promising' : 'One-Time';
}

/** The fields of an order the customer figures read; no lines or payments. */
export type BiCustomerOrderFact = Pick<
  BiOrderFact,
  'id' | 'channel' | 'customerId' | 'customerName' | 'customerPhone' | 'customerEmail' | 'source' | 'medium' | 'total' | 'placedAt'
>;

export function computeCustomerBi(
  allRetailConfirmedOrders: BiCustomerOrderFact[],
  adSpendAllTime: BiAdSpendFact[],
  now: Date,
  period?: { from: string; to: string },
) {
  const sorted = [...allRetailConfirmedOrders].sort((a, b) => a.placedAt.getTime() - b.placedAt.getTime());

  type BuyerAcc = {
    key: string;
    name: string;
    phone: string | null;
    email: string | null;
    firstAt: Date;
    lastAt: Date;
    secondAt: Date | null;
    orders: number;
    spend: number;
    firstSource: string;
    channels: Set<string>;
    orderMonths: Set<string>;
  };

  const buyers = new Map<string, BuyerAcc>();
  const monthKey = (d: Date) => localDateKey(d).slice(0, 7);

  for (const o of sorted) {
    const key = buyerKey({
      id: o.id,
      customerId: o.customerId,
      phone: o.customerPhone,
      email: o.customerEmail,
    });
    if (key.startsWith('o:')) continue; // Anonymous walk-ins cannot be tracked across cohorts.
    const existing = buyers.get(key);
    const m = monthKey(o.placedAt);
    const phone = phoneKey(o.customerPhone);
    const source = o.source ? `${o.source}${o.medium ? ` / ${o.medium}` : ''}` : o.channel;
    if (!existing) {
      buyers.set(key, {
        key,
        name: (o.customerName ?? '').trim() || 'Unnamed buyer',
        phone,
        email: o.customerEmail,
        firstAt: o.placedAt,
        lastAt: o.placedAt,
        secondAt: null,
        orders: 1,
        spend: o.total,
        firstSource: source,
        channels: new Set([o.channel]),
        orderMonths: new Set([m]),
      });
    } else {
      if (existing.orders === 1) existing.secondAt = o.placedAt;
      existing.orders += 1;
      existing.spend = round2(existing.spend + o.total);
      existing.lastAt = o.placedAt;
      if ((o.customerName ?? '').trim()) existing.name = (o.customerName ?? '').trim();
      if (phone) existing.phone = phone;
      existing.channels.add(o.channel);
      existing.orderMonths.add(m);
    }
  }

  const buyerList = [...buyers.values()];
  const spends = buyerList.map((b) => b.spend).sort((a, b) => a - b);
  const medianSpend = spends.length ? spends[Math.floor(spends.length / 2)] : 0;

  // RFM Segments
  const segmentMap = new Map<RfmSegmentName, {
    segment: RfmSegmentName;
    customers: number;
    revenue: number;
    orders: number;
    avgRecencyDays: number;
    sumRecency: number;
    members: Array<{ key: string; name: string; phone: string | null; orders: number; spend: number; recencyDays: number; lastOrder: string }>;
  }>();

  const segmentOrder: RfmSegmentName[] = ['Champions', 'Loyal', 'Promising', 'At Risk', 'Hibernating', 'One-Time'];
  for (const seg of segmentOrder) {
    segmentMap.set(seg, { segment: seg, customers: 0, revenue: 0, orders: 0, avgRecencyDays: 0, sumRecency: 0, members: [] });
  }

  const totalRevenue = buyerList.reduce((s, b) => s + b.spend, 0);

  for (const b of buyerList) {
    const recencyDays = Math.max(0, Math.floor((now.getTime() - b.lastAt.getTime()) / DAY_MS));
    const seg = classifyRfm(recencyDays, b.orders, b.spend, medianSpend);
    const bucket = segmentMap.get(seg)!;
    bucket.customers += 1;
    bucket.revenue = round2(bucket.revenue + b.spend);
    bucket.orders += b.orders;
    bucket.sumRecency += recencyDays;
    bucket.members.push({
      key: b.key,
      name: b.name,
      phone: b.phone,
      orders: b.orders,
      spend: b.spend,
      recencyDays,
      lastOrder: localDateKey(b.lastAt),
    });
  }

  const rfmSegments = segmentOrder.map((seg) => {
    const b = segmentMap.get(seg)!;
    return {
      segment: seg,
      customers: b.customers,
      customerSharePct: buyerList.length ? round1((b.customers / buyerList.length) * 100) : 0,
      revenue: b.revenue,
      revenueSharePct: totalRevenue > 0 ? round1((b.revenue / totalRevenue) * 100) : 0,
      avgLtv: b.customers ? round2(b.revenue / b.customers) : 0,
      avgOrders: b.customers ? round2(b.orders / b.customers) : 0,
      avgRecencyDays: b.customers ? Math.round(b.sumRecency / b.customers) : 0,
      topMembers: b.members.sort((a, z) => z.spend - a.spend).slice(0, 15),
    };
  });

  // Monthly Cohort Retention (last 8 cohorts, up to M+5)
  const monthDiff = (startYm: string, endYm: string) => {
    const [y1, m1] = startYm.split('-').map(Number);
    const [y2, m2] = endYm.split('-').map(Number);
    return (y2 - y1) * 12 + (m2 - m1);
  };
  const currentYm = monthKey(now);
  const cohortMap = new Map<string, BuyerAcc[]>();
  for (const b of buyerList) {
    const ym = monthKey(b.firstAt);
    const arr = cohortMap.get(ym) ?? [];
    arr.push(b);
    cohortMap.set(ym, arr);
  }
  const recentCohorts = [...cohortMap.keys()].sort().slice(-8);
  const cohorts = recentCohorts.map((ym) => {
    const members = cohortMap.get(ym)!;
    const maxOffset = Math.min(5, Math.max(0, monthDiff(ym, currentYm)));
    const periods: Array<{ monthOffset: number; activeBuyers: number; retentionPct: number }> = [];
    for (let k = 0; k <= maxOffset; k++) {
      const targetDate = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + k, 1));
      const targetYm = targetDate.toISOString().slice(0, 7);
      const active = members.filter((b) => b.orderMonths.has(targetYm)).length;
      periods.push({
        monthOffset: k,
        activeBuyers: active,
        retentionPct: members.length ? round1((active / members.length) * 100) : 0,
      });
    }
    const avgLtv = members.length ? round2(members.reduce((s, b) => s + b.spend, 0) / members.length) : 0;
    return { cohortMonth: ym, cohortSize: members.length, avgLtv, periods };
  });

  // Time-to-second-order distribution
  const repeatDays: number[] = [];
  const t2oBuckets = [
    { label: '0–7 days', min: 0, max: 7, count: 0 },
    { label: '8–14 days', min: 8, max: 14, count: 0 },
    { label: '15–30 days', min: 15, max: 30, count: 0 },
    { label: '31–60 days', min: 31, max: 60, count: 0 },
    { label: '61–90 days', min: 61, max: 90, count: 0 },
    { label: '90+ days', min: 91, max: Infinity, count: 0 },
  ];
  for (const b of buyerList) {
    if (!b.secondAt) continue;
    const days = Math.max(0, Math.floor((b.secondAt.getTime() - b.firstAt.getTime()) / DAY_MS));
    repeatDays.push(days);
    const bucket = t2oBuckets.find((t) => days >= t.min && days <= t.max);
    if (bucket) bucket.count += 1;
  }
  repeatDays.sort((a, b) => a - b);
  const medianDaysToSecondOrder = repeatDays.length ? repeatDays[Math.floor(repeatDays.length / 2)] : null;

  // Acquisition Source LTV vs Ad Spend
  const spendBySource = new Map<string, number>();
  for (const a of adSpendAllTime) {
    const key = a.source.trim().toLowerCase();
    spendBySource.set(key, round2((spendBySource.get(key) ?? 0) + a.amountKes));
  }
  const acqMap = new Map<string, { source: string; buyers: number; repeatBuyers: number; totalLtv: number }>();
  for (const b of buyerList) {
    const cur = acqMap.get(b.firstSource) ?? { source: b.firstSource, buyers: 0, repeatBuyers: 0, totalLtv: 0 };
    cur.buyers += 1;
    if (b.orders > 1) cur.repeatBuyers += 1;
    cur.totalLtv = round2(cur.totalLtv + b.spend);
    acqMap.set(b.firstSource, cur);
  }
  const acquisition = [...acqMap.values()]
    .map((row) => {
      const normalized = row.source.split('/')[0].trim().toLowerCase();
      const matchedSpend = spendBySource.get(normalized) ?? 0;
      const avgLtv = row.buyers ? round2(row.totalLtv / row.buyers) : 0;
      const cac = matchedSpend > 0 && row.buyers > 0 ? round2(matchedSpend / row.buyers) : null;
      return {
        source: row.source,
        buyers: row.buyers,
        repeatRatePct: row.buyers ? round1((row.repeatBuyers / row.buyers) * 100) : 0,
        totalLtv: row.totalLtv,
        avgLtv,
        adSpend: matchedSpend,
        blendedCac: cac,
        ltvToCac: cac && cac > 0 ? round2(avgLtv / cac) : null,
      };
    })
    .sort((a, b) => b.totalLtv - a.totalLtv);

  const repeatBuyers = buyerList.filter((b) => b.orders > 1).length;

  // Buyers who ordered inside the chosen period, and how many of them were buying for the first time.
  const inPeriod = (d: Date) => !period || (localDateKey(d) >= period.from && localDateKey(d) <= period.to);
  const periodBuyerKeys = new Set<string>();
  for (const o of sorted) {
    if (!inPeriod(o.placedAt)) continue;
    const key = buyerKey({ id: o.id, customerId: o.customerId, phone: o.customerPhone, email: o.customerEmail });
    if (!key.startsWith('o:')) periodBuyerKeys.add(key);
  }
  const periodNewBuyers = [...periodBuyerKeys].filter((k) => inPeriod(buyers.get(k)!.firstAt)).length;

  return {
    summary: {
      trackedBuyers: buyerList.length,
      repeatBuyers,
      overallRepeatRatePct: buyerList.length ? round1((repeatBuyers / buyerList.length) * 100) : 0,
      avgLtv: buyerList.length ? round2(totalRevenue / buyerList.length) : 0,
      medianSpend: round2(medianSpend),
      medianDaysToSecondOrder,
      periodBuyers: periodBuyerKeys.size,
      periodNewBuyers,
      periodReturningBuyers: periodBuyerKeys.size - periodNewBuyers,
    },
    rfmSegments,
    cohorts,
    timeToSecondOrder: t2oBuckets.map(({ label, count }) => ({
      label,
      count,
      sharePct: repeatDays.length ? round1((count / repeatDays.length) * 100) : 0,
    })),
    acquisition,
  };
}

// ---------------------------------------------------------------------------
// 3. Merchandising, Size-Curve & Inventory Capital BI
// ---------------------------------------------------------------------------

export type BiProductSnapshot = {
  id: string;
  name: string;
  slug: string;
  line: string;
  brand: string;
  categoryName: string;
  createdAt: Date;
  lastSoldAt: Date | null;
  variants: Array<{
    id: string;
    name: string;
    priceKes: number;
    costKes: number | null;
    sellable: number;
    onHand: number;
    onConsignment: number;
  }>;
  views: number;
  whatsappTaps: number;
};

export function computeMerchandisingBi(
  confirmedOrders: BiOrderFact[],
  products: BiProductSnapshot[],
  windowDays: number,
  now: Date,
  withFinancials: boolean,
) {
  const safeDays = Math.max(1, windowDays);

  // Sales by product in period
  const prodPerf = new Map<string, {
    productId: string;
    name: string;
    slug: string;
    line: string;
    categoryName: string;
    brand: string;
    units: number;
    revenue: number;
    cogs: number;
    costedUnits: number;
  }>();

  const catPerf = new Map<string, { category: string; units: number; revenue: number; cogs: number; stockCost: number; stockRetail: number }>();
  const brandPerf = new Map<string, { brand: string; units: number; revenue: number; cogs: number }>();

  // Basket affinity
  const pairCounts = new Map<string, { aName: string; bName: string; orders: number; combinedRevenue: number }>();

  for (const o of confirmedOrders) {
    const distinctProducts = new Map<string, { id: string; name: string; rev: number }>();
    for (const l of o.lines) {
      const p = prodPerf.get(l.productId) ?? {
        productId: l.productId,
        name: l.productName,
        slug: l.productSlug,
        line: l.line,
        categoryName: l.categoryName,
        brand: l.brand,
        units: 0,
        revenue: 0,
        cogs: 0,
        costedUnits: 0,
      };
      p.units += l.quantity;
      p.revenue = round2(p.revenue + l.lineTotal);
      if (l.unitCost !== null) {
        p.cogs = round2(p.cogs + l.unitCost * l.quantity);
        p.costedUnits += l.quantity;
      }
      prodPerf.set(l.productId, p);

      const cat = catPerf.get(l.categoryName) ?? { category: l.categoryName, units: 0, revenue: 0, cogs: 0, stockCost: 0, stockRetail: 0 };
      cat.units += l.quantity;
      cat.revenue = round2(cat.revenue + l.lineTotal);
      if (l.unitCost !== null) cat.cogs = round2(cat.cogs + l.unitCost * l.quantity);
      catPerf.set(l.categoryName, cat);

      const br = brandPerf.get(l.brand) ?? { brand: l.brand, units: 0, revenue: 0, cogs: 0 };
      br.units += l.quantity;
      br.revenue = round2(br.revenue + l.lineTotal);
      if (l.unitCost !== null) br.cogs = round2(br.cogs + l.unitCost * l.quantity);
      brandPerf.set(l.brand, br);

      const dp = distinctProducts.get(l.productId) ?? { id: l.productId, name: l.productName, rev: 0 };
      dp.rev += l.lineTotal;
      distinctProducts.set(l.productId, dp);
    }

    const items = [...distinctProducts.values()].sort((a, b) => a.id.localeCompare(b.id));
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const key = `${items[i].id}::${items[j].id}`;
        const cur = pairCounts.get(key) ?? { aName: items[i].name, bName: items[j].name, orders: 0, combinedRevenue: 0 };
        cur.orders += 1;
        cur.combinedRevenue = round2(cur.combinedRevenue + items[i].rev + items[j].rev);
        pairCounts.set(key, cur);
      }
    }
  }

  // ABC Pareto
  const sortedProds = [...prodPerf.values()].sort((a, b) => b.revenue - a.revenue);
  const totalProdRev = sortedProds.reduce((s, p) => s + p.revenue, 0);
  let cumRev = 0;
  const abcSummary = { A: { count: 0, revenue: 0 }, B: { count: 0, revenue: 0 }, C: { count: 0, revenue: 0 } };
  const productById = new Map(products.map((p) => [p.id, p]));

  const abcProducts = sortedProds.map((p) => {
    cumRev += p.revenue;
    const cumShare = totalProdRev > 0 ? cumRev / totalProdRev : 1;
    const tier: 'A' | 'B' | 'C' = cumShare <= 0.8 ? 'A' : cumShare <= 0.95 ? 'B' : 'C';
    abcSummary[tier].count += 1;
    abcSummary[tier].revenue = round2(abcSummary[tier].revenue + p.revenue);

    const snap = productById.get(p.productId);
    let invCost = 0;
    let invUnits = 0;
    let invUncosted = 0;
    if (snap) {
      for (const v of snap.variants) {
        const owned = v.onHand + v.onConsignment;
        invUnits += owned;
        const unitCost = stockUnitCost(v);
        if (unitCost === null) invUncosted += owned;
        else invCost += owned * unitCost;
      }
    }
    const grossProfit = round2(p.revenue - p.cogs);
    const annualizedGp = (grossProfit / safeDays) * 365;
    // GMROI only when every unit held and every unit sold has a cost price; a partial cost would overstate it.
    const fullyCosted = invUncosted === 0 && p.costedUnits === p.units;
    const gmroi = withFinancials && fullyCosted && invCost > 0 ? round2(annualizedGp / invCost) : null;
    const marginPct = withFinancials && p.revenue > 0 ? round1((grossProfit / p.revenue) * 100) : null;

    return {
      productId: p.productId,
      name: p.name,
      slug: p.slug,
      line: p.line,
      categoryName: p.categoryName,
      brand: p.brand,
      tier,
      units: p.units,
      revenue: p.revenue,
      revenueSharePct: totalProdRev > 0 ? round1((p.revenue / totalProdRev) * 100) : 0,
      grossProfit: withFinancials ? grossProfit : null,
      marginPct,
      onHandUnits: invUnits,
      gmroi,
    };
  });

  // Inventory Aging + Broken-Size ("Phantom Stock")
  const agingBuckets = [
    { bucket: '0–30 days', units: 0, retailValue: 0, costValue: 0, skuCount: 0 },
    { bucket: '31–60 days', units: 0, retailValue: 0, costValue: 0, skuCount: 0 },
    { bucket: '61–90 days', units: 0, retailValue: 0, costValue: 0, skuCount: 0 },
    { bucket: '90+ days', units: 0, retailValue: 0, costValue: 0, skuCount: 0 },
  ];

  const brokenSizes: Array<{
    productId: string;
    name: string;
    slug: string;
    line: string;
    totalVariants: number;
    outVariants: number;
    inStockVariants: number;
    unitsRemaining: number;
    outSizes: string[];
    inStockSizes: string[];
    views: number;
    whatsappTaps: number;
    periodUnitsSold: number;
  }> = [];

  let totalInventoryCost = 0;
  let totalInventoryRetail = 0;
  let totalInventoryUnits = 0;
  let uncostedInventoryUnits = 0;
  let uncostedInventoryRetail = 0;
  // For overall GMROI: stock cost and period gross profit of fully-costed products only, so both sides match.
  let gmroiStockCost = 0;
  let gmroiGrossProfit = 0;

  for (const p of products) {
    let prodUnits = 0;
    let prodCost = 0;
    let prodRetail = 0;
    const outSizes: string[] = [];
    const inStockSizes: string[] = [];

    let prodUncosted = 0;
    for (const v of p.variants) {
      const owned = v.onHand + v.onConsignment;
      prodUnits += owned;
      prodRetail += owned * v.priceKes;
      const unitCost = stockUnitCost(v);
      if (unitCost === null) {
        prodUncosted += owned;
        uncostedInventoryRetail += owned * v.priceKes;
      } else {
        prodCost += owned * unitCost;
      }
      if (v.sellable <= 0) outSizes.push(v.name);
      else inStockSizes.push(`${v.name} (${v.sellable})`);
    }

    totalInventoryUnits += prodUnits;
    uncostedInventoryUnits += prodUncosted;
    totalInventoryRetail = round2(totalInventoryRetail + prodRetail);
    totalInventoryCost = round2(totalInventoryCost + prodCost);
    const sold = prodPerf.get(p.id);
    if (prodUncosted === 0 && (!sold || sold.costedUnits === sold.units)) {
      gmroiStockCost += prodCost;
      gmroiGrossProfit += sold ? sold.revenue - sold.cogs : 0;
    }

    const cat = catPerf.get(p.categoryName) ?? { category: p.categoryName, units: 0, revenue: 0, cogs: 0, stockCost: 0, stockRetail: 0 };
    cat.stockCost = round2(cat.stockCost + prodCost);
    cat.stockRetail = round2(cat.stockRetail + prodRetail);
    catPerf.set(p.categoryName, cat);

    if (prodUnits > 0) {
      const refDate = p.lastSoldAt ?? p.createdAt;
      const ageDays = Math.max(0, Math.floor((now.getTime() - refDate.getTime()) / DAY_MS));
      const idx = ageDays <= 30 ? 0 : ageDays <= 60 ? 1 : ageDays <= 90 ? 2 : 3;
      agingBuckets[idx].units += prodUnits;
      agingBuckets[idx].retailValue = round2(agingBuckets[idx].retailValue + prodRetail);
      agingBuckets[idx].costValue = round2(agingBuckets[idx].costValue + prodCost);
      agingBuckets[idx].skuCount += 1;
    }

    // Broken-size check: multi-variant product with stock > 0, yet >= 40% of variants are out of stock
    if (p.variants.length >= 3 && prodUnits > 0 && outSizes.length / p.variants.length >= 0.4) {
      const sold = prodPerf.get(p.id)?.units ?? 0;
      if (p.views > 0 || p.whatsappTaps > 0 || sold > 0) {
        brokenSizes.push({
          productId: p.id,
          name: p.name,
          slug: p.slug,
          line: p.line,
          totalVariants: p.variants.length,
          outVariants: outSizes.length,
          inStockVariants: inStockSizes.length,
          unitsRemaining: prodUnits,
          outSizes: outSizes.slice(0, 6),
          inStockSizes: inStockSizes.slice(0, 6),
          views: p.views,
          whatsappTaps: p.whatsappTaps,
          periodUnitsSold: sold,
        });
      }
    }
  }

  brokenSizes.sort((a, b) => (b.views + b.whatsappTaps * 3 + b.periodUnitsSold * 5) - (a.views + a.whatsappTaps * 3 + a.periodUnitsSold * 5));

  const overallGmroi = withFinancials && gmroiStockCost > 0
    ? round2(((gmroiGrossProfit / safeDays) * 365) / gmroiStockCost)
    : null;

  return {
    withFinancials,
    summary: {
      totalInventoryUnits,
      totalInventoryRetail,
      totalInventoryCost: withFinancials ? totalInventoryCost : null,
      uncostedInventoryUnits,
      uncostedInventoryRetail: round2(uncostedInventoryRetail),
      overallGmroi,
      brokenSizeCount: brokenSizes.length,
      abcAProfitSharePct: totalProdRev > 0 ? round1((abcSummary.A.revenue / totalProdRev) * 100) : 0,
    },
    abcSummary,
    abcProducts: abcProducts.slice(0, 50),
    brokenSizes: brokenSizes.slice(0, 25),
    agingBuckets: agingBuckets.map((b) => ({
      bucket: b.bucket,
      skuCount: b.skuCount,
      units: b.units,
      retailValue: b.retailValue,
      costValue: withFinancials ? b.costValue : null,
    })),
    categories: [...catPerf.values()]
      .map((c) => ({
        category: c.category,
        units: c.units,
        revenue: c.revenue,
        marginPct: withFinancials && c.revenue > 0 ? round1(((c.revenue - c.cogs) / c.revenue) * 100) : null,
        stockRetail: c.stockRetail,
        stockCost: withFinancials ? c.stockCost : null,
      }))
      .sort((a, b) => b.revenue - a.revenue),
    brands: [...brandPerf.values()]
      .map((b) => ({
        brand: b.brand,
        units: b.units,
        revenue: b.revenue,
        marginPct: withFinancials && b.revenue > 0 ? round1(((b.revenue - b.cogs) / b.revenue) * 100) : null,
      }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 15),
    basketPairs: [...pairCounts.values()]
      .sort((a, b) => b.orders - a.orders || b.combinedRevenue - a.combinedRevenue)
      .slice(0, 15),
  };
}

// ---------------------------------------------------------------------------
// 4. Channels, Resellers & Cash Conversion BI
// ---------------------------------------------------------------------------

export type BiConsignmentFact = {
  id: string;
  resellerId: string;
  resellerName: string;
  resellerPhone: string | null;
  status: string;
  totalValue: number;
  soldValue: number;
  amountPaid: number;
  issuedAt: Date;
  dueDate: Date | null;
  closedAt: Date | null;
  unitsOut: number;
  unitsSold: number;
  unitsReturned: number;
};

export function computeOperationsBi(
  orders: BiOrderFact[],
  consignments: BiConsignmentFact[],
  commissions: BiCommissionFact[],
  now: Date,
  withFinancials: boolean,
  withConsignments: boolean,
) {
  // Channel unit economics
  const chanMap = new Map<string, {
    channel: string;
    placed: number;
    sales: number;
    closed: number;
    revenue: number;
    discounts: number;
    cogs: number;
    paidAmount: number;
    collectionHours: number[];
  }>();

  for (const o of orders) {
    const c = chanMap.get(o.channel) ?? {
      channel: o.channel,
      placed: 0,
      sales: 0,
      closed: 0,
      revenue: 0,
      discounts: 0,
      cogs: 0,
      paidAmount: 0,
      collectionHours: [],
    };
    c.placed += 1;
    if (isConfirmed(o)) {
      c.sales += 1;
      c.revenue = round2(c.revenue + o.total);
      c.discounts = round2(c.discounts + o.discount + o.lines.reduce((s, l) => s + l.discount, 0));
      c.cogs = round2(c.cogs + o.lines.reduce((s, l) => s + (l.unitCost ?? 0) * l.quantity, 0));
      c.paidAmount = round2(c.paidAmount + Math.min(o.amountPaid, o.total));
      if (o.firstPaymentAt) {
        const hrs = Math.max(0, (o.firstPaymentAt.getTime() - o.placedAt.getTime()) / 3_600_000);
        c.collectionHours.push(hrs);
      }
    } else if (CLOSED_STATUSES.includes(o.status)) {
      c.closed += 1;
    }
    chanMap.set(o.channel, c);
  }

  const channels = [...chanMap.values()]
    .map((c) => {
      const sortedHrs = [...c.collectionHours].sort((a, b) => a - b);
      const medianLagHours = sortedHrs.length ? round1(sortedHrs[Math.floor(sortedHrs.length / 2)]) : null;
      return {
        channel: c.channel,
        placed: c.placed,
        sales: c.sales,
        cancellationRatePct: c.placed > 0 ? round1((c.closed / c.placed) * 100) : 0,
        revenue: c.revenue,
        aov: c.sales > 0 ? round2(c.revenue / c.sales) : 0,
        discountRatePct: c.revenue + c.discounts > 0 ? round1((c.discounts / (c.revenue + c.discounts)) * 100) : 0,
        grossMarginPct: withFinancials && c.revenue > 0 ? round1(((c.revenue - c.cogs) / c.revenue) * 100) : null,
        collectionPct: c.revenue > 0 ? round1((c.paidAmount / c.revenue) * 100) : 0,
        medianLagHours,
      };
    })
    .sort((a, b) => b.revenue - a.revenue);

  // Unpaid aging buckets & historical payment speed
  const unpaidAging = [
    { bucket: '< 24 hours', count: 0, value: 0 },
    { bucket: '1–3 days', count: 0, value: 0 },
    { bucket: '3–7 days', count: 0, value: 0 },
    { bucket: '7–14 days', count: 0, value: 0 },
    { bucket: '14+ days', count: 0, value: 0 },
  ];
  for (const o of orders) {
    if (o.status !== 'PENDING') continue;
    const hrs = Math.max(0, (now.getTime() - o.placedAt.getTime()) / 3_600_000);
    const idx = hrs < 24 ? 0 : hrs < 72 ? 1 : hrs < 168 ? 2 : hrs < 336 ? 3 : 4;
    unpaidAging[idx].count += 1;
    unpaidAging[idx].value = round2(unpaidAging[idx].value + (o.total - o.amountPaid));
  }

  const paidOrdersWithLag = orders.filter((o) => isConfirmed(o) && o.firstPaymentAt);
  const speedBuckets = [
    { label: 'Instant (< 1h)', count: 0 },
    { label: 'Same day (1–24h)', count: 0 },
    { label: '1–3 days', count: 0 },
    { label: '3+ days', count: 0 },
  ];
  for (const o of paidOrdersWithLag) {
    const hrs = Math.max(0, (o.firstPaymentAt!.getTime() - o.placedAt.getTime()) / 3_600_000);
    const idx = hrs < 1 ? 0 : hrs < 24 ? 1 : hrs <= 72 ? 2 : 3;
    speedBuckets[idx].count += 1;
  }

  // Reseller & Consignment Scorecard
  const commByReseller = new Map<string, number>();
  for (const cm of commissions) {
    if (cm.status === 'CANCELLED') continue;
    commByReseller.set(cm.resellerId, round2((commByReseller.get(cm.resellerId) ?? 0) + cm.amount));
  }

  const resMap = new Map<string, {
    resellerId: string;
    resellerName: string;
    resellerPhone: string | null;
    pickups: number;
    openPickups: number;
    overduePickups: number;
    unitsOut: number;
    unitsSold: number;
    unitsReturned: number;
    totalValue: number;
    soldValue: number;
    amountPaid: number;
    settleDays: number[];
  }>();

  if (withConsignments) {
    for (const cg of consignments) {
      const r = resMap.get(cg.resellerId) ?? {
        resellerId: cg.resellerId,
        resellerName: cg.resellerName,
        resellerPhone: cg.resellerPhone,
        pickups: 0,
        openPickups: 0,
        overduePickups: 0,
        unitsOut: 0,
        unitsSold: 0,
        unitsReturned: 0,
        totalValue: 0,
        soldValue: 0,
        amountPaid: 0,
        settleDays: [],
      };
      r.pickups += 1;
      if (cg.status === 'OPEN') {
        r.openPickups += 1;
        if (cg.dueDate && cg.dueDate.getTime() < now.getTime()) r.overduePickups += 1;
      }
      r.unitsOut += cg.unitsOut;
      r.unitsSold += cg.unitsSold;
      r.unitsReturned += cg.unitsReturned;
      r.totalValue = round2(r.totalValue + cg.totalValue);
      r.soldValue = round2(r.soldValue + cg.soldValue);
      r.amountPaid = round2(r.amountPaid + cg.amountPaid);
      if (cg.closedAt) {
        r.settleDays.push(Math.max(0, Math.round((cg.closedAt.getTime() - cg.issuedAt.getTime()) / DAY_MS)));
      }
      resMap.set(cg.resellerId, r);
    }
  }

  const resellers = [...resMap.values()]
    .map((r) => {
      const sellThroughPct = r.unitsOut > 0 ? round1((r.unitsSold / r.unitsOut) * 100) : 0;
      const collectionPct = r.soldValue > 0 ? round1((r.amountPaid / r.soldValue) * 100) : 100;
      const avgSettleDays = r.settleDays.length ? round1(r.settleDays.reduce((a, b) => a + b, 0) / r.settleDays.length) : null;
      const balanceOwed = round2(Math.max(0, r.soldValue - r.amountPaid));
      // Score out of 100: weights sell-through (45), collection (35), on-time penalty (20)
      const overduePenalty = r.openPickups > 0 ? (r.overduePickups / r.openPickups) * 20 : 0;
      const score = Math.max(0, Math.min(100, Math.round(sellThroughPct * 0.45 + Math.min(100, collectionPct) * 0.35 + (20 - overduePenalty))));
      return {
        resellerId: r.resellerId,
        resellerName: r.resellerName,
        resellerPhone: r.resellerPhone,
        pickups: r.pickups,
        openPickups: r.openPickups,
        overduePickups: r.overduePickups,
        unitsOut: r.unitsOut,
        unitsSold: r.unitsSold,
        sellThroughPct,
        soldValue: r.soldValue,
        amountPaid: r.amountPaid,
        balanceOwed,
        commissionEarned: commByReseller.get(r.resellerId) ?? 0,
        avgSettleDays,
        score,
      };
    })
    .sort((a, b) => b.soldValue - a.soldValue || b.score - a.score);

  return {
    withFinancials,
    withConsignments,
    channels,
    unpaidAging,
    paymentSpeed: speedBuckets.map((b) => ({
      ...b,
      sharePct: paidOrdersWithLag.length ? round1((b.count / paidOrdersWithLag.length) * 100) : 0,
    })),
    resellers,
  };
}

// ---------------------------------------------------------------------------
// 5. Self-Serve Explorer & 30-Day Forecast
// ---------------------------------------------------------------------------

export type ExplorerMetric = 'revenue' | 'grossProfit' | 'orders' | 'units' | 'aov' | 'discounts' | 'unpaid';
export type ExplorerDimension =
  | 'day'
  | 'week'
  | 'month'
  | 'store'
  | 'channel'
  | 'priceTier'
  | 'line'
  | 'category'
  | 'brand'
  | 'paymentMethod'
  | 'staff'
  | 'source';

export function computeExplorer(
  orders: BiOrderFact[],
  prevOrders: BiOrderFact[],
  metric: ExplorerMetric,
  dimension: ExplorerDimension,
  withFinancials: boolean,
) {
  const safeMetric: ExplorerMetric = metric === 'grossProfit' && !withFinancials ? 'revenue' : metric;

  type Acc = { key: string; label: string; sales: number; units: number; revenue: number; goodsRevenue: number; cogs: number; discounts: number; unpaid: number };

  const aggregate = (list: BiOrderFact[]) => {
    const map = new Map<string, Acc>();
    const touch = (key: string, label: string) => {
      const existing = map.get(key);
      if (existing) return existing;
      const created: Acc = { key, label, sales: 0, units: 0, revenue: 0, goodsRevenue: 0, cogs: 0, discounts: 0, unpaid: 0 };
      map.set(key, created);
      return created;
    };

    for (const o of list) {
      const orderDay = localDateKey(o.placedAt);
      const isLineDim = dimension === 'line' || dimension === 'category' || dimension === 'brand';
      const isUnpaidOrder = o.status === 'PENDING';
      const isSaleOrder = isConfirmed(o);
      if (!isSaleOrder && !isUnpaidOrder) continue;

      if (isLineDim) {
        const orderLinesCostFactor = o.lines.reduce((s, l) => s + l.lineTotal, 0) || 1;
        for (const l of o.lines) {
          const dimVal = dimension === 'line' ? l.line : dimension === 'category' ? l.categoryName : l.brand;
          const acc = touch(dimVal, dimVal);
          if (isUnpaidOrder) {
            acc.unpaid = round2(acc.unpaid + l.lineTotal);
          } else {
            acc.sales += l.lineTotal / orderLinesCostFactor;
            acc.units += l.quantity;
            acc.revenue = round2(acc.revenue + l.lineTotal);
            acc.goodsRevenue = round2(acc.goodsRevenue + l.lineTotal);
            acc.discounts = round2(acc.discounts + l.discount);
            if (l.unitCost !== null) acc.cogs = round2(acc.cogs + l.unitCost * l.quantity);
          }
        }
        continue;
      }

      let key = '';
      let label = '';
      switch (dimension) {
        case 'day': key = orderDay; label = orderDay; break;
        case 'week': key = bucketKey(o.placedAt, 'week'); label = `Wk ${key}`; break;
        case 'month': key = orderDay.slice(0, 7); label = key; break;
        case 'store': key = o.storeId; label = o.storeName; break;
        case 'channel': key = o.channel; label = o.channel.replace('_', ' '); break;
        case 'priceTier': key = o.priceTier; label = o.priceTier; break;
        case 'staff': key = o.createdBy || 'system'; label = o.createdBy || 'system'; break;
        case 'paymentMethod': {
          const m = o.paymentMethods[0] ?? 'Unrecorded';
          key = m; label = m;
          break;
        }
        case 'source': {
          const s = o.source ? `${o.source}${o.medium ? ` (${o.medium})` : ''}` : o.channel;
          key = s; label = s;
          break;
        }
      }

      const acc = touch(key, label);
      if (isUnpaidOrder) {
        acc.unpaid = round2(acc.unpaid + o.total);
      } else {
        acc.sales += 1;
        acc.units += o.lines.reduce((s, l) => s + l.quantity, 0);
        acc.revenue = round2(acc.revenue + o.total);
        acc.goodsRevenue = round2(acc.goodsRevenue + (o.total - o.shipping - o.tax));
        acc.discounts = round2(acc.discounts + o.discount + o.lines.reduce((s, l) => s + l.discount, 0));
        acc.cogs = round2(acc.cogs + o.lines.reduce((s, l) => s + (l.unitCost ?? 0) * l.quantity, 0));
      }
    }
    return map;
  };

  const valueOf = (a: Acc | undefined): number => {
    if (!a) return 0;
    switch (safeMetric) {
      case 'revenue': return a.revenue;
      case 'grossProfit': return round2(a.goodsRevenue - a.cogs);
      case 'orders': return Math.round(a.sales);
      case 'units': return a.units;
      case 'aov': return a.sales > 0 ? round2(a.revenue / a.sales) : 0;
      case 'discounts': return a.discounts;
      case 'unpaid': return a.unpaid;
    }
  };

  const curMap = aggregate(orders);
  const prevMap = aggregate(prevOrders);
  const rows = [...curMap.values()].map((a) => {
    const value = valueOf(a);
    const prevValue = valueOf(prevMap.get(a.key));
    return {
      key: a.key,
      label: a.label,
      value,
      prevValue,
      changePct: pctChange(value, prevValue),
      orders: Math.round(a.sales),
      units: a.units,
      revenue: a.revenue,
    };
  });

  const isTimeDim = dimension === 'day' || dimension === 'week' || dimension === 'month';
  rows.sort((a, b) => (isTimeDim ? a.key.localeCompare(b.key) : b.value - a.value));
  const totalValue = rows.reduce((s, r) => s + r.value, 0);

  return {
    metric: safeMetric,
    dimension,
    rows: rows.map((r) => ({
      ...r,
      sharePct: totalValue > 0 ? round1((r.value / totalValue) * 100) : 0,
    })),
    totalValue: safeMetric === 'aov' && rows.length ? round2(totalValue / rows.length) : round2(totalValue),
  };
}

export function computeForecast(
  trailingOrders: BiOrderFact[],
  products: BiProductSnapshot[],
  todayKey: string,
  trailingDays = 56,
  horizonDays = 30,
) {
  const startKey = shiftDateKey(todayKey, -(trailingDays - 1));
  const dailyRev = new Map<string, number>();
  const productUnits = new Map<string, number>();

  for (let i = 0; i < trailingDays; i++) {
    dailyRev.set(shiftDateKey(startKey, i), 0);
  }

  for (const o of trailingOrders) {
    if (!isConfirmed(o)) continue;
    const day = localDateKey(o.placedAt);
    if (dailyRev.has(day)) {
      dailyRev.set(day, round2((dailyRev.get(day) ?? 0) + o.total));
    }
    for (const l of o.lines) {
      productUnits.set(l.productId, (productUnits.get(l.productId) ?? 0) + l.quantity);
    }
  }

  const history = [...dailyRev.entries()].map(([date, revenue]) => ({ date, revenue }));
  const recent28 = history.slice(-28);
  const earlier28 = history.slice(0, Math.max(1, history.length - 28));
  const avgRecent = recent28.reduce((s, d) => s + d.revenue, 0) / Math.max(1, recent28.length);
  const avgEarlier = earlier28.reduce((s, d) => s + d.revenue, 0) / Math.max(1, earlier28.length);
  const trendRatio = avgEarlier > 0 ? Math.max(0.75, Math.min(1.25, avgRecent / avgEarlier)) : 1;

  // Day-of-week seasonality weights (0=Sun..6=Sat)
  const dowSum = new Array(7).fill(0);
  const dowCount = new Array(7).fill(0);
  for (const h of history) {
    const dow = new Date(`${h.date}T00:00:00Z`).getUTCDay();
    dowSum[dow] += h.revenue;
    dowCount[dow] += 1;
  }
  const overallAvg = history.reduce((s, h) => s + h.revenue, 0) / Math.max(1, history.length);
  const dowFactor = dowSum.map((sum, idx) => {
    if (overallAvg <= 0 || dowCount[idx] === 0) return 1;
    const raw = (sum / dowCount[idx]) / overallAvg;
    return Math.max(0.5, Math.min(1.6, raw));
  });

  // Volatility for confidence band
  const variance = recent28.reduce((s, d) => s + (d.revenue - avgRecent) ** 2, 0) / Math.max(1, recent28.length);
  const stdDev = Math.sqrt(variance);

  const forecast: Array<{ date: string; projected: number; low: number; high: number }> = [];
  for (let i = 1; i <= horizonDays; i++) {
    const date = shiftDateKey(todayKey, i);
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    const growthDrift = 1 + ((trendRatio - 1) * (i / horizonDays) * 0.5);
    const projected = round2(Math.max(0, avgRecent * dowFactor[dow] * growthDrift));
    const band = stdDev * 0.5;
    forecast.push({
      date,
      projected,
      low: round2(Math.max(0, projected - band)),
      high: round2(projected + band),
    });
  }

  const projectedTotal = round2(forecast.reduce((s, f) => s + f.projected, 0));

  // Reorder planner (products with sales velocity and < 35 days of stock cover)
  const reorderPlan = products
    .filter((p) => p.line !== 'KIT')
    .map((p) => {
      const sold = productUnits.get(p.id) ?? 0;
      const dailyVelocity = sold / trailingDays;
      const sellable = p.variants.reduce((s, v) => s + v.sellable, 0);
      if (dailyVelocity <= 0 || sellable < 0) return null;
      const daysCover = Math.round(sellable / dailyVelocity);
      if (daysCover > 35) return null;
      const target30dUnits = Math.ceil(dailyVelocity * 30);
      const suggestedReorder = Math.max(0, target30dUnits - sellable);
      const avgCost = p.variants.find((v) => v.costKes !== null)?.costKes ?? null;
      return {
        productId: p.id,
        name: p.name,
        slug: p.slug,
        line: p.line,
        sellable,
        soldTrailing: sold,
        dailyVelocity: round2(dailyVelocity),
        daysCover,
        estimatedStockoutDate: shiftDateKey(todayKey, daysCover),
        suggestedReorder,
        estimatedCostKes: avgCost !== null ? round2(suggestedReorder * avgCost) : null,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null && x.suggestedReorder > 0)
    .sort((a, b) => a.daysCover - b.daysCover || b.dailyVelocity - a.dailyVelocity)
    .slice(0, 25);

  return {
    trailingDays,
    horizonDays,
    avgDailyRevenue: round2(avgRecent),
    projectedTotal,
    trendPct: round1((trendRatio - 1) * 100),
    history: history.slice(-28),
    forecast,
    reorderPlan,
  };
}
