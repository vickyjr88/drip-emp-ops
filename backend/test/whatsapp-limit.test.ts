import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countPeople, effectiveLimit, fallbackLimit, followUpReserve, limitFromTier, personKey, remaining, windowStart } from '../src/daily-report/whatsapp-limit';
import { WhatsappLimitService } from '../src/daily-report/whatsapp-limit.service';

test("Meta's tiers map to the number of people allowed per 24 hours", () => {
  assert.equal(limitFromTier('TIER_250'), 250);
  assert.equal(limitFromTier('tier_2k'), 2_000);
  assert.equal(limitFromTier('TIER_10K'), 10_000);
  assert.equal(limitFromTier('TIER_UNLIMITED'), Number.POSITIVE_INFINITY);
  assert.equal(limitFromTier('TIER_SOMETHING_NEW'), null);
  assert.equal(limitFromTier(null), null);
});

test('without Meta the fallback is 250 unless set, and the shop ceiling only ever lowers the limit', () => {
  assert.equal(fallbackLimit({}), 250);
  assert.equal(fallbackLimit({ WHATSAPP_MESSAGING_LIMIT: '2000' }), 2_000);
  assert.equal(fallbackLimit({ WHATSAPP_MESSAGING_LIMIT: 'abc' }), 250);
  assert.deepEqual(effectiveLimit('TIER_250', {}), { limit: 250, tier: 'TIER_250', source: 'meta', override: null });
  assert.deepEqual(effectiveLimit(null, {}), { limit: 250, tier: null, source: 'fallback', override: null });
  assert.equal(effectiveLimit('TIER_2K', { WHATSAPP_DAILY_SEND_CAP: '200' }).limit, 200);
  assert.equal(effectiveLimit('TIER_250', { WHATSAPP_DAILY_SEND_CAP: '5000' }).limit, 250);
  assert.equal(effectiveLimit('TIER_UNLIMITED', {}).limit, Number.POSITIVE_INFINITY);
});

test('one person is one person however the number was written', () => {
  assert.equal(personKey('0722 000 001'), '722000001');
  assert.equal(personKey('+254722000001'), '722000001');
  assert.equal(personKey('722000001'), '722000001');
  assert.equal(personKey('447700900123'), '447700900123');
  assert.equal(personKey('12'), null);
  assert.equal(countPeople(['0722000001', '254722000001', '+254 722 000 002', null, '']), 2);
});

test('remaining keeps a reserve back and never goes below zero', () => {
  assert.equal(remaining(250, 165), 85);
  assert.equal(remaining(250, 165, 40), 45);
  assert.equal(remaining(250, 240, 40), 0);
  assert.equal(remaining(Number.POSITIVE_INFINITY, 10_000, 40), Number.POSITIVE_INFINITY);
  assert.equal(followUpReserve({}), 40);
  assert.equal(followUpReserve({ LEAD_FOLLOWUP_RESERVE: '10' }), 10);
  assert.equal(followUpReserve({ LEAD_FOLLOWUP_ENABLED: 'false' }), 0);
});

test('the window is the 24 hours before now, not the Nairobi calendar day', () => {
  // 08:00 Nairobi on 2 January: a message at 21:00 Nairobi on 1 January is still inside Meta's window.
  const now = new Date('2027-01-02T05:00:00Z');
  assert.equal(windowStart(now).toISOString(), '2027-01-01T05:00:00.000Z');
});

function fakePrisma(rows: { outreach?: { phone: string; at: string }[]; reports?: { recipient: string; at: string }[]; alerts?: { results: any; at: string }[] }) {
  const inWindow = (at: string, where: any) => new Date(at) > where.createdAt.gt && new Date(at) <= where.createdAt.lte;
  return {
    whatsappOutreach: { findMany: async ({ where }: any) => (rows.outreach ?? []).filter((r) => inWindow(r.at, where)).map((r) => ({ phone: r.phone })) },
    dailyReportRun: { findMany: async ({ where }: any) => (rows.reports ?? []).filter((r) => inWindow(r.at, where)).map((r) => ({ recipient: r.recipient })) },
    adminAlert: { findMany: async ({ where }: any) => (rows.alerts ?? []).filter((r) => inWindow(r.at, where)).map((r) => ({ results: r.results })) },
  } as any;
}

