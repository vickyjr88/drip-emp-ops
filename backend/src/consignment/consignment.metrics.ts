/**
 * What a pickup is worth and how it turned out, worked out apart from the database so every figure on the screens can be tested.
 *
 * A pickup is a loan, not a sale. The money from one lives on the ORDERS made when the reseller reports a sale; `soldValue` and
 * `amountPaid` on the pickup itself only hold what was recorded that way before sales became orders. Both are added up here, once.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;
const sum = <T>(rows: T[], of: (row: T) => number) => rows.reduce((n, row) => n + of(row), 0);

export type PairCounts = { quantityOut: number; quantitySold: number; quantityReturned: number };
/** placedAt is when the sale was made, which is when the debt for it starts to age. */
export type OrderMoney = { status: string; total: number; amountPaid: number; placedAt?: Date };
export type PickupMoney = { soldValue: number; amountPaid: number; orders: OrderMoney[] };

export const heldOn = (line: PairCounts) => line.quantityOut - line.quantitySold - line.quantityReturned;

const isLive = (order: OrderMoney) => order.status !== 'CANCELLED' && order.status !== 'REFUNDED';

/** What has been sold from one pickup, what has come in for it and what is still owed. */
export function pickupMoney(pickup: PickupMoney) {
  const live = pickup.orders.filter(isLive);
  const sold = round2(pickup.soldValue + sum(live, (o) => o.total));
  const paid = round2(pickup.amountPaid + sum(live, (o) => o.amountPaid));
  // An overpaid order is not netted off another that is owing: each is its own debt.
  const owed = round2(Math.max(0, pickup.soldValue - pickup.amountPaid) + sum(live, (o) => Math.max(0, o.total - o.amountPaid)));
  return { sold, paid, owed };
}

/** How old unpaid money is, counted from the sale. */
export const AGING_BUCKETS = [
  { key: '0-7', label: 'Up to a week', maxDays: 7 },
  { key: '8-30', label: '8 to 30 days', maxDays: 30 },
  { key: '31-60', label: '31 to 60 days', maxDays: 60 },
  { key: '60+', label: 'Over 60 days', maxDays: Infinity },
] as const;

/** Each unpaid debt on a pickup, with the day it started. A legacy sale recorded on the pickup itself dates from when it closed. */
export function debtsOf(pickup: PickupMoney & { issuedAt: Date; closedAt: Date | null }) {
  const debts: Array<{ amount: number; since: Date }> = [];
  const legacy = round2(pickup.soldValue - pickup.amountPaid);
  if (legacy > 0) debts.push({ amount: legacy, since: pickup.closedAt ?? pickup.issuedAt });
  for (const o of pickup.orders.filter(isLive)) {
    const owing = round2(o.total - o.amountPaid);
    if (owing > 0) debts.push({ amount: owing, since: o.placedAt ?? pickup.closedAt ?? pickup.issuedAt });
  }
  return debts;
}

const ageInDays = (since: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - since.getTime()) / 86_400_000));

/** What is owed, split by how long it has been owed. Every bucket is listed, empty or not, so the screen keeps its shape. */
export function aging(pickups: Array<PickupMoney & { issuedAt: Date; closedAt: Date | null }>, now: Date) {
  const rows = AGING_BUCKETS.map((b) => ({ key: b.key, label: b.label, amount: 0, debts: 0 }));
  for (const debt of pickups.flatMap(debtsOf)) {
    const days = ageInDays(debt.since, now);
    const i = AGING_BUCKETS.findIndex((b) => days <= b.maxDays);
    rows[i].amount = round2(rows[i].amount + debt.amount);
    rows[i].debts += 1;
  }
  return rows;
}

export type PickupFact = PickupMoney & {
  id: string; status: string; issuedAt: Date; closedAt: Date | null; dueDate: Date | null;
  customer: { id: string; name: string; code: string | null; priceTier: string; phone: string };
  lines: Array<PairCounts & { unitPrice: number; productId: string; name: string; imageUrl: string | null }>;
};

