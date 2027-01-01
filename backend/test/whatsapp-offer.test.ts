import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OFFER_VOUCHER, isCampaign, templateFor, templateParams } from '../src/whatsapp-outreach/whatsapp-outreach.kinds';
import { WhatsAppOutreachService } from '../src/whatsapp-outreach/whatsapp-outreach.service';

// 10:00 Nairobi on Saturday 12 December 2026; the voucher ends at 23:59:59 Nairobi on Monday 14 December.
const MORNING = new Date('2026-12-12T07:00:00Z');
const NIGHT = new Date('2026-12-12T18:30:00Z'); // 21:30 Nairobi
const AFTER_OFFER = new Date('2026-12-15T07:00:00Z');
const VOUCHER = { isActive: true, startsAt: null, endsAt: new Date('2026-12-14T20:59:59.999Z') };

type Contact = { id: string; phone: string; name: string | null; subscribed: boolean; unsubscribedReason: string | null };

function harness(opts: {
  contacts?: Contact[];
  received?: { phone: string; kind: string }[];
  sentToday?: number;
  voucher?: any;
  trade?: { customers?: string[]; suppliers?: string[] };
  stopped?: string[];
}) {
  const contacts = opts.contacts ?? [];
  const created: any[] = [];
  const calls: { to: string; params: string[]; template?: string }[] = [];
  const prisma: any = {
    voucher: { findUnique: async () => (opts.voucher === undefined ? VOUCHER : opts.voucher) },
    whatsappOutreach: {
      count: async () => opts.sentToday ?? 0,
      findMany: async ({ where }: any) =>
        // The messaging-limit count asks for every accepted send of the last 24 hours (no kind): one different person per send.
        where.kind === undefined && where.status === 'SENT' && where.createdAt
          ? Array.from({ length: opts.sentToday ?? 0 }, (_, i) => ({ phone: `2547990${String(i).padStart(5, '0')}` }))
          : (opts.received ?? []).filter((r) => r.kind === where.kind && (!where.phone?.in || where.phone.in.includes(r.phone))),
      create: async ({ data }: any) => created.push(data),
    },
    whatsappContact: {
      findMany: async ({ where }: any) => contacts.filter((c) => (where.id?.in ? where.id.in.includes(c.id) : c.subscribed)),
      findFirst: async ({ where }: any) => ((opts.stopped ?? []).includes(where.phone) ? { id: 'x' } : null),
    },
    dailyReportRun: { findMany: async () => [] },
    adminAlert: { findMany: async () => [] },
    customer: { findMany: async () => (opts.trade?.customers ?? []).map((phone) => ({ phone })) },
    supplier: { findMany: async () => (opts.trade?.suppliers ?? []).map((phone) => ({ phone })) },
  };
  const whatsapp: any = {
    isConfigured: true,
    normalisePhone: (p: string) => {
      const d = p.replace(/\D/g, '');
      return d.length >= 9 ? (d.length === 12 ? d : `254${d.slice(-9)}`) : null;
    },
    sendTemplate: async (to: string, params: string[], template?: string) => {
      calls.push({ to, params, template });
      return { delivered: true, messageId: `wamid.${to}` };
    },
  };
  const pages: any = { findOne: async () => ({ content: {} }) };
  return { service: new WhatsAppOutreachService(prisma, whatsapp, pages), created, calls };
}

const c = (id: string, phone: string, name: string | null, extra: Partial<Contact> = {}): Contact => ({ id, phone, name, subscribed: true, unsubscribedReason: null, ...extra });

test('the Christmas template takes the first name only and is tied to XMAS300', () => {
  assert.equal(templateFor('CHRISTMAS'), 'drip_christmas_offer');
  assert.deepEqual(templateParams('CHRISTMAS', 'wanjiku muthoni', null), ['Wanjiku']);
  assert.equal(OFFER_VOUCHER.CHRISTMAS, 'XMAS300');
});

test('the Jamhuri template takes the first name only, with no link', () => {
  assert.equal(templateFor('JAMHURI'), 'drip_jamhuri_offer');
  assert.deepEqual(templateParams('JAMHURI', 'wanjiku muthoni', null), ['Wanjiku']);
  assert.deepEqual(templateParams('JAMHURI', null, null), ['there']);
  assert.deepEqual(templateParams('GROUP', 'ann', 'https://x'), ['Ann', 'https://x']);
  assert.deepEqual(templateParams('LOCATION', 'ann', null), []);
});

