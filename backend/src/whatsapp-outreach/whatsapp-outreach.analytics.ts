/**
 * The arithmetic behind the outreach dashboard, kept free of the database so it can be tested on plain rows.
 *
 * Every figure is read from what is already recorded:
 *  - WhatsappOutreach: one row per attempt, with Meta's latest delivery report (sent, delivered, read, failed).
 *  - WhatsappContact: when each number last wrote to the shop and whether it replied STOP, which is how a reply or an opt-out
 *    after a message is told apart. Only the latest message is stored, so "wrote back" means "wrote at least once after".
 *  - Order: orders placed by a number that was messaged, within ATTRIBUTION_DAYS of the first message it got, and for an offer
 *    every order that used the code, split by whether the buyer had been sent it.
 *
 * People are matched on the last nine digits of the phone number, the same key the trade-number rule uses, so 0712..., +254712...
 * and 254712... are one person.
 */

export const ATTRIBUTION_DAYS = 7;
const DAY_MS = 86_400_000;
const EAT_MS = 3 * 3_600_000;

export type AnalyticsMessage = {
  id: string;
  phone: string;
  kind: string;
  status: string;
  delivery: string | null;
  error: string | null;
  deliveryError: string | null;
  triggeredBy: string;
  messageId: string | null;
  createdAt: Date;
};
export type AnalyticsContact = { phone: string; lastMessageAt: Date; unsubscribedReason: string | null; unsubscribedAt: Date | null };
export type AnalyticsOrder = {
  id: string;
  orderNumber: string;
  total: number;
  voucherCode: string | null;
  voucherDiscount: number;
  phone: string | null;
  name: string | null;
  channel: string;
  placedAt: Date;
};

export type Funnel = {
  attempted: number;
  /** Meta accepted the message. */
  accepted: number;
  /** Accepted with no report yet, or only "sent" (reached WhatsApp's servers). */
  pending: number;
  delivered: number;
  read: number;
  /** Refused by the API, or accepted and later reported undeliverable. */
  failed: number;
  /** Distinct people (by number) who were accepted a message. */
  people: number;
  repliedAfter: number;
  stoppedAfter: number;
  orders: number;
  buyers: number;
  revenue: number;
};

export type DayRow = { day: string; delivered: number; read: number; pending: number; failed: number };
export type AttributedOrder = { id: string; orderNumber: string; total: number; name: string | null; channel: string; placedAt: string; voucher: boolean; hoursAfterMessage: number };

export const phoneKey = (phone: string | null | undefined): string | null => {
  const digits = String(phone ?? '').replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : null;
};

/** yyyy-mm-dd in Nairobi. */
export const nairobiDay = (at: Date): string => new Date(at.getTime() + EAT_MS).toISOString().slice(0, 10);

const isDelivered = (m: AnalyticsMessage) => m.status === 'SENT' && (m.delivery === 'delivered' || m.delivery === 'read');
const isFailed = (m: AnalyticsMessage) => m.status !== 'SENT' || m.delivery === 'failed';

/** When each person was first accepted a message in `rows`. */
function firstSends(rows: AnalyticsMessage[]): Map<string, Date> {
  const first = new Map<string, Date>();
  for (const m of rows) {
    if (m.status !== 'SENT') continue;
    const key = phoneKey(m.phone);
    if (!key) continue;
    const seen = first.get(key);
    if (!seen || m.createdAt < seen) first.set(key, m.createdAt);
  }
  return first;
}

/** Orders by people in `first`, placed after their first message and within the attribution window. */
export function attributedOrders(first: Map<string, Date>, orders: AnalyticsOrder[], days = ATTRIBUTION_DAYS) {
  const out: Array<AnalyticsOrder & { hoursAfterMessage: number }> = [];
  for (const o of orders) {
    const key = phoneKey(o.phone);
    const sentAt = key ? first.get(key) : undefined;
    if (!sentAt) continue;
    const gap = o.placedAt.getTime() - sentAt.getTime();
    if (gap < 0 || gap > days * DAY_MS) continue;
    out.push({ ...o, hoursAfterMessage: Math.round(gap / 3_600_000) });
  }
  return out;
}

export function funnel(rows: AnalyticsMessage[], contacts: AnalyticsContact[], orders: AnalyticsOrder[]): Funnel {
  const first = firstSends(rows);
  let repliedAfter = 0;
  let stoppedAfter = 0;
  for (const c of contacts) {
    const key = phoneKey(c.phone);
    const sentAt = key ? first.get(key) : undefined;
    if (!sentAt) continue;
    if (c.unsubscribedReason === 'STOP' && c.unsubscribedAt && c.unsubscribedAt >= sentAt) stoppedAfter += 1;
    else if (c.lastMessageAt > sentAt) repliedAfter += 1;
  }
  const bought = attributedOrders(first, orders);
  const accepted = rows.filter((m) => m.status === 'SENT');
  return {
    attempted: rows.length,
    accepted: accepted.length,
    pending: accepted.filter((m) => !m.delivery || m.delivery === 'sent').length,
    delivered: rows.filter(isDelivered).length,
    read: rows.filter((m) => m.status === 'SENT' && m.delivery === 'read').length,
    failed: rows.filter(isFailed).length,
    people: first.size,
    repliedAfter,
    stoppedAfter,
    orders: bought.length,
    buyers: new Set(bought.map((o) => phoneKey(o.phone))).size,
    revenue: Math.round(bought.reduce((sum, o) => sum + o.total, 0)),
  };
}

