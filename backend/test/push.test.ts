import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { FcmService } from '../src/push/fcm.service';
import { PushService } from '../src/push/push.service';
import { contentHash, contentProblems, isStoreLink, orderUpdateMessage, testUnlocks } from '../src/push/push-rules';
import { isSegmentKey } from '../src/push/push-segments';

// --- rules: no database ------------------------------------------------------------

test('a message needs a title and body within phone limits', () => {
  assert.deepEqual(contentProblems({ title: 'New in', body: 'Jordan 4s, sizes 40 to 45' }), []);
  assert.match(contentProblems({ title: ' ', body: 'x' }).join(' '), /title/);
  assert.match(contentProblems({ title: 'x'.repeat(66), body: 'x' }).join(' '), /65/);
  assert.match(contentProblems({ title: 'x', body: 'x'.repeat(241) }).join(' '), /240/);
});

test('links must be the store over https; images must be https', () => {
  assert.equal(isStoreLink('https://dripemporium.store/shop/nike-dunk-low'), true);
  assert.equal(isStoreLink('https://www.dripemporium.store/shop/category/sneakers'), true);
  assert.equal(isStoreLink('http://dripemporium.store/shop'), false);
  assert.equal(isStoreLink('https://dripemporium.store.evil.example/shop'), false);
  assert.equal(isStoreLink('https://user@dripemporium.store/shop'), false);
  assert.match(contentProblems({ title: 'a', body: 'b', link: 'https://example.com' }).join(' '), /dripemporium/);
  assert.match(contentProblems({ title: 'a', body: 'b', imageUrl: 'http://x.test/a.jpg' }).join(' '), /https/);
  assert.deepEqual(contentProblems({ title: 'a', body: 'b', imageUrl: '', link: '' }), []);
});

test('the content hash ignores surrounding spaces and empty optionals, but not wording', () => {
  const base = contentHash({ title: 'Sale', body: 'Today only' });
  assert.equal(contentHash({ title: ' Sale ', body: 'Today only', imageUrl: '', link: '  ' }), base);
  assert.notEqual(contentHash({ title: 'Sale!', body: 'Today only' }), base);
  assert.notEqual(contentHash({ title: 'Sale', body: 'Today only', link: 'https://dripemporium.store/shop' }), base);
});

test('a test unlocks group sends only once it reached a phone, was confirmed, and is under a day old', () => {
  const now = new Date('2026-12-25T12:00:00Z');
  const hour = 3600_000;
  assert.equal(testUnlocks(null, now), false);
  assert.equal(testUnlocks({ sent: 1, confirmedAt: null, createdAt: now }, now), false);
  assert.equal(testUnlocks({ sent: 0, confirmedAt: now, createdAt: now }, now), false);
  assert.equal(testUnlocks({ sent: 1, confirmedAt: now, createdAt: new Date(now.getTime() - 2 * hour) }, now), true);
  assert.equal(testUnlocks({ sent: 1, confirmedAt: now, createdAt: new Date(now.getTime() - 25 * hour) }, now), false);
});

