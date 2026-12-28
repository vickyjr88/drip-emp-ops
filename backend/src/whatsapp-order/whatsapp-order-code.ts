/**
 * WhatsApp order codes: the short code ("WA-7K3QX") an "Order on WhatsApp" tap puts in its prefilled message, so a sale closed in the chat
 * can be tied back to the website visit (and the ad or search) that started it.
 *
 * The storefront makes the code (web/app/lib/whatsapp-order.ts, same alphabet) and reports it with the visitor's GA ids when the button is
 * tapped. Staff type it in, or it comes over from the WhatsApp lead, when they record the sale. These are the rules both ends agree on.
 */

/** No 0/O or 1/I, so a code read out of a chat or typed from a phone screen cannot be misread. */
export const ORDER_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const ORDER_CODE_PATTERN = /^WA-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/;

/**
 * What staff typed, as a code, or null if it cannot be one. Forgiving of how people copy things out of a chat: case, spaces, and the
 * "WA-" left off or typed without its dash. A character outside the alphabet (0, 1, I, O) is rejected rather than guessed at.
 */
export function normaliseOrderCode(input: string | null | undefined): string | null {
  if (!input) return null;
  const compact = input.toUpperCase().replace(/[\s_]+/g, '');
  const body = compact.length === 5 ? compact : compact.replace(/^WA-?/, '');
  const code = `WA-${body}`;
  return ORDER_CODE_PATTERN.test(code) ? code : null;
}

/** The code written into a WhatsApp message ("Order code: WA-7K3QX"), e.g. a cart lead's, or null. */
export function orderCodeFromMessage(message: string | null | undefined): string | null {
  const match = /Order code:\s*(WA-[A-Z0-9]{5})\b/i.exec(message ?? '');
  return match ? normaliseOrderCode(match[1]) : null;
}

export const GA_CLIENT_ID_PATTERN = /^\d{1,20}\.\d{1,20}$/;
export const GA_SESSION_ID_PATTERN = /^\d{6,20}$/;

export type OrderCodeItem = { item_id: string; item_name: string; item_variant?: string; price: number; quantity: number };

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/**
 * The items as the browser reported them, kept only in the shape the GA4 event uses and cut to size. Anyone can call the click endpoint,
 * so nothing here is trusted for money: it is only shown to staff ("asked about: Air Max 90, EUR 42") to recognise the chat.
 */
export function sanitiseOrderCodeItems(items: unknown): OrderCodeItem[] {
  if (!Array.isArray(items)) return [];
  return items.slice(0, 20).flatMap((raw) => {
    if (!raw || typeof raw !== 'object') return [];
    const item = raw as Record<string, unknown>;
    const id = text(item.item_id, 80);
    const name = text(item.item_name, 120);
    if (!id || !name) return [];
    const variant = text(item.item_variant, 60);
    const price = Number(item.price);
    const quantity = Math.trunc(Number(item.quantity));
    return [{
      item_id: id,
      item_name: name,
      ...(variant ? { item_variant: variant } : {}),
      price: Number.isFinite(price) && price >= 0 ? Math.min(price, 10_000_000) : 0,
      quantity: quantity >= 1 && quantity <= 99 ? quantity : 1,
    }];
  });
}

/** What staff see after typing a code: what was asked about and when, in one line. */
export function describeOrderCode(code: { items: unknown; createdAt: Date }, now = new Date()): string {
  const items = sanitiseOrderCodeItems(code.items);
  const what = items.length
    ? items.map((i) => (i.item_variant ? `${i.item_name}, ${i.item_variant}` : i.item_name)).join('; ')
    : 'no item recorded';
  const minutes = Math.max(0, Math.round((now.getTime() - code.createdAt.getTime()) / 60_000));
  const when = minutes < 60 ? `${minutes} min ago` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
  return `${what} · tapped ${when}`;
}