test('used counts different people across every template sender in the rolling 24 hours', async () => {
  const now = new Date('2027-01-01T14:40:00Z');
  const prisma = fakePrisma({
    outreach: [
      { phone: '254722000001', at: '2027-01-01T10:00:00Z' },
      { phone: '0722000001', at: '2027-01-01T11:00:00Z' }, // the same person again
      { phone: '254722000002', at: '2026-12-31T15:00:00Z' }, // 23h40m ago: inside
      { phone: '254722000003', at: '2026-12-31T14:00:00Z' }, // 24h40m ago: outside
    ],
    reports: [{ recipient: '254733000000', at: '2027-01-01T04:00:00Z' }],
    alerts: [
      { at: '2027-01-01T09:00:00Z', results: { whatsapp: [{ to: '254733000000', status: 'SENT', how: 'TEMPLATE' }, { to: '254744000000', status: 'SENT', how: 'TEXT' }, { to: '254755000000', status: 'FAILED', how: 'TEMPLATE' }] } },
      { at: '2027-01-01T09:30:00Z', results: {} },
    ],
  });
  const service = new WhatsappLimitService(prisma);
  // 722000001, 722000002 and the owner 733000000 (report and alert); a plain text or a failed alert is not a template send.
  assert.equal(await service.used(now), 3);
});

test("the limit comes from Meta, is cached for an hour, and falls back to 250 when Meta cannot be asked", async () => {
  const prev = { cap: process.env.WHATSAPP_DAILY_SEND_CAP, lim: process.env.WHATSAPP_MESSAGING_LIMIT };
  delete process.env.WHATSAPP_DAILY_SEND_CAP;
  delete process.env.WHATSAPP_MESSAGING_LIMIT;
  try {
    let asked = 0;
    let tier: string | null = 'TIER_250';
    const whatsapp: any = { messagingLimitTier: async () => { asked += 1; return tier; } };
    const service = new WhatsappLimitService(fakePrisma({}), whatsapp);
    const t0 = new Date('2027-01-01T12:00:00Z');
    assert.deepEqual(await service.limit(t0), { limit: 250, tier: 'TIER_250', source: 'meta', override: null });
    tier = 'TIER_2K';
    assert.equal((await service.limit(new Date(t0.getTime() + 30 * 60_000))).limit, 250, 'still cached after 30 minutes');
    assert.equal((await service.limit(new Date(t0.getTime() + 61 * 60_000))).limit, 2_000, 'asked again after an hour');
    assert.equal(asked, 2);

    tier = null; // Meta refused or was unreachable
    const failing = new WhatsappLimitService(fakePrisma({}), whatsapp);
    assert.deepEqual(await failing.limit(t0), { limit: 250, tier: null, source: 'fallback', override: null });
    tier = 'TIER_2K';
    assert.equal((await failing.limit(new Date(t0.getTime() + 2 * 60_000))).limit, 250, 'a failed read is not retried at once');
    assert.equal((await failing.limit(new Date(t0.getTime() + 6 * 60_000))).limit, 2_000, 'but is retried after five minutes');

    assert.equal((await new WhatsappLimitService(fakePrisma({})).limit(t0)).limit, 250, 'no WhatsApp service at all: the fallback');
  } finally {
    if (prev.cap !== undefined) process.env.WHATSAPP_DAILY_SEND_CAP = prev.cap;
    if (prev.lim !== undefined) process.env.WHATSAPP_MESSAGING_LIMIT = prev.lim;
  }
});

test("status: 165 people used of 250 leaves 85 for follow-ups and 45 for marketing", async () => {
  delete process.env.WHATSAPP_DAILY_SEND_CAP;
  const now = new Date('2027-01-01T14:40:00Z');
  const outreach = Array.from({ length: 165 }, (_, i) => ({ phone: `2547220${String(i).padStart(5, '0')}`, at: '2027-01-01T12:00:00Z' }));
  const service = new WhatsappLimitService(fakePrisma({ outreach }), { messagingLimitTier: async () => 'TIER_250' } as any);
  const all = await service.status(now);
  assert.equal(all.limit, 250);
  assert.equal(all.used, 165);
  assert.equal(all.remaining, 85);
  assert.equal(await service.allowance(now, 40), 45);
});
