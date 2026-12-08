/**
 * One customer's buying, worked out apart from the database so every figure on their page can be tested.
 *
 * A PURCHASE is what the Sales Report calls a sale (an order PAID, PACKED, SHIPPED or DELIVERED), plus two things where the goods are
 * already with the customer whatever the money says: a pickup turned into an order, and pairs a reseller reported sold from a pickup.
 * Unpaid, cancelled and refunded orders are not purchases; they are counted on their own and still listed in the history.
 * Days are the shop's days (Nairobi).
 */
import { pctChange } from '../daily-report/daily-report.metrics';
import { localDateKey, windowForDate } from '../daily-report/daily-report.window';
import { Grouping, PeriodKind, autoGrouping, bucketKey, buckets, isSale, previousRange } from '../sales-report/sales-report.metrics';

export type AnalyticsPeriod = PeriodKind | 'all';

export type BoughtLine = {
  productId: string; name: string; brand: string | null; category: string | null; imageUrl: string | null;
  size: string; sku: string; quantity: number; amount: number; discount: number; unitPrice: number; unitCost: number | null;
};
export type CustomerOrderFact = {
  id: string; number: string; status: string; channel: string; storeName: string; at: Date;
  total: number; amountPaid: number; shipping: number; tax: number; discount: number; closeReason: string | null;
  /** Rung up under this customer's phone number without being linked to their record. */
  linkedByPhone: boolean;
  lines: BoughtLine[];
};
/** Pairs a reseller reported sold from one pickup on one day. */
export type PickupSaleFact = { consignmentId: string; reference: string; storeName: string; at: Date; total: number; lines: BoughtLine[] };
export type MoneyFact = { amount: number; method: string; at: Date };
export type PickupBalanceFact = { soldValue: number; amountPaid: number; unitsOut: number; valueOut: number };

const round2 = (n: number) => Math.round(n * 100) / 100;
const sum = <T>(rows: T[], of: (row: T) => number) => rows.reduce((n, row) => n + of(row), 0);

export const isPurchase = (o: { status: string; channel: string }) => isSale(o) || (o.status === 'PENDING' && o.channel === 'CONSIGNMENT');
const isUnpaid = (o: { status: string; channel: string }) => o.status === 'PENDING' && !isPurchase(o);
const isClosed = (o: { status: string }) => o.status === 'CANCELLED' || o.status === 'REFUNDED';

type Purchase = { at: Date; total: number; shipping: number; tax: number; discount: number; channel: string; storeName: string; lines: BoughtLine[] };

