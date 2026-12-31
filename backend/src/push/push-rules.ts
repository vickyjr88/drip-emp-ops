import { createHash } from 'node:crypto';

/**
 * The pure parts of app push notifications, kept apart so they can be tested without Firebase or a database:
 * what a message may contain, which content a test unlocks, and what an order update says.
 */

export const TITLE_MAX = 65;
export const BODY_MAX = 240;
/** A confirmed test unlocks group sends of the same content for this long. */
export const TEST_UNLOCK_HOURS = 24;
/** The topic every install of the app subscribes to. */
export const ALL_TOPIC = 'all';

const STORE_HOSTS = new Set(['dripemporium.store', 'www.dripemporium.store']);

export type PushContent = { title: string; body: string; imageUrl?: string | null; link?: string | null };

/** Trims, and turns empty optional fields into null, so the same message always hashes the same. */
export function normaliseContent(input: PushContent): Required<{ [K in keyof PushContent]: K extends 'title' | 'body' ? string : string | null }> {
  const clean = (v?: string | null) => (v ?? '').trim() || null;
  return { title: input.title.trim(), body: input.body.trim(), imageUrl: clean(input.imageUrl), link: clean(input.link) };
}

/** Problems with a message, in words for the person writing it. Empty means it can be sent. */
export function contentProblems(input: PushContent): string[] {
  const c = normaliseContent(input);
  const problems: string[] = [];
  if (!c.title) problems.push('Write a title.');
  if (c.title.length > TITLE_MAX) problems.push(`Keep the title to ${TITLE_MAX} characters; phones cut longer ones.`);
  if (!c.body) problems.push('Write the message.');
  if (c.body.length > BODY_MAX) problems.push(`Keep the message to ${BODY_MAX} characters.`);
  if (c.imageUrl) {
    const url = parse(c.imageUrl);
    if (!url || url.protocol !== 'https:') problems.push('The image must be an https:// address.');
  }
  if (c.link && !isStoreLink(c.link)) problems.push('The link must be a page on https://dripemporium.store.');
  return problems;
}

/** A full https link to the store (either host). The app opens these; anything else would leave the app for a stranger's site. */
export function isStoreLink(link: string): boolean {
  const url = parse(link.trim());
  return Boolean(url && url.protocol === 'https:' && STORE_HOSTS.has(url.hostname.toLowerCase()) && !url.username && !url.password && !url.port);
}

/** What a test vouches for: title, body, image and link exactly. */
export function contentHash(input: PushContent): string {
  const c = normaliseContent(input);
  return createHash('sha256').update(JSON.stringify([c.title, c.body, c.imageUrl, c.link])).digest('hex');
}

/** Whether a test unlocks a group send now: it reached at least one phone, its sender said it arrived, and it is recent enough. */
export function testUnlocks(test: { sent: number; confirmedAt: Date | null; createdAt: Date } | null | undefined, now = new Date()): boolean {
  if (!test || test.sent < 1 || !test.confirmedAt) return false;
  return now.getTime() - test.createdAt.getTime() <= TEST_UNLOCK_HOURS * 3600_000;
}

/** FCM error codes that mean the token will never work again, so the device is switched off rather than retried. */
export const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

export type OrderUpdateStatus = 'PAID' | 'PACKED' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED' | 'REFUNDED';

/** What the customer is told when their order moves on. Null for a status that is not worth a push (PENDING). */
export function orderUpdateMessage(status: string, orderNumber: string): { title: string; body: string } | null {
  switch (status) {
    case 'PAID':
      return { title: 'Payment received', body: `Thank you! Order ${orderNumber} is paid and we are getting it ready.` };
    case 'PACKED':
      return { title: 'Your order is packed', body: `Order ${orderNumber} is packed and will be on its way soon.` };
    case 'SHIPPED':
      return { title: 'Your order is on its way', body: `Order ${orderNumber} has left the shop. We will be in touch for delivery.` };
    case 'DELIVERED':
      return { title: 'Delivered', body: `Order ${orderNumber} has been delivered. Enjoy your new pairs!` };
    case 'CANCELLED':
      return { title: 'Order cancelled', body: `Order ${orderNumber} has been cancelled. Questions? Chat with us on WhatsApp.` };
    case 'REFUNDED':
      return { title: 'Refund processed', body: `The refund for order ${orderNumber} has been processed.` };
    default:
      return null;
  }
}

function parse(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}
