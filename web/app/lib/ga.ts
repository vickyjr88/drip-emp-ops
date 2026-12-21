/**
 * Google Analytics 4 ecommerce events.
 *
 * The gtag snippet that StorefrontAnalytics loads reads its queue from `window.dataLayer`. Events are pushed there directly rather than through
 * `sendGAEvent` from @next/third-parties, which drops an event (with a console warning) when it runs before the GA init script has made the
 * dataLayer: the order confirmation page can report a purchase that early. A queued event is sent once gtag.js loads.
 *
 * gtag only acts on `arguments` objects, never on plain arrays, hence `push(arguments)`.
 */

declare global {
  interface Window {
    dataLayer?: unknown[];
  }
}

function gtag(..._args: unknown[]) {
  if (!process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID || typeof window === 'undefined') return;
  window.dataLayer = window.dataLayer || [];
  // eslint-disable-next-line prefer-rest-params
  window.dataLayer.push(arguments);
}

export type Ga4PurchaseLine = {
  sku: string;
  /** "Product — Variant", as the order line stores it. */
  description: string;
  quantity: number;
  lineTotal: number;
};

export type Ga4Item = {
  item_id: string;
  item_name: string;
  item_variant?: string;
  price: number;
  quantity: number;
};

/** One order line as a GA4 item. The price is per unit, after any offer, as GA multiplies it by quantity. */
export function ga4Item(line: Ga4PurchaseLine): Ga4Item {
  const [name, ...variant] = line.description.split(' — ');
  const quantity = line.quantity > 0 ? line.quantity : 1;
  return {
    item_id: line.sku,
    item_name: name.trim(),
    ...(variant.length ? { item_variant: variant.join(' — ').trim() } : {}),
    price: Math.round((line.lineTotal / quantity) * 100) / 100,
    quantity,
  };
}

/** The purchase event's parameters. `value` is what was paid, in KES, so GA revenue matches the till. */
export function ga4PurchaseParams(order: {
  orderNumber: string;
  amountPaid: number;
  voucherCode?: string | null;
  lines: Ga4PurchaseLine[];
}) {
  return {
    transaction_id: order.orderNumber,
    value: order.amountPaid,
    currency: 'KES',
    shipping: 0,
    tax: 0,
    ...(order.voucherCode ? { coupon: order.voucherCode } : {}),
    items: order.lines.map(ga4Item),
  };
}

/**
 * A paid order. GA itself ignores a second purchase with the same transaction_id, and the confirmation page also guards with sessionStorage,
 * so a refresh or a revisit is not counted twice.
 */
export function trackGa4Purchase(order: Parameters<typeof ga4PurchaseParams>[0]) {
  gtag('event', 'purchase', ga4PurchaseParams(order));
}

/**
 * The shopping steps before a purchase. GA4 had none of these: only `purchase` was ever sent, so its funnel and item reports were empty
 * (Meta, X and TikTok had them all along). Same item names as `purchase` (the product name, the size as the variant), so one product
 * lines up across views, carts and sales.
 */

/** A product or watch page is opened. Once per landing, not per size tap. */
export function ga4ViewItemParams(product: { id: string; name: string; price: number; brand?: string | null; category?: string | null }) {
  const price = Number.isFinite(product.price) && product.price > 0 ? product.price : 0;
  return {
    currency: 'KES',
    value: price,
    items: [{
      item_id: product.id,
      item_name: product.name,
      ...(product.brand ? { item_brand: product.brand } : {}),
      ...(product.category ? { item_category: product.category } : {}),
      price,
      quantity: 1,
    }],
  };
}
export function trackGa4ViewItem(product: Parameters<typeof ga4ViewItemParams>[0]) {
  gtag('event', 'view_item', ga4ViewItemParams(product));
}

export type Ga4CartLine = { sku: string; name: string; size?: string | null; priceKes: number; quantity?: number };

const cartItem = (line: Ga4CartLine): Ga4Item => ({
  item_id: line.sku,
  item_name: line.name,
  ...(line.size ? { item_variant: line.size } : {}),
  price: line.priceKes,
  quantity: line.quantity && line.quantity > 0 ? line.quantity : 1,
});

/** A size is added to the cart. */
export function ga4AddToCartParams(line: Ga4CartLine) {
  const item = cartItem(line);
  return { currency: 'KES', value: item.price * item.quantity, items: [item] };
}
export function trackGa4AddToCart(line: Ga4CartLine) {
  gtag('event', 'add_to_cart', ga4AddToCartParams(line));
}

/** The cart (which is also the checkout form) is opened with something in it. `value` is the basket before any voucher. */
export function ga4BeginCheckoutParams(lines: Ga4CartLine[], value: number) {
  return { currency: 'KES', value, items: lines.map(cartItem) };
}
export function trackGa4BeginCheckout(lines: Ga4CartLine[], value: number) {
  gtag('event', 'begin_checkout', ga4BeginCheckoutParams(lines, value));
}