export function purchasesOf(orders: CustomerOrderFact[], pickups: PickupSaleFact[]): Purchase[] {
  return [
    ...orders.filter(isPurchase),
    ...pickups.map((p) => ({ at: p.at, total: p.total, shipping: 0, tax: 0, discount: 0, channel: 'CONSIGNMENT', storeName: p.storeName, lines: p.lines })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
}

function figures(purchases: Purchase[]) {
  const spent = round2(sum(purchases, (p) => p.total));
  return {
    spent,
    purchases: purchases.length,
    units: sum(purchases, (p) => sum(p.lines, (l) => l.quantity)),
    averagePurchase: purchases.length ? round2(spent / purchases.length) : 0,
    discounts: round2(sum(purchases, (p) => p.discount + sum(p.lines, (l) => l.discount))),
  };
}

/** What was bought, one row per product, the sizes taken and the most spent first. */
export function items(purchases: Purchase[]) {
  const rows = new Map<string, { productId: string; name: string; brand: string | null; imageUrl: string | null; units: number; amount: number; times: number; lastAt: Date; sizes: Map<string, number> }>();
  for (const purchase of purchases) {
    const counted = new Set<string>();
    for (const line of purchase.lines) {
      const row = rows.get(line.productId) ?? { productId: line.productId, name: line.name, brand: line.brand, imageUrl: line.imageUrl, units: 0, amount: 0, times: 0, lastAt: purchase.at, sizes: new Map<string, number>() };
      row.units += line.quantity;
      row.amount = round2(row.amount + line.amount);
      if (!counted.has(line.productId)) { row.times += 1; counted.add(line.productId); }
      if (purchase.at > row.lastAt) row.lastAt = purchase.at;
      row.sizes.set(line.size, (row.sizes.get(line.size) ?? 0) + line.quantity);
      rows.set(line.productId, row);
    }
  }
  return [...rows.values()]
    .map((row) => ({ ...row, sizes: [...row.sizes].map(([size, units]) => ({ size, units })).sort((a, b) => b.units - a.units || a.size.localeCompare(b.size)) }))
    .sort((a, b) => b.amount - a.amount || b.units - a.units || a.name.localeCompare(b.name));
}

function ranked(purchases: Purchase[], keyOf: (line: BoughtLine) => string | null, limit = 5) {
  const rows = new Map<string, number>();
  for (const line of purchases.flatMap((p) => p.lines)) {
    const key = keyOf(line);
    if (key) rows.set(key, (rows.get(key) ?? 0) + line.quantity);
  }
  return [...rows].map(([name, units]) => ({ name, units })).sort((a, b) => b.units - a.units || a.name.localeCompare(b.name)).slice(0, limit);
}

function countedBy(rows: Array<{ key: string; amount: number }>) {
  const out = new Map<string, { name: string; count: number; amount: number }>();
  for (const { key, amount } of rows) {
    const row = out.get(key) ?? { name: key, count: 0, amount: 0 };
    row.count += 1;
    row.amount = round2(row.amount + amount);
    out.set(key, row);
  }
  return [...out.values()].sort((a, b) => b.amount - a.amount || b.count - a.count);
}

/** Everything about them whatever period is on screen: what they are worth, when they last came, what they owe and what they like. */
export function lifetime(orders: CustomerOrderFact[], pickups: PickupSaleFact[], payments: MoneyFact[], balances: PickupBalanceFact[], now: Date) {
  const purchases = purchasesOf(orders, pickups);
  const days = [...new Set(purchases.map((p) => localDateKey(p.at)))];
  const dayAt = (key: string) => windowForDate(key).start.getTime();
  const first = purchases[0]?.at ?? null;
  const last = purchases[purchases.length - 1]?.at ?? null;
  const unpaid = orders.filter(isUnpaid);
  // A pickup paid ahead of what was reported sold is money in hand, so it comes off what the orders still show as owing.
  const ordersOwe = sum(orders.filter(isPurchase), (o) => Math.max(0, o.total - o.amountPaid));
  const owes = round2(Math.max(0, ordersOwe + sum(balances, (b) => b.soldValue - b.amountPaid)));
  return {
    ...figures(purchases),
    firstAt: first,
    lastAt: last,
    daysSinceLast: last ? Math.round((dayAt(localDateKey(now)) - dayAt(localDateKey(last))) / 86_400_000) : null,
    /** Days between visits, once there have been two on different days. */
    averageDaysBetween: days.length > 1 ? Math.round((dayAt(days[days.length - 1]) - dayAt(days[0])) / 86_400_000 / (days.length - 1)) : null,
    owes,
    unpaid: { count: unpaid.length, value: round2(sum(unpaid, (o) => o.total)) },
    closed: orders.filter(isClosed).length,
    outOnPickup: { units: sum(balances, (b) => b.unitsOut), value: round2(sum(balances, (b) => b.valueOut)) },
    favourites: {
      sizes: ranked(purchases, (l) => l.size),
      brands: ranked(purchases, (l) => l.brand),
      categories: ranked(purchases, (l) => l.category),
    },
    howTheyBuy: countedBy(purchases.map((p) => ({ key: p.channel, amount: p.total }))),
    where: countedBy(purchases.map((p) => ({ key: p.storeName, amount: p.total }))),
    howTheyPay: countedBy(payments.map((p) => ({ key: p.method, amount: p.amount }))),
  };
}

/** The days a choice covers; "all" runs from their first order to today. */
export function spanFor(period: AnalyticsPeriod, from: string, to: string, orders: CustomerOrderFact[], pickups: PickupSaleFact[], now: Date) {
  if (period !== 'all') return { from, to };
  const stamps = [...orders.map((o) => o.at), ...pickups.map((p) => p.at)].map((d) => localDateKey(d)).sort();
  const today = localDateKey(now);
  const last = stamps[stamps.length - 1];
  return { from: stamps[0] ?? today, to: last && last > today ? last : today };
}

function periodFigures(orders: CustomerOrderFact[], pickups: PickupSaleFact[], payments: MoneyFact[], from: string, to: string, withMargin: boolean) {
  const start = windowForDate(from).start;
  const end = windowForDate(to).end;
  const within = (at: Date) => at >= start && at < end;
  const inOrders = orders.filter((o) => within(o.at));
  const inPickups = pickups.filter((p) => within(p.at));
  const purchases = purchasesOf(inOrders, inPickups);
  const unpaid = inOrders.filter(isUnpaid);
  const closed = inOrders.filter(isClosed);
  const goods = sum(purchases, (p) => p.total - p.shipping - p.tax);
  const lines = purchases.flatMap((p) => p.lines);
  return {
    orders: inOrders,
    pickups: inPickups,
    purchases,
    summary: {
      ...figures(purchases),
      received: round2(sum(payments.filter((p) => within(p.at)), (p) => p.amount)),
      unpaid: { count: unpaid.length, value: round2(sum(unpaid, (o) => o.total)) },
      closed: { count: closed.length, value: round2(sum(closed, (o) => o.total)) },
      grossProfit: withMargin ? round2(goods - sum(lines, (l) => (l.unitCost ?? 0) * l.quantity)) : null,
      unitsWithoutCost: withMargin ? sum(lines.filter((l) => l.unitCost === null), (l) => l.quantity) : 0,
    },
  };
}

export function analyse(input: {
  orders: CustomerOrderFact[]; pickups: PickupSaleFact[]; payments: MoneyFact[]; balances: PickupBalanceFact[];
  period: AnalyticsPeriod; from: string; to: string; withMargin: boolean; now: Date; historyLimit?: number;
}) {
  const { orders, pickups, payments, period, withMargin, now } = input;
  const range = spanFor(period, input.from, input.to, orders, pickups, now);
  const current = periodFigures(orders, pickups, payments, range.from, range.to, withMargin);

  let comparison = null;
  if (period !== 'all') {
    const earlier = previousRange(period, range.from, range.to);
    const before = periodFigures(orders, pickups, payments, earlier.from, earlier.to, false).summary;
    comparison = {
      ...earlier,
      spent: before.spent,
      changes: {
        spent: pctChange(current.summary.spent, before.spent),
        purchases: pctChange(current.summary.purchases, before.purchases),
        units: pctChange(current.summary.units, before.units),
        averagePurchase: pctChange(current.summary.averagePurchase, before.averagePurchase),
      },
    };
  }

  const auto = autoGrouping(range.from, range.to);
  // Hour-by-hour means nothing for one person, and over their whole history a single day is still shown as a day.
  const grouping: Grouping = auto === 'hour' ? 'day' : auto;
  const bars = buckets(range.from, range.to, grouping).map((b) => ({ ...b, revenue: 0, sales: 0, units: 0 }));
  const byKey = new Map(bars.map((b) => [b.key, b]));
  for (const p of current.purchases) {
    const bar = byKey.get(bucketKey(p.at, grouping));
    if (!bar) continue;
    bar.revenue = round2(bar.revenue + p.total);
    bar.sales += 1;
    bar.units += sum(p.lines, (l) => l.quantity);
  }

  const history = [
    ...current.orders.map((o) => ({
      kind: 'ORDER' as const, id: o.id, number: o.number, status: o.status, channel: o.channel, storeName: o.storeName, at: o.at,
      total: o.total, amountPaid: o.amountPaid, closeReason: o.closeReason, linkedByPhone: o.linkedByPhone, purchase: isPurchase(o), lines: o.lines,
    })),
    ...current.pickups.map((p) => ({
      kind: 'PICKUP' as const, id: p.consignmentId, number: p.reference, status: 'SOLD', channel: 'CONSIGNMENT', storeName: p.storeName, at: p.at,
      total: p.total, amountPaid: null, closeReason: null, linkedByPhone: false, purchase: true, lines: p.lines,
    })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());

  // The cost price never leaves the server on a line: profit is given only as the one total, to those allowed to see it.
  const strip = (lines: BoughtLine[]) => lines.map(({ unitCost: _cost, ...line }) => line);
  return {
    today: localDateKey(now),
    period,
    range,
    grouping,
    summary: current.summary,
    comparison,
    series: bars,
    items: items(current.purchases),
    history: history.slice(0, input.historyLimit ?? 200).map((h) => ({ ...h, lines: strip(h.lines) })),
    historyTotal: history.length,
    lifetime: lifetime(orders, pickups, payments, input.balances, now),
    linkedByPhone: orders.filter((o) => o.linkedByPhone).length,
  };
}
