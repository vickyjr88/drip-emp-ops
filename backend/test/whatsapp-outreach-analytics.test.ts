import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type AnalyticsContact, type AnalyticsMessage, type AnalyticsOrder,
  attributedOrders, byDay, failureReasons, funnel, medianMinutesToRead, nairobiDay, phoneKey, voucherUse,
} from '../src/whatsapp-outreach/whatsapp-outreach.analytics';

const at = (iso: string) => new Date(iso);
let n = 0;
const msg = (over: Partial<AnalyticsMessage>): AnalyticsMessage => ({
  id: `m${++n}`, phone: '254712000001', kind: 'JAMHURI', status: 'SENT', delivery: null, error: null, deliveryError: null,
  triggeredBy: 'staff@shop', messageId: `wamid.${n}`, createdAt: at('2026-12-12T07:00:00Z'), ...over,
});
const order = (over: Partial<AnalyticsOrder>): AnalyticsOrder => ({
  id: `o${++n}`, orderNumber: `DE-${n}`, total: 3000, voucherCode: null, voucherDiscount: 0, phone: null, name: null, channel: 'WEB',
  placedAt: at('2026-12-12T10:00:00Z'), ...over,
});

test('one person is one number however it is written', () => {
  assert.equal(phoneKey('0712 000 001'), '712000001');
  assert.equal(phoneKey('+254712000001'), '712000001');
  assert.equal(phoneKey('254712000001'), '712000001');
  assert.equal(phoneKey('12345'), null);
  assert.equal(phoneKey(null), null);
});

test('the funnel counts delivery reports, failures and distinct people', () => {
  const rows = [
    msg({ phone: '254712000001', delivery: 'read' }),
    msg({ phone: '254712000002', delivery: 'delivered' }),
    msg({ phone: '254712000003', delivery: 'sent' }),
    msg({ phone: '254712000004', delivery: 'failed', deliveryError: '131049: Not delivered to maintain healthy ecosystem' }),
    msg({ phone: '254712000005', status: 'FAILED', error: 'Template not approved', messageId: null }),
    // The same person a second time does not add a person.
    msg({ phone: '0712000001', delivery: 'read', createdAt: at('2026-12-12T09:00:00Z') }),
  ];
  const f = funnel(rows, [], []);
  assert.equal(f.attempted, 6);
  assert.equal(f.accepted, 5);
  assert.equal(f.delivered, 3);
  assert.equal(f.read, 2);
  assert.equal(f.pending, 1);
  assert.equal(f.failed, 2);
  assert.equal(f.people, 4);
});

test('a reply or a STOP counts only when it came after the first message', () => {
  const rows = [msg({ phone: '254712000001' }), msg({ phone: '254712000002' }), msg({ phone: '254712000003' })];
  const contacts: AnalyticsContact[] = [
    { phone: '254712000001', lastMessageAt: at('2026-12-12T08:00:00Z'), unsubscribedReason: null, unsubscribedAt: null },
    { phone: '254712000002', lastMessageAt: at('2026-12-12T08:30:00Z'), unsubscribedReason: 'STOP', unsubscribedAt: at('2026-12-12T08:30:00Z') },
    // Wrote before the message: neither.
    { phone: '254712000003', lastMessageAt: at('2026-12-11T08:00:00Z'), unsubscribedReason: null, unsubscribedAt: null },
    // Never messaged.
    { phone: '254799999999', lastMessageAt: at('2026-12-12T08:00:00Z'), unsubscribedReason: null, unsubscribedAt: null },
  ];
  const f = funnel(rows, contacts, []);
  assert.equal(f.repliedAfter, 1);
  assert.equal(f.stoppedAfter, 1);
});

