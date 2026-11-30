import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import sharp from 'sharp';
import { SocialPostingService } from '../src/social-posting/social-posting.service';
import { PostableProduct, photosFor } from '../src/social-posting/social-post';
import { toJpeg } from '../src/social-posting/social-image';

/** Posts with several photos: the choosing rule, then each channel through the posting service against a scratch database and fake networks. */
const url = process.env.KITS_TEST_DATABASE_URL;
const db = url ? test : test.skip;
const CDN = 'https://cdn.dripemporium.store';
const photo = (n: number) => `${CDN}/p${n}.jpg`;
const SIX = [1, 2, 3, 4, 5, 6].map(photo);
const NINE = new Date('2026-11-08T06:05:00Z'); // 09:05 Nairobi

test('a post takes the cover first, then the rest in order, up to the setting, and X stops at four', () => {
  const p = { imageUrl: photo(3), photos: [photo(1), photo(2), photo(3), photo(4), photo(5), photo(6)] };
  assert.deepEqual(photosFor('FACEBOOK', p, 5), [3, 1, 2, 4, 5].map(photo));
  assert.deepEqual(photosFor('X', p, 5), [3, 1, 2, 4].map(photo));
  assert.deepEqual(photosFor('INSTAGRAM', p, 10), [3, 1, 2, 4, 5, 6].map(photo));
  assert.deepEqual(photosFor('FACEBOOK', p, 1), [photo(3)]);
  assert.deepEqual(photosFor('FACEBOOK', { imageUrl: photo(1) }, 5), [photo(1)], 'a product with one photo posts one');
  assert.deepEqual(photosFor('FACEBOOK', { imageUrl: photo(1), photos: [photo(1), 'http://insecure/x.jpg', '', photo(2), photo(2)] }, 5), [1, 2].map(photo), 'no repeats, only https');
});

test('a picture given a frame is fitted inside it on white, nothing cut off', async () => {
  const wide = await sharp({ create: { width: 1600, height: 800, channels: 3, background: { r: 200, g: 0, b: 0 } } }).jpeg().toBuffer();
  const out = await toJpeg(wide, { width: 1080, height: 1350 });
  const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [1080, 1350]);
  const at = (x: number, y: number) => [data[(y * info.width + x) * info.channels], data[(y * info.width + x) * info.channels + 1]];
  assert.ok(at(540, 20)[1] > 240, 'white above');
  assert.ok(at(540, 675)[0] > 180 && at(540, 675)[1] < 40, 'the picture in the middle');
  assert.ok(at(5, 675)[0] > 180 && at(5, 675)[1] < 40, 'to the very edge: not cropped at the sides');
});

type Seen = { host: string; path: string; method: string; body: any };
type Reply = { status: number; data: any } | null;
const ENV = ['FACEBOOK_PAGE_ID', 'FACEBOOK_PAGE_ACCESS_TOKEN', 'INSTAGRAM_ACCESS_TOKEN', 'INSTAGRAM_BUSINESS_ACCOUNT_ID', 'X_API_KEY', 'X_API_SECRET', 'X_ACCESS_TOKEN', 'X_ACCESS_TOKEN_SECRET',
  'TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'THREADS_ACCESS_TOKEN', 'THREADS_USER_ID', 'PUBLIC_API_ORIGIN', 'SOCIAL_POSTING', 'INSTAGRAM_PUBLISH_WAIT_MS', 'INSTAGRAM_POLL_MS', 'TIKTOK_PUBLISH_WAIT_MS',
  'TIKTOK_POLL_MS', 'THREADS_PUBLISH_WAIT_MS', 'THREADS_POLL_MS', 'FACEBOOK_REPLY_WHATSAPP', 'FACEBOOK_REPLY_LOCATION', 'FACEBOOK_REPLY_SITE_URL'];
const KEYS = { FACEBOOK_PAGE_ID: '111', FACEBOOK_PAGE_ACCESS_TOKEN: 'page-token', THREADS_ACCESS_TOKEN: 'th', THREADS_USER_ID: '999', X_API_KEY: 'k', X_API_SECRET: 's', X_ACCESS_TOKEN: 't', X_ACCESS_TOKEN_SECRET: 'ts', TIKTOK_CLIENT_KEY: 'ck', TIKTOK_CLIENT_SECRET: 'cs' };