test('order updates have words for each status worth telling, and none for pending', () => {
  for (const s of ['PAID', 'PACKED', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED']) {
    const m = orderUpdateMessage(s, 'DE-0042');
    assert.ok(m && m.body.includes('DE-0042') && m.title.length <= 65, s);
  }
  assert.equal(orderUpdateMessage('PENDING', 'DE-1'), null);
  assert.equal(isSegmentKey('buyers'), true);
  assert.equal(isSegmentKey('everyone'), false);
});

test('without a service account, sends report "not configured" instead of throwing', async () => {
  const saved = { path: process.env.FIREBASE_SERVICE_ACCOUNT_PATH, json: process.env.FIREBASE_SERVICE_ACCOUNT_JSON };
  delete process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
  delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  try {
    const fcm = new FcmService();
    assert.equal(fcm.isConfigured, false);
    assert.match(fcm.configurationProblem ?? '', /FIREBASE_SERVICE_ACCOUNT_PATH/);
    assert.equal((await fcm.sendToAll({ title: 'a', body: 'b' })).ok, false);
    const r = await fcm.sendToTokens(['t1'], { title: 'a', body: 'b' });
    assert.equal(r.results[0].ok, false);
  } finally {
    if (saved.path) process.env.FIREBASE_SERVICE_ACCOUNT_PATH = saved.path;
    if (saved.json) process.env.FIREBASE_SERVICE_ACCOUNT_JSON = saved.json;
  }
});

test('the FCM payload carries the link, the Android channel and the image', async () => {
  const sent: any[] = [];
  const fcm = new FcmService();
  fcm.useMessaging({
    send: async (m: any) => { sent.push(m); return 'id'; },
    sendEachForMulticast: async (m: any) => {
      sent.push(m);
      return { successCount: 1, failureCount: 1, responses: [{ success: true }, { success: false, error: { code: 'messaging/registration-token-not-registered', message: 'gone' } }] } as any;
    },
  });
  const r = await fcm.sendToTokens(['good', 'gone'], { title: 'T', body: 'B', imageUrl: 'https://x.test/i.jpg', link: 'https://dripemporium.store/shop/x' });
  assert.deepEqual(r.results.map((x) => [x.ok, x.dead]), [[true, false], [false, true]]);
  assert.equal(sent[0].data.link, 'https://dripemporium.store/shop/x');
  assert.equal(sent[0].android.notification.channelId, 'drip_emporium_default');
  assert.equal(sent[0].notification.imageUrl, 'https://x.test/i.jpg');
  await fcm.sendToAll({ title: 'T', body: 'B' });
  assert.equal(sent[1].topic, 'all');
});

// --- service: against a scratch database (KITS_TEST_DATABASE_URL) ------------------

const url = process.env.KITS_TEST_DATABASE_URL;
const db = url ? test : test.skip;
const TAG = 'PUSHTEST';

async function world() {
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  await prisma.$connect();
  const clean = async () => {
    await prisma.pushCampaign.deleteMany({});
    await prisma.pushSetting.deleteMany({});
    await prisma.pushDevice.deleteMany({ where: { token: { startsWith: TAG } } });
    await prisma.customer.deleteMany({ where: { email: { endsWith: '@push.test' } } });
  };
  await clean();
  const calls: { tokens?: string[]; topic?: string; data?: any }[] = [];
  const dead = new Set<string>();
  const fcm = new FcmService();
  fcm.useMessaging({
    send: async (m: any) => { calls.push({ topic: m.topic, data: m.data }); return 'id'; },
    sendEachForMulticast: async (m: any) => {
      calls.push({ tokens: m.tokens, data: m.data });
      return {
        successCount: 0, failureCount: 0,
        responses: m.tokens.map((t: string) => (dead.has(t) ? { success: false, error: { code: 'messaging/registration-token-not-registered' } } : { success: true })),
      } as any;
    },
  });
  const service = new PushService(prisma as any, fcm);
  const owner = await prisma.customer.create({ data: { firstName: 'Owner', lastName: 'X', email: 'owner@push.test', phone: '0700000001' } });
  const buyer = await prisma.customer.create({ data: { firstName: 'Buyer', lastName: 'Y', email: 'buyer@push.test', phone: '0700000002' } });
  await prisma.pushSetting.create({ data: { testEmail: 'owner@push.test' } });
  return { prisma, service, calls, dead, owner, buyer, clean };
}

db('registering links a device only through the session, and unlinks it on sign-out', async () => {
  const w = await world();
  try {
    await w.service.register({ token: `${TAG}-a`, appVersion: '1.0.1' }, null);
    let d = await w.prisma.pushDevice.findUniqueOrThrow({ where: { token: `${TAG}-a` } });
    assert.equal(d.customerId, null);
    await w.service.register({ token: `${TAG}-a` }, { id: w.buyer.id, email: 'Buyer@Push.test' });
    d = await w.prisma.pushDevice.findUniqueOrThrow({ where: { token: `${TAG}-a` } });
    assert.equal(d.customerId, w.buyer.id);
    assert.equal(d.email, 'buyer@push.test');
    await w.service.register({ token: `${TAG}-a` }, null);
    d = await w.prisma.pushDevice.findUniqueOrThrow({ where: { token: `${TAG}-a` } });
    assert.equal(d.customerId, null);
    assert.equal(d.email, null);
  } finally {
    await w.clean();
    await w.prisma.$disconnect();
  }
});

db('a group send is refused until a test of the same content reached the owner and was confirmed', async () => {
  const w = await world();
  try {
    await w.service.register({ token: `${TAG}-owner` }, { id: w.owner.id, email: w.owner.email });
    await w.service.register({ token: `${TAG}-guest` }, null);
    const msg = { title: 'Boxing Day', body: '10% off sneakers today', link: 'https://dripemporium.store/shop/category/sneakers' };

    await assert.rejects(() => w.service.sendGroup(msg, 'all', 'staff@x'), /test first/);
    const testPush = await w.service.sendTest(msg, 'staff@x');
    assert.equal(testPush.sent, 1);
    assert.deepEqual(w.calls.at(-1)?.tokens, [`${TAG}-owner`]);
    await assert.rejects(() => w.service.sendGroup(msg, 'all', 'staff@x'), /test first/);

    await w.service.confirmTest(testPush.id, 'staff@x');
    // Different wording is a different message: still locked.
    await assert.rejects(() => w.service.sendGroup({ ...msg, body: '20% off' }, 'all', 'staff@x'), /test first/);

    const all = await w.service.sendGroup(msg, 'all', 'staff@x');
    assert.equal(all.audience, 'all');
    assert.equal(w.calls.at(-1)?.topic, 'all');

    const guests = await w.service.sendGroup(msg, 'guests', 'staff@x');
    assert.equal(guests.targeted, 1);
    assert.deepEqual(w.calls.at(-1)?.tokens, [`${TAG}-guest`]);
    assert.equal((await w.service.history()).length, 3);
  } finally {
    await w.clean();
    await w.prisma.$disconnect();
  }
});

db('a test with no phone signed in as the test email says what to do', async () => {
  const w = await world();
  try {
    await assert.rejects(() => w.service.sendTest({ title: 'a', body: 'b' }, 'staff@x'), /Sign in to the Drip Emporium app/);
  } finally {
    await w.clean();
    await w.prisma.$disconnect();
  }
});

db('order updates go to the customer\'s phones, respect the switch, and switch off dead tokens', async () => {
  const w = await world();
  try {
    await w.service.register({ token: `${TAG}-b1` }, { id: w.buyer.id, email: w.buyer.email });
    await w.service.register({ token: `${TAG}-b2` }, { id: w.buyer.id, email: w.buyer.email });
    await w.service.register({ token: `${TAG}-other` }, { id: w.owner.id, email: w.owner.email });
    w.dead.add(`${TAG}-b2`);

    await w.service.notifyOrderStatus({ orderNumber: 'DE-9001', customerId: w.buyer.id, status: 'SHIPPED' });
    const call = w.calls.at(-1)!;
    assert.deepEqual([...call.tokens!].sort(), [`${TAG}-b1`, `${TAG}-b2`]);
    assert.equal(call.data.orderNumber, 'DE-9001');
    assert.match(call.data.link, /\/account$/);
    assert.equal((await w.prisma.pushDevice.findUniqueOrThrow({ where: { token: `${TAG}-b2` } })).active, false);

    const before = w.calls.length;
    await w.service.notifyOrderStatus({ orderNumber: 'DE-9001', customerId: w.buyer.id, status: 'PENDING' });
    await w.service.notifyOrderStatus({ orderNumber: 'DE-9002', customerId: null, status: 'PAID' });
    await w.service.updateSettings({ orderUpdates: false }, 'staff@x');
    await w.service.notifyOrderStatus({ orderNumber: 'DE-9001', customerId: w.buyer.id, status: 'DELIVERED' });
    assert.equal(w.calls.length, before);
    // Order pushes are kept but not shown in the broadcast history.
    assert.equal((await w.service.history()).length, 0);
    assert.equal((await w.service.orderUpdatesSince(7)).pushes, 1);
  } finally {
    await w.clean();
    await w.prisma.$disconnect();
  }
});

db('audiences count the right devices', async () => {
  const w = await world();
  try {
    await w.service.register({ token: `${TAG}-g` }, null);
    await w.service.register({ token: `${TAG}-o` }, { id: w.owner.id, email: w.owner.email });
    const counts = Object.fromEntries((await w.service.audiences()).map((a) => [a.key, a.devices]));
    assert.ok(counts.all >= 2);
    assert.ok(counts.guests >= 1);
    assert.ok(counts.no_purchase >= 1);
  } finally {
    await w.clean();
    await w.prisma.$disconnect();
  }
});