test('orders count when placed by someone messaged, after the message and inside the window', () => {
  const rows = [msg({ phone: '254712000001' }), msg({ phone: '254712000002', status: 'FAILED' })];
  const orders = [
    order({ phone: '0712000001', total: 4500 }),
    order({ phone: '0712000001', placedAt: at('2026-12-11T10:00:00Z') }), // before the message
    order({ phone: '0712000001', placedAt: at('2026-12-25T10:00:00Z') }), // after the window
    order({ phone: '0712000002' }), // the message to them failed
    order({ phone: null }),
  ];
  const f = funnel(rows, [], orders);
  assert.equal(f.orders, 1);
  assert.equal(f.buyers, 1);
  assert.equal(f.revenue, 4500);
  const first = new Map([['712000001', at('2026-12-12T07:00:00Z')]]);
  assert.equal(attributedOrders(first, orders)[0].hoursAfterMessage, 3);
});

test('code orders are split by whether the buyer had been sent the offer', () => {
  const rows = [msg({ phone: '254712000001' })];
  const orders = [
    order({ phone: '0712000001', voucherCode: 'JAMHURI500', voucherDiscount: 500, total: 2500 }),
    order({ phone: '0722000000', voucherCode: 'jamhuri500', voucherDiscount: 500, total: 3500, channel: 'IN_STORE' }),
    order({ phone: '0712000001', total: 9999 }), // no code
  ];
  const v = voucherUse('JAMHURI500', rows, orders);
  assert.equal(v.orders, 2);
  assert.equal(v.revenue, 6000);
  assert.equal(v.discountGiven, 1000);
  assert.equal(v.fromMessage, 1);
  assert.equal(v.fromMessageRevenue, 2500);
  assert.deepEqual(v.byChannel.map((c) => c.channel).sort(), ['IN_STORE', 'WEB']);
});

test('days are Nairobi days, every day in the range is present, and each message lands in one bucket', () => {
  assert.equal(nairobiDay(at('2026-12-12T22:30:00Z')), '2026-12-13');
  const rows = [
    msg({ delivery: 'read', createdAt: at('2026-12-12T07:00:00Z') }),
    msg({ delivery: 'delivered', createdAt: at('2026-12-12T08:00:00Z') }),
    msg({ status: 'FAILED', createdAt: at('2026-12-14T08:00:00Z') }),
    msg({ delivery: null, createdAt: at('2026-12-14T09:00:00Z') }),
  ];
  const days = byDay(rows, at('2026-12-12T00:00:00Z'), at('2026-12-14T12:00:00Z'));
  assert.deepEqual(days.map((d) => d.day), ['2026-12-12', '2026-12-13', '2026-12-14']);
  assert.deepEqual(days[0], { day: '2026-12-12', delivered: 1, read: 1, pending: 0, failed: 0 });
  assert.deepEqual(days[1], { day: '2026-12-13', delivered: 0, read: 0, pending: 0, failed: 0 });
  assert.deepEqual(days[2], { day: '2026-12-14', delivered: 0, read: 0, pending: 1, failed: 1 });
});

test('failure reasons are grouped, most common first', () => {
  const rows = [
    msg({ delivery: 'failed', deliveryError: '131026: Message undeliverable' }),
    msg({ delivery: 'failed', deliveryError: '131026: Message undeliverable' }),
    msg({ status: 'FAILED', error: 'Template not approved' }),
    msg({ delivery: 'read' }),
  ];
  assert.deepEqual(failureReasons(rows), [
    { reason: '131026: Message undeliverable', count: 2 },
    { reason: 'Template not approved', count: 1 },
  ]);
});

test('time to read is the median of the read reports', () => {
  const rows = [msg({ messageId: 'a' }), msg({ messageId: 'b' }), msg({ messageId: 'c' }), msg({ messageId: 'd' })];
  const sent = rows[0].createdAt.getTime();
  const readAt = new Map([
    ['a', new Date(sent + 5 * 60_000)],
    ['b', new Date(sent + 15 * 60_000)],
    ['c', new Date(sent + 120 * 60_000)],
  ]);
  assert.equal(medianMinutesToRead(rows, readAt), 15);
  assert.equal(medianMinutesToRead(rows, new Map()), null);
});
