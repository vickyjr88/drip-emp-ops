/**
 * What a pickup is worth and how it turned out, worked out apart from the database so every figure on the screens can be tested.
 *
 * A pickup is a loan, not a sale. The money from one lives on the ORDERS made when the reseller reports a sale; `soldValue` and
 * `amountPaid` on the pickup itself only hold what was recorded that way before sales became orders. Both are added up here, once.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;
const sum = <T>(rows: T[], of: (row: T) => number) => rows.reduce((n, row) => n + of(row), 0);

export type PairCounts = { quantityOut: number; quantitySold: number; quantityReturned: number };
export type OrderMoney = { status: string; total: number; amountPaid: number };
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
    valueSold: round2(sum(money, (m) => m.sold)),
    collected: round2(sum(money, (m) => m.paid)),
    owed: round2(sum(money, (m) => m.owed)),
    overdue: open.filter((p) => p.dueDate && p.dueDate.getTime() < now.getTime()).length,
    averageDaysToClose: closed.length
      ? Math.round((sum(closed, (p) => p.closedAt!.getTime() - p.issuedAt.getTime()) / closed.length / 86_400_000) * 10) / 10
      : null,
  };
}

/** One row per reseller, those who sell the most first. */
export function byReseller(pickups: PickupFact[], now: Date) {
  const groups = new Map<string, PickupFact[]>();
  for (const p of pickups) groups.set(p.customer.id, [...(groups.get(p.customer.id) ?? []), p]);
  return [...groups.values()]
    .map((rows) => ({
      ...rows[0].customer,
      lastPickupAt: new Date(Math.max(...rows.map((r) => r.issuedAt.getTime()))),
      ...figures(rows, now),
    }))
    .sort((a, b) => b.valueSold - a.valueSold || b.pairsTaken - a.pairsTaken || a.name.localeCompare(b.name));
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