test('subscribed WhatsApp contacts get the offer with their first name, recorded against the contact', async () => {
  const { service, calls, created } = harness({ contacts: [c('1', '254722111222', 'Ann Wairimu'), c('2', '254733222333', null)] });
  const out = await service.sendToContacts({ kind: 'JAMHURI', contactIds: ['1', '2'], triggeredBy: 'staff@x', now: MORNING });
  assert.equal(out.sent, 2);
  assert.deepEqual(calls.map((x) => [x.to, x.params, x.template]), [
    ['254722111222', ['Ann'], 'drip_jamhuri_offer'],
    ['254733222333', ['there'], 'drip_jamhuri_offer'],
  ]);
  assert.deepEqual(created.map((r) => [r.contactId, r.kind, r.status, r.customerId]), [['1', 'JAMHURI', 'SENT', undefined], ['2', 'JAMHURI', 'SENT', undefined]]);
});

test('STOP, trade numbers and people who already got it are skipped; force only overrides the last', async () => {
  const contacts = [
    c('stop', '254700000001', 'S', { subscribed: false, unsubscribedReason: 'STOP' }),
    c('trade', '254700000002', 'T', { subscribed: false, unsubscribedReason: 'TRADE' }),
    c('reseller', '254700000003', 'R'),
    c('had', '254700000004', 'H'),
    c('new', '254700000005', 'N'),
    c('stoppedLater', '254700000006', 'L'),
  ];
  const opts = { contacts, received: [{ phone: '254700000004', kind: 'JAMHURI' }], trade: { customers: ['0700 000 003'] }, stopped: ['254700000006'] };
  const run = harness(opts);
  const out = await run.service.sendToContacts({ kind: 'JAMHURI', contactIds: contacts.map((x) => x.id), triggeredBy: 's', now: MORNING });
  assert.deepEqual(out.results.map((r) => [r.contactId, r.outcome, r.detail]), [
    ['stop', 'SKIPPED', 'Replied STOP'],
    ['trade', 'SKIPPED', 'Trade contact'],
    ['reseller', 'SKIPPED', 'Trade number (reseller, wholesaler or supplier)'],
    ['had', 'SKIPPED', 'Already sent'],
    ['new', 'SENT', undefined],
    ['stoppedLater', 'SKIPPED', 'Replied STOP'],
  ]);
  const forced = harness(opts);
  const again = await forced.service.sendToContacts({ kind: 'JAMHURI', contactIds: ['stop', 'had'], force: true, triggeredBy: 's', now: MORNING });
  assert.deepEqual(again.results.map((r) => [r.contactId, r.outcome]), [['stop', 'SKIPPED'], ['had', 'SENT']]);
});

test('nothing goes out outside 08:00-20:00 Nairobi, or once the voucher has ended or is switched off', async () => {
  const contacts = [c('1', '254722111222', 'Ann')];
  const night = harness({ contacts });
  await assert.rejects(night.service.sendToContacts({ kind: 'JAMHURI', contactIds: ['1'], triggeredBy: 's', now: NIGHT }), /08:00 and 20:00/);
  const late = harness({ contacts });
  await assert.rejects(late.service.sendToContacts({ kind: 'JAMHURI', contactIds: ['1'], triggeredBy: 's', now: AFTER_OFFER }), /JAMHURI500 offer is not live/);
  const off = harness({ contacts, voucher: { ...VOUCHER, isActive: false } });
  await assert.rejects(off.service.sendToContacts({ kind: 'JAMHURI', contactIds: ['1'], triggeredBy: 's', now: MORNING }), /not live/);
  const missing = harness({ contacts, voucher: null });
  await assert.rejects(missing.service.sendToContacts({ kind: 'JAMHURI', contactIds: ['1'], triggeredBy: 's', now: MORNING }), /not live/);
  for (const h of [night, late, off, missing]) assert.equal(h.calls.length, 0);
});

test('the messaging limit, shared with everything sent in the last 24 hours, stops the batch part-way', async () => {
  // No Meta tier in the harness, so the fallback of 250 applies; cart follow-ups keep 40 of it, so marketing may reach 210 people.
  delete process.env.WHATSAPP_DAILY_SEND_CAP;
  const contacts = [c('1', '254700000011', 'A'), c('2', '254700000012', 'B'), c('3', '254700000013', 'C')];
  const { service, calls } = harness({ contacts, sentToday: 208 });
  const out = await service.sendToContacts({ kind: 'JAMHURI', contactIds: ['1', '2', '3'], triggeredBy: 's', now: MORNING });
  assert.deepEqual(out.results.map((r) => r.outcome), ['SENT', 'SENT', 'SKIPPED']);
  assert.match(out.results[2].detail ?? '', /limit is reached/);
  assert.equal(calls.length, 2);
});