async function world(responder: (c: Seen) => Reply = () => null, photos: string[] = SIX) {
  for (const k of ENV) delete process.env[k];
  Object.assign(process.env, KEYS, { PUBLIC_API_ORIGIN: 'https://api.dripemporium.store', FACEBOOK_REPLY_WHATSAPP: '254113206481', FACEBOOK_REPLY_LOCATION: 'Mall', FACEBOOK_REPLY_SITE_URL: 'https://dripemporium.store', INSTAGRAM_PUBLISH_WAIT_MS: '200', INSTAGRAM_POLL_MS: '2', TIKTOK_PUBLISH_WAIT_MS: '200', TIKTOK_POLL_MS: '2', THREADS_PUBLISH_WAIT_MS: '200', THREADS_POLL_MS: '2' });
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  await prisma.$connect();
  const cleanup = async () => { await prisma.socialPost.deleteMany({}); await prisma.socialSetting.deleteMany({}); await prisma.socialCredential.deleteMany({}); };
  await cleanup();
  // The cover is tall; the others are wide, so a framed copy can be told from the picture in its own shape.
  const tall = await sharp({ create: { width: 800, height: 1000, channels: 3, background: { r: 20, g: 90, b: 200 } } }).jpeg().toBuffer();
  const wide = await sharp({ create: { width: 1000, height: 600, channels: 3, background: { r: 200, g: 90, b: 20 } } }).jpeg().toBuffer();
  const seen: Seen[] = [];
  const realFetch = globalThis.fetch;
  let n = 0;
  (globalThis as any).fetch = async (input: any, init: any) => {
    const u = new URL(String(input));
    if (u.host === 'cdn.dripemporium.store') return new Response(u.pathname === '/p1.jpg' ? tall : wide, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    const raw = init?.body ? String(init.body) : '';
    const isForm = String(init?.headers?.['Content-Type'] ?? '').includes('x-www-form-urlencoded');
    const call: Seen = { host: u.host, path: u.pathname.replace(/^\/v[\d.]+\//, '/'), method: init?.method ?? 'GET', body: raw && !isForm ? JSON.parse(raw) : null };
    seen.push(call);
    const reply = responder(call) ?? defaults(call, () => ++n);
    return new Response(JSON.stringify(reply.data), { status: reply.status, headers: { 'Content-Type': 'application/json' } });
  };
  const product: PostableProduct = { id: 'PH_1', slug: 'air-max', name: 'Air Max 90 Black', brand: 'Nike', categoryName: 'Sneakers', imageUrl: photos[0], photos, priceFrom: 3800, priceTo: 3800, offer: null, sizesInStock: ['42'], stockUnits: 5, createdAt: new Date('2026-10-01') };
  const service = new SocialPostingService(prisma as any, { postableProducts: async () => [product] } as any, { findOne: async () => ({ content: {} }) } as any);
  const on = (patch: Record<string, unknown>) => service.updateSettings({ times: ['09:00'], ...patch } as any, 'test');
  const row = (channel: string) => prisma.socialPost.findFirstOrThrow({ where: { channel }, orderBy: { createdAt: 'desc' } });
  const done = async () => { (globalThis as any).fetch = realFetch; await cleanup(); await prisma.$disconnect(); for (const k of ENV) delete process.env[k]; };
  return { prisma, service, seen, on, row, done };
}

function defaults(c: Seen, next: () => number): { status: number; data: any } {
  const ok = (data: any, status = 200) => ({ status, data });
  if (c.host === 'graph.facebook.com') {
    if (c.path === '/111' ) return ok({ instagram_business_account: { id: '1784', username: 'drip' } });
    if (c.path === '/111/photos') return ok(c.body.published === false ? { id: `ph${next()}` } : { post_id: '111_single' });
    if (c.path === '/111/feed') return ok({ id: '111_album' });
    if (c.path === '/1784/media') return ok({ id: `c${next()}` });
    if (c.path === '/1784/media_publish') return ok({ id: 'ig1' });
    if (/^\/c\d+$/.test(c.path)) return ok({ status_code: 'FINISHED' });
    if (c.path === '/ig1') return ok({ permalink: 'https://instagram.com/p/x' });
  }
  if (c.host === 'graph.threads.net') {
    if (c.path === '/999/threads') return ok({ id: `${5000 + next()}` });
    if (c.path === '/999/threads_publish') return ok({ id: '7777' });
    if (c.path === '/7777') return ok({ permalink: 'https://threads.net/p/x' });
    if (c.path === '/me') return ok({ id: '999' });
    if (c.path === '/refresh_access_token') return ok({ access_token: 'th2', expires_in: 5_000_000 });
    return ok({ status: 'FINISHED' });
  }
  if (c.host === 'api.x.com') {
    if (c.path === '/2/media/upload') return ok({ data: { id: `m${next()}` } });
    if (c.path === '/2/tweets') return ok({ data: { id: '42' } }, 201);
  }
  if (c.host === 'open.tiktokapis.com') {
    if (c.path === '/oauth/token/') return ok({ access_token: 'a', refresh_token: 'r', expires_in: 7200, refresh_expires_in: 999999, open_id: 'o' });
    if (c.path === '/user/info/') return ok({ data: { user: { display_name: 'Drip' } }, error: { code: 'ok' } });
    if (c.path === '/post/publish/content/init/') return ok({ data: { publish_id: 'p1' }, error: { code: 'ok' } });
    if (c.path === '/post/publish/status/fetch/') return ok({ data: { status: 'SEND_TO_USER_INBOX' }, error: { code: 'ok' } });
  }
  return { status: 404, data: { error: { code: 100, message: `unexpected ${c.host}${c.path}` } } };
}
const API = 'https://api.dripemporium.store/social-posting/media';

db('five photos by default: Facebook uploads each unpublished and makes one post carrying them all', async () => {
  const w = await world();
  try {
    assert.equal((await w.service.status()).photosPerPost, 5);
    await w.on({ facebookEnabled: true });
    assert.equal((await w.service.tick(NINE)).posted, 1);
    const uploads = w.seen.filter((c) => c.path === '/111/photos');
    assert.equal(uploads.length, 5);
    assert.ok(uploads.every((c) => c.body.published === false && !c.body.caption));
    const feed = w.seen.find((c) => c.path === '/111/feed')!;
    assert.equal(feed.body.attached_media.length, 5);
    assert.match(feed.body.message, /Air Max 90 Black/);
    const row = await w.row('FACEBOOK');
    assert.deepEqual([row.status, row.externalId, row.photoCount, row.imageUrls.length, row.imageUrl, row.detail], ['POSTED', '111_album', 5, 5, photo(1), null]);
    assert.equal(uploads[0].body.url, `${API}/${row.id}.jpg`);
    assert.equal(uploads[1].body.url, `${API}/${row.id}-1-full.jpg`, 'Facebook gets each picture in its own shape');
  } finally { await w.done(); }
});

db('set to one photo, or with only one to send, a post is made exactly as before', async () => {
  const w = await world();
  try {
    await w.on({ facebookEnabled: true, photosPerPost: 1 });
    await w.service.tick(NINE);
    const calls = w.seen.filter((c) => c.path.startsWith('/111/'));
    assert.deepEqual(calls.map((c) => [c.path, c.body.url, c.body.published]), [['/111/photos', photo(1), true]]);
    assert.equal((await w.row('FACEBOOK')).photoCount, 1);
  } finally { await w.done(); }
});

db('Instagram makes a carousel: a container per picture, then one holding them with the caption; the later ones are framed to the cover', async () => {
  const w = await world();
  try {
    await w.on({ instagramEnabled: true, photosPerPost: 3 });
    assert.equal((await w.service.tick(NINE)).posted, 1);
    const made = w.seen.filter((c) => c.path === '/1784/media').map((c) => c.body);
    assert.equal(made.length, 4);
    assert.ok(made.slice(0, 3).every((b) => b.is_carousel_item === 'true' && !b.caption));
    assert.equal(made[3].media_type, 'CAROUSEL');
    assert.equal(made[3].children.split(',').length, 3);
    assert.match(made[3].caption, /Air Max 90 Black/);
    const row = await w.row('INSTAGRAM');
    assert.deepEqual([row.status, row.photoCount], ['POSTED', 3]);
    assert.deepEqual(made.slice(0, 3).map((b) => b.image_url), [`${API}/${row.id}.jpg`, `${API}/${row.id}-1.jpg`, `${API}/${row.id}-2.jpg`]);

    // What Instagram fetches: the framed copy has the cover's shape, the full copy its own; nothing outside the post can be asked for.
    const shape = async (file: string) => { const m = await sharp(await w.service.mediaFor(file)).metadata(); return [m.width, m.height]; };
    assert.deepEqual(await shape(`${row.id}.jpg`), [800, 1000]);
    assert.deepEqual(await shape(`${row.id}-1.jpg`), [800, 1000]);
    assert.deepEqual(await shape(`${row.id}-1-full.jpg`), [1000, 600]);
    await assert.rejects(() => w.service.mediaFor(`${row.id}-3.jpg`), NotFoundException);
    await assert.rejects(() => w.service.mediaFor(`${row.id}-0.jpg`), NotFoundException);
    await assert.rejects(() => w.service.mediaFor(`../secrets.jpg`), NotFoundException);
  } finally { await w.done(); }
});

db('Threads makes a carousel with the text on it', async () => {
  const w = await world();
  try {
    await w.on({ threadsEnabled: true, photosPerPost: 3 });
    assert.equal((await w.service.tick(NINE)).posted, 1);
    const made = w.seen.filter((c) => c.path === '/999/threads').map((c) => c.body);
    assert.equal(made.length, 4);
    assert.ok(made.slice(0, 3).every((b) => b.media_type === 'IMAGE' && b.is_carousel_item === 'true' && !b.text));
    assert.deepEqual([made[3].media_type, made[3].children.split(',').length], ['CAROUSEL', 3]);
    assert.match(made[3].text, /Air Max/);
    assert.equal((await w.row('THREADS')).photoCount, 3);
  } finally { await w.done(); }
});

db('X uploads four at most and posts them together; TikTok gets every picture as one photo set', async () => {
  const w = await world();
  try {
    const started = w.service.tiktokConnectUrl('staff') as { url: string };
    await w.service.completeTikTokConnect('CODE', new URL(started.url).searchParams.get('state')!);
    await w.on({ xEnabled: true, tiktokEnabled: true });
    assert.equal((await w.service.tick(NINE)).posted, 2);
    assert.equal(w.seen.filter((c) => c.path === '/2/media/upload').length, 4);
    assert.equal(w.seen.find((c) => c.path === '/2/tweets')!.body.media.media_ids.length, 4);
    assert.equal((await w.row('X')).photoCount, 4);
    const set = w.seen.find((c) => c.path === '/post/publish/content/init/')!.body.source_info;
    assert.deepEqual([set.photo_cover_index, set.photo_images.length], [0, 5]);
    assert.equal((await w.row('TIKTOK')).photoCount, 5);
  } finally { await w.done(); }
});

/** A refusal for good (bad picture) as each network says it. */
const REFUSED = { status: 400, data: { error: { code: 100, message: 'bad picture' } } };

db('a later picture refused for good is left out and the post says so; this holds on Facebook, Instagram, Threads and X', async () => {
  let fb = 0, ig = 0, th = 0, x = 0;
  const w = await world((c) => {
    if (c.path === '/111/photos' && c.body?.published === false && ++fb === 2) return REFUSED;
    if (c.path === '/1784/media' && c.body?.is_carousel_item && ++ig === 2) return REFUSED;
    if (c.path === '/999/threads' && c.body?.is_carousel_item && ++th === 2) return REFUSED;
    if (c.path === '/2/media/upload' && ++x === 2) return { status: 400, data: { detail: 'bad picture' } };
    return null;
  });
  try {
    await w.on({ facebookEnabled: true, instagramEnabled: true, threadsEnabled: true, xEnabled: true, photosPerPost: 3 });
    assert.equal((await w.service.tick(NINE)).posted, 4);
    for (const channel of ['FACEBOOK', 'INSTAGRAM', 'THREADS', 'X']) {
      const row = await w.row(channel);
      assert.deepEqual([channel, row.status, row.photoCount], [channel, 'POSTED', 2]);
      assert.match(row.detail ?? '', /1 photo was refused and left out/);
    }
  } finally { await w.done(); }
});

db('when only the cover survives, Instagram posts it as an ordinary picture', async () => {
  let ig = 0;
  const w = await world((c) => (c.path === '/1784/media' && c.body?.is_carousel_item && ++ig > 1 ? REFUSED : null));
  try {
    await w.on({ instagramEnabled: true, photosPerPost: 3 });
    await w.service.tick(NINE);
    const last = w.seen.filter((c) => c.path === '/1784/media').pop()!.body;
    assert.deepEqual([last.media_type, last.is_carousel_item, typeof last.caption], [undefined, undefined, 'string']);
    assert.equal((await w.row('INSTAGRAM')).photoCount, 1);
  } finally { await w.done(); }
});

db('a refused cover fails the post: nothing goes out without it', async () => {
  const w = await world((c) => (c.path === '/111/photos' || c.path === '/2/media/upload' ? REFUSED : null));
  try {
    await w.on({ facebookEnabled: true, xEnabled: true });
    assert.equal((await w.service.tick(NINE)).posted, 0);
    assert.ok(!w.seen.some((c) => c.path === '/111/feed' || c.path === '/2/tweets'));
    assert.equal((await w.row('FACEBOOK')).status, 'FAILED');
    assert.equal((await w.row('X')).status, 'FAILED');
  } finally { await w.done(); }
});

db('a passing trouble on a later picture retries the whole post with the same pictures, even if the setting has changed', async () => {
  let fail = true, n = 0;
  const w = await world((c) => (c.path === '/111/photos' && c.body?.published === false && ++n === 3 && fail ? { status: 500, data: { error: { code: 2, message: 'try later' } } } : null));
  try {
    await w.on({ facebookEnabled: true, photosPerPost: 3 });
    await w.service.tick(NINE);
    assert.equal((await w.row('FACEBOOK')).status, 'RETRY');
    assert.ok(!w.seen.some((c) => c.path === '/111/feed'), 'it did not go out short');
    fail = false;
    await w.on({ photosPerPost: 1 });
    await w.prisma.$executeRawUnsafe(`UPDATE "SocialPost" SET "updatedAt" = now() - interval '10 minutes', "createdAt" = now()`);
    await w.service.tick(new Date());
    const row = await w.row('FACEBOOK');
    assert.deepEqual([row.status, row.photoCount], ['POSTED', 3]);
  } finally { await w.done(); }
});

db('the preview shows the photos that would go to each channel', async () => {
  const w = await world();
  try {
    const p = await w.service.preview();
    assert.equal(p.previews.FACEBOOK.photos.length, 5);
    assert.equal(p.previews.X.photos.length, 4);
    assert.equal(p.previews.INSTAGRAM.photos[0], photo(1));
  } finally { await w.done(); }
});

db('Post now answers before the web server gives up, and the post still goes out, once', async () => {
  const w = await world();
  process.env.POST_NOW_WAIT_MS = '1';
  try {
    await w.on({ photosPerPost: 3 });
    const answer: any = await w.service.postNow('staff', undefined, 'FACEBOOK');
    assert.equal(answer.status, 'PENDING');
    assert.match(answer.detail, /do not post it again/);
    for (let i = 0; i < 200 && (await w.row('FACEBOOK').catch(() => null))?.status !== 'POSTED'; i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.equal((await w.row('FACEBOOK')).status, 'POSTED');
    assert.equal(w.seen.filter((c) => c.path === '/111/feed').length, 1);
  } finally { delete process.env.POST_NOW_WAIT_MS; await w.done(); }
});