/** One row per Nairobi day from `from` to `to`, days with nothing included so the chart's gaps are real. */
export function byDay(rows: AnalyticsMessage[], from: Date, to: Date): DayRow[] {
  const days = new Map<string, DayRow>();
  const start = new Date(`${nairobiDay(from)}T00:00:00Z`);
  const end = new Date(`${nairobiDay(to)}T00:00:00Z`);
  for (let t = start.getTime(); t <= end.getTime() && days.size < 400; t += DAY_MS) {
    const day = new Date(t).toISOString().slice(0, 10);
    days.set(day, { day, delivered: 0, read: 0, pending: 0, failed: 0 });
  }
  for (const m of rows) {
    const row = days.get(nairobiDay(m.createdAt));
    if (!row) continue;
    if (isFailed(m)) row.failed += 1;
    else if (m.delivery === 'read') row.read += 1;
    else if (m.delivery === 'delivered') row.delivered += 1;
    else row.pending += 1;
  }
  return [...days.values()];
}

/**
 * Why messages did not arrive, most common first. Meta's wording is kept (it is what support and the docs search on), with the
 * error code that leads some of them; numbers inside a reason are not phone numbers, but a reason is cut to a sensible length.
 */
export function failureReasons(rows: AnalyticsMessage[], top = 8): Array<{ reason: string; count: number }> {
  const counts = new Map<string, number>();
  for (const m of rows) {
    if (!isFailed(m)) continue;
    const reason = (m.status !== 'SENT' ? m.error : m.deliveryError) || m.error || m.deliveryError || 'No reason given';
    const clean = reason.replace(/\s+/g, ' ').trim().slice(0, 140);
    counts.set(clean, (counts.get(clean) ?? 0) + 1);
  }
  return [...counts.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, top);
}

/** Middle value of how long a read message took to be read, in minutes; null when nothing was read. */
export function medianMinutesToRead(rows: AnalyticsMessage[], readAt: Map<string, Date>): number | null {
  const gaps = rows
    .filter((m) => m.messageId && readAt.has(m.messageId))
    .map((m) => (readAt.get(m.messageId as string)!.getTime() - m.createdAt.getTime()) / 60_000)
    .filter((g) => g >= 0)
    .sort((a, b) => a - b);
  if (!gaps.length) return null;
  const mid = Math.floor(gaps.length / 2);
  return Math.round(gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2);
}

/**
 * Every order that used an offer's code in the period, and which of them came from someone who had been sent the offer before
 * ordering. The rest used the code some other way: the website banner, the till, or a shared message.
 */
export function voucherUse(code: string, rows: AnalyticsMessage[], orders: AnalyticsOrder[]) {
  const first = firstSends(rows);
  const used = orders.filter((o) => (o.voucherCode ?? '').toUpperCase() === code.toUpperCase());
  const fromMessage = used.filter((o) => {
    const key = phoneKey(o.phone);
    const sentAt = key ? first.get(key) : undefined;
    return Boolean(sentAt && o.placedAt >= sentAt);
  });
  const sum = (list: AnalyticsOrder[], pick: (o: AnalyticsOrder) => number) => Math.round(list.reduce((s, o) => s + pick(o), 0));
  const channels = new Map<string, number>();
  for (const o of used) channels.set(o.channel, (channels.get(o.channel) ?? 0) + 1);
  return {
    code,
    orders: used.length,
    revenue: sum(used, (o) => o.total),
    discountGiven: sum(used, (o) => o.voucherDiscount),
    fromMessage: fromMessage.length,
    fromMessageRevenue: sum(fromMessage, (o) => o.total),
    byChannel: [...channels.entries()].map(([channel, count]) => ({ channel, count })).sort((a, b) => b.count - a.count),
  };
}

/** Who started the sends: a member of staff (by email) or one of the automatic senders. */
export function bySender(rows: AnalyticsMessage[]): Array<{ sender: string; accepted: number }> {
  const counts = new Map<string, number>();
  for (const m of rows) if (m.status === 'SENT') counts.set(m.triggeredBy, (counts.get(m.triggeredBy) ?? 0) + 1);
  return [...counts.entries()].map(([sender, accepted]) => ({ sender, accepted })).sort((a, b) => b.accepted - a.accepted);
}

/** The orders the dashboard lists: most recent first, with whether the code was used. */
export function recentAttributed(rows: AnalyticsMessage[], orders: AnalyticsOrder[], code: string | null, limit = 20): AttributedOrder[] {
  return attributedOrders(firstSends(rows), orders)
    .sort((a, b) => b.placedAt.getTime() - a.placedAt.getTime())
    .slice(0, limit)
    .map((o) => ({
      id: o.id, orderNumber: o.orderNumber, total: Math.round(o.total), name: o.name, channel: o.channel, placedAt: o.placedAt.toISOString(),
      voucher: Boolean(code && (o.voucherCode ?? '').toUpperCase() === code.toUpperCase()), hoursAfterMessage: o.hoursAfterMessage,
    }));
}
