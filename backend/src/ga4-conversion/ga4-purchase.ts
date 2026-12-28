import { createHash } from 'crypto';

/** One order line as the confirmation page has it. */
export type Ga4OrderLine = { sku: string; description: string; quantity: number; lineTotal: number };

/**
 * The purchase event's parameters, the same as the browser's (web/app/lib/ga.ts, ga4PurchaseParams): the order number as transaction_id,
 * what was paid in KES as value, the product name as item_name and the size as item_variant. A test holds the two to the same output.
 */
export function ga4ServerPurchaseParams(order: { orderNumber: string; amountPaid: number; voucherCode?: string | null; lines: Ga4OrderLine[] }) {
  return {
    transaction_id: order.orderNumber,
    value: order.amountPaid,
    currency: 'KES',
    shipping: 0,
    tax: 0,
    ...(order.voucherCode ? { coupon: order.voucherCode } : {}),
    items: order.lines.map((line) => {
      const [name, ...variant] = line.description.split(' — ');
      const quantity = line.quantity > 0 ? line.quantity : 1;
      return {
        item_id: line.sku,
        item_name: name.trim(),
        ...(variant.length ? { item_variant: variant.join(' — ').trim() } : {}),
        price: Math.round((line.lineTotal / quantity) * 100) / 100,
        quantity,
      };
    }),
  };
}

const GA_CLIENT_ID = /^\d{1,20}\.\d{1,20}$/;

/**
 * The client id the event goes under. The shopper's own (saved at checkout) when there is one, so GA sees the browser's purchase and this
 * one as the same visitor's and keeps one of them. Otherwise one made from the order number: steady across retries, so a resend is still
 * one visitor and one transaction.
 */
export function ga4ClientIdFor(order: { orderNumber: string; gaClientId?: string | null }) {
  if (order.gaClientId && GA_CLIENT_ID.test(order.gaClientId)) return order.gaClientId;
  const digest = createHash('sha256').update(`drip-order:${order.orderNumber}`).digest();
  return `${digest.readUInt32BE(0)}.${digest.readUInt32BE(4)}`;
}

const GA_SESSION_ID = /^\d{6,20}$/;

export type Ga4ServerOrder = {
  orderNumber: string;
  amountPaid: number;
  voucherCode?: string | null;
  gaClientId?: string | null;
  /** The visit the sale came from, when known (a WhatsApp order code): GA then credits that session's source, not just the visitor. */
  gaSessionId?: string | null;
  lines: Ga4OrderLine[];
};

/** The Measurement Protocol request body for one paid order. */
export function ga4PurchaseBody(order: Ga4ServerOrder) {
  // A session id only means something with the visitor's own client id: under the made-up one it would point at nobody's visit.
  const ownClient = Boolean(order.gaClientId && GA_CLIENT_ID.test(order.gaClientId));
  const sessionId = ownClient && order.gaSessionId && GA_SESSION_ID.test(order.gaSessionId) ? order.gaSessionId : null;
  return {
    client_id: ga4ClientIdFor(order),
    non_personalized_ads: false,
    events: [{
      name: 'purchase',
      params: { ...ga4ServerPurchaseParams(order), ...(sessionId ? { session_id: sessionId } : {}), engagement_time_msec: 1 },
    }],
  };
}