export function figures(pickups: PickupFact[], now: Date) {
  const lines = pickups.flatMap((p) => p.lines.map((l) => ({ ...l, writtenOff: p.status === 'WRITTEN_OFF' })));
  // Pairs written off are neither back nor sold: they left the reseller's hands as a loss.
  const lost = sum(lines.filter((l) => l.writtenOff), heldOn);
  const out = sum(pickups.filter((p) => p.status === 'OPEN').flatMap((p) => p.lines), heldOn);
  const sold = sum(lines, (l) => l.quantitySold);
  const returned = sum(lines, (l) => l.quantityReturned);
  const decided = sold + returned + lost;
  const money = pickups.map(pickupMoney);
  const open = pickups.filter((p) => p.status === 'OPEN');
  const closed = pickups.filter((p) => p.closedAt);
  return {
    pickups: pickups.length,
    openPickups: open.length,
    notSoldPickups: pickups.filter((p) => p.status === 'CANCELLED').length,
    pairsTaken: sum(lines, (l) => l.quantityOut),
    pairsSold: sold,
    pairsReturned: returned,
    pairsLost: lost,
    pairsOut: out,
    /** Of the pairs whose fate is known, how many sold. Null until one is known. */
    sellThrough: decided ? sold / decided : null,
    valueTaken: round2(sum(lines, (l) => l.unitPrice * l.quantityOut)),
    valueOut: round2(sum(open.flatMap((p) => p.lines), (l) => l.unitPrice * heldOn(l))),
    valueReturned: round2(sum(lines, (l) => l.unitPrice * l.quantityReturned)),
    valueWrittenOff: round2(sum(lines.filter((l) => l.writtenOff), (l) => l.unitPrice * heldOn(l))),
    valueSold: round2(sum(money, (m) => m.sold)),
    collected: round2(sum(money, (m) => m.paid)),
    owed: round2(sum(money, (m) => m.owed)),
    /** Owed for what sold plus the goods still out: what they would hand over if nothing more came back. */
    exposure: round2(sum(money, (m) => m.owed) + sum(open.flatMap((p) => p.lines), (l) => l.unitPrice * heldOn(l))),
    /** Days since the oldest sale still unpaid; null when nothing is owed. */
    oldestUnpaidDays: (() => {
      const since = pickups.flatMap(debtsOf).map((d) => d.since.getTime());
      return since.length ? ageInDays(new Date(Math.min(...since)), now) : null;
    })(),
    overdue: open.filter((p) => p.dueDate && p.dueDate.getTime() < now.getTime()).length,
    averageDaysToClose: closed.length
      ? Math.round((sum(closed, (p) => p.closedAt!.getTime() - p.issuedAt.getTime()) / closed.length / 86_400_000) * 10) / 10
      : null,
  };
}

/** One row per reseller, biggest balance first: owed for sales, then goods still out, then sales. */
export function byReseller(pickups: PickupFact[], now: Date) {
  const groups = new Map<string, PickupFact[]>();
  for (const p of pickups) groups.set(p.customer.id, [...(groups.get(p.customer.id) ?? []), p]);
  return [...groups.values()]
    .map((rows) => ({
      ...rows[0].customer,
      lastPickupAt: new Date(Math.max(...rows.map((r) => r.issuedAt.getTime()))),
      ...figures(rows, now),
    }))
    .sort((a, b) => b.owed - a.owed || b.valueOut - a.valueOut || b.valueSold - a.valueSold || a.name.localeCompare(b.name));
}

/** Which shoes are taken out to be shown, and whether they come back. */
export function byProduct(pickups: PickupFact[], limit = 10) {
  const rows = new Map<string, { productId: string; name: string; imageUrl: string | null; taken: number; sold: number; returned: number; out: number }>();
  for (const p of pickups) {
    for (const l of p.lines) {
      const row = rows.get(l.productId) ?? { productId: l.productId, name: l.name, imageUrl: l.imageUrl, taken: 0, sold: 0, returned: 0, out: 0 };
      row.taken += l.quantityOut;
      row.sold += l.quantitySold;
      row.returned += l.quantityReturned;
      if (p.status === 'OPEN') row.out += heldOn(l);
      rows.set(l.productId, row);
    }
  }
  return [...rows.values()].sort((a, b) => b.taken - a.taken || b.sold - a.sold || a.name.localeCompare(b.name)).slice(0, limit);
}
