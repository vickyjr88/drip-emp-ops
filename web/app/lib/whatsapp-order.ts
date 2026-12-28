/**
 * WhatsApp order codes, the storefront's half (the backend's is backend/src/whatsapp-order/whatsapp-order-code.ts, same alphabet and shape).
 *
 * Most of this shop's sales close in a WhatsApp chat, out of Google Analytics' sight: GA saw the visit and the tap, never the sale. So an
 * "Order on WhatsApp" message carries a short code ("Order code: WA-7K3QX"), and the tap reports the code with the visitor's GA client and
 * session ids. When staff record the sale with that code, the server's GA4 purchase goes under the same visitor and visit, and GA credits
 * the ad or search that brought them.
 *
 * Pure apart from reading cookies and the random source, so it can be tested on its own (backend/test/whatsapp-order-code.test.ts).
 */

/** No 0/O or 1/I: a code read out of a chat or typed from a phone screen cannot be misread. */
export const ORDER_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** A fresh code, "WA-" and five characters: about 33 million, plenty for a shop's taps, and short enough to read out. */
export function newOrderCode(random: (n: number) => Uint8Array = defaultRandom): string {
  const bytes = random(5);
  let body = '';
  // 256 is a multiple of 32, so each byte picks a character with no bias.
  for (let i = 0; i < 5; i += 1) body += ORDER_CODE_ALPHABET[bytes[i] % ORDER_CODE_ALPHABET.length];
  return `WA-${body}`;
}

function defaultRandom(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

/** The line added to the WhatsApp message. The backend reads it back out of a cart lead with the same wording ("Order code:"). */
export function orderCodeLine(code: string): string {
  return `Order code: ${code}`;
}

/**
 * The current GA session id, from the stream's own cookie (_ga_<measurement id without "G-">), or undefined. Two formats are in use:
 * "GS1.1.1700000000.3.1.1700000100.0.0.0" (the session id is the third field) and the newer "GS2.1.s1700000000$o3$g1$t1700000100$j0$l0$h0"
 * (the "s" entry).
 */
export function gaSessionIdFromCookie(cookie: string, measurementId: string | undefined): string | undefined {
  const stream = (measurementId ?? '').trim().replace(/^G-/, '');
  if (!stream || !/^[A-Z0-9]+$/i.test(stream)) return undefined;
  const match = new RegExp(`(?:^|;\\s*)_ga_${stream}=([^;]+)`).exec(cookie);
  if (!match) return undefined;
  const value = decodeURIComponent(match[1]);
  const gs2 = /^GS2\.\d+\.(?:.*\$)?s(\d{6,20})(?:\$|$)/.exec(value);
  if (gs2) return gs2[1];
  const gs1 = /^GS1\.\d+\.(\d{6,20})\./.exec(value);
  return gs1 ? gs1[1] : undefined;
}
export function gaSessionId(): string | undefined {
  return typeof document === 'undefined' ? undefined : gaSessionIdFromCookie(document.cookie, process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID);
}

/** What the shopper is ordering on WhatsApp, for the GA4 event and to show staff with the code. */
export type WhatsAppOrderItem = { sku: string; name: string; size?: string | null; priceKes: number; quantity?: number };
export type WhatsAppOrderTap = {
  code: string;
  items: WhatsAppOrderItem[];
  /** In KES: the chosen size's price, or the cart's total. */
  value: number;
  productSlug?: string;
};