test('"everyone who has not received it" lists subscribed contacts without a received Jamhuri message', async () => {
  const contacts = [c('1', '254700000021', 'A'), c('2', '254700000022', 'B'), c('3', '254700000023', 'C', { subscribed: false, unsubscribedReason: 'STOP' })];
  const { service } = harness({ contacts, received: [{ phone: '254700000022', kind: 'JAMHURI' }, { phone: '254700000021', kind: 'APP' }] });
  assert.deepEqual(await service.contactUnsentIds('JAMHURI'), { ids: ['1'], capped: false });
});

test('the offer sent to customers follows the same window and voucher rules, and skips trade customers', async () => {
  const customers = [
    { id: 'r', firstName: 'Ruth', lastName: 'K', phone: '0722000001', isActive: true, priceTier: 'RETAIL' },
    { id: 'w', firstName: 'Wally', lastName: 'S', phone: '0722000002', isActive: true, priceTier: 'WHOLESALE' },
  ];
  const h = harness({});
  (h.service as any).prisma.customer.findMany = async () => customers;
  const out = await h.service.send({ kind: 'JAMHURI', customerIds: ['r', 'w'], triggeredBy: 's', now: MORNING });
  assert.deepEqual(out.results.map((r) => [r.customerId, r.outcome]), [['r', 'SENT'], ['w', 'SKIPPED']]);
  assert.deepEqual(h.calls[0].params, ['Ruth']);
  await assert.rejects(h.service.send({ kind: 'JAMHURI', customerIds: ['r'], triggeredBy: 's', now: NIGHT }), /08:00 and 20:00/);
});

test('the New Year greeting takes the first name only, names no voucher, and is a campaign', () => {
  assert.equal(templateFor('NEW_YEAR'), 'drip_new_year_2027');
  assert.deepEqual(templateParams('NEW_YEAR', 'wanjiku muthoni', null), ['Wanjiku']);
  assert.deepEqual(templateParams('NEW_YEAR', '0722000001', null), ['there']);
  assert.equal(OFFER_VOUCHER.NEW_YEAR, undefined);
  assert.equal(isCampaign('NEW_YEAR'), true);
  assert.equal(isCampaign('APP'), false);
});

test('the New Year greeting goes out with no voucher, but keeps the window, the daily cap and skips trade customers', async () => {
  const customers = [
    { id: 'r', firstName: 'Ruth', lastName: 'K', phone: '0722000001', isActive: true, priceTier: 'RETAIL' },
    { id: 'w', firstName: 'Wally', lastName: 'S', phone: '0722000002', isActive: true, priceTier: 'WHOLESALE' },
  ];
  // No voucher exists at all: a greeting does not need one.
  const h = harness({ voucher: null });
  (h.service as any).prisma.customer.findMany = async () => customers;
  const out = await h.service.send({ kind: 'NEW_YEAR', customerIds: ['r', 'w'], triggeredBy: 's', now: AFTER_OFFER });
  assert.deepEqual(out.results.map((r) => [r.customerId, r.outcome]), [['r', 'SENT'], ['w', 'SKIPPED']]);
  assert.deepEqual(h.calls, [{ to: '254722000001', params: ['Ruth'], template: 'drip_new_year_2027' }]);
  await assert.rejects(h.service.send({ kind: 'NEW_YEAR', customerIds: ['r'], triggeredBy: 's', now: NIGHT }), /08:00 and 20:00/);

  const capped = harness({ voucher: null, sentToday: 300 });
  (capped.service as any).prisma.customer.findMany = async () => customers;
  const none = await capped.service.send({ kind: 'NEW_YEAR', customerIds: ['r'], triggeredBy: 's', now: AFTER_OFFER });
  assert.equal(none.sent, 0);
  assert.equal(capped.calls.length, 0);

  const contacts = harness({ voucher: null, contacts: [c('1', '254722000009', 'amina')] });
  const toContacts = await contacts.service.sendToContacts({ kind: 'NEW_YEAR', contactIds: ['1'], triggeredBy: 's', now: AFTER_OFFER });
  assert.equal(toContacts.sent, 1);
  assert.deepEqual(contacts.calls[0].params, ['Amina']);
});
