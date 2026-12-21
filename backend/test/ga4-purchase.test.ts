import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ga4Item, ga4PurchaseParams } from '../../web/app/lib/ga';

test('a paid order becomes a GA4 purchase in KES with its order number as transaction_id', () => {
  const params = ga4PurchaseParams({
    orderNumber: 'DE-10234',
    amountPaid: 6700,
    voucherCode: 'XMAS300',
    lines: [
      { sku: 'AF1-WHT-42', description: 'Nike Air Force 1 — White / 42', quantity: 1, lineTotal: 4000 },
      { sku: 'SOCK-BLK', description: 'Crew Socks — Black', quantity: 3, lineTotal: 3000 },
    ],
  });
  assert.equal(params.transaction_id, 'DE-10234');
  assert.equal(params.value, 6700);
  assert.equal(params.currency, 'KES');
  assert.equal(params.coupon, 'XMAS300');
  assert.deepEqual(params.items, [
    { item_id: 'AF1-WHT-42', item_name: 'Nike Air Force 1', item_variant: 'White / 42', price: 4000, quantity: 1 },
    { item_id: 'SOCK-BLK', item_name: 'Crew Socks', item_variant: 'Black', price: 1000, quantity: 3 },
  ]);
});

test('no coupon key when no voucher was used', () => {
  const params = ga4PurchaseParams({ orderNumber: 'DE-1', amountPaid: 100, voucherCode: null, lines: [] });
  assert.equal('coupon' in params, false);
  assert.deepEqual(params.items, []);
});

test('a line without a variant keeps the whole description as its name', () => {
  assert.deepEqual(ga4Item({ sku: 'X', description: 'Gift card', quantity: 2, lineTotal: 1001 }), {
    item_id: 'X', item_name: 'Gift card', price: 500.5, quantity: 2,
  });
});

test('the steps before a purchase: view_item, add_to_cart and begin_checkout, in KES, named like the purchase items', async () => {
  const { ga4ViewItemParams, ga4AddToCartParams, ga4BeginCheckoutParams } = await import('../../web/app/lib/ga');
  assert.deepEqual(ga4ViewItemParams({ id: 'p1', name: 'Air Max 90 Black', price: 3800, brand: 'Nike', category: 'Sneakers' }), {
    currency: 'KES', value: 3800,
    items: [{ item_id: 'p1', item_name: 'Air Max 90 Black', item_brand: 'Nike', item_category: 'Sneakers', price: 3800, quantity: 1 }],
  });
  // A product with no price yet is reported at zero, never NaN.
  assert.equal(ga4ViewItemParams({ id: 'p2', name: 'X', price: Number.NaN }).value, 0);
  assert.deepEqual(ga4AddToCartParams({ sku: 'AM90-BLK-42', name: 'Air Max 90 Black', size: 'EUR 42', priceKes: 3800, quantity: 2 }), {
    currency: 'KES', value: 7600,
    items: [{ item_id: 'AM90-BLK-42', item_name: 'Air Max 90 Black', item_variant: 'EUR 42', price: 3800, quantity: 2 }],
  });
  const checkout = ga4BeginCheckoutParams([
    { sku: 'AM90-BLK-42', name: 'Air Max 90 Black', size: 'EUR 42', priceKes: 3800, quantity: 1 },
    { sku: 'W-1', name: 'Curren 8407', size: '', priceKes: 3000, quantity: 1 },
  ], 6800);
  assert.equal(checkout.value, 6800);
  assert.deepEqual(checkout.items.map((i) => i.item_id), ['AM90-BLK-42', 'W-1']);
  assert.equal('item_variant' in checkout.items[1], false);
});

test('an event waits for the GA config command, then queues as gtag arguments', async () => {
  process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID = 'G-TEST';
  const { trackGa4AddToCart, gaConfigured } = await import('../../web/app/lib/ga');
  const args = function (..._a: unknown[]) { return arguments; } as (...a: unknown[]) => IArguments;
  // The live bug: view_item ahead of js/config.
  assert.equal(gaConfigured([args('set', 'developer_id', true), args('event', 'view_item', {})]), false);
  assert.equal(gaConfigured([args('js', new Date()), args('config', 'G-TEST'), { event: 'gtm.dom' }]), true);
  assert.equal(gaConfigured(undefined), false);

  const g = globalThis as any;
  g.window = { dataLayer: [args('js', new Date()), args('config', 'G-TEST')] };
  trackGa4AddToCart({ sku: 'S', name: 'Shoe', size: 'EUR 41', priceKes: 3500 });
  const entry = g.window.dataLayer[2];
  assert.equal(Object.prototype.toString.call(entry), '[object Arguments]');
  assert.equal(entry[0], 'event');
  assert.equal(entry[1], 'add_to_cart');
  delete g.window;
});

// ---- Server-side purchase (Measurement Protocol) ----
import { gaClientIdFromCookie } from '../../web/app/lib/ga';
import { ga4ClientIdFor, ga4PurchaseBody, ga4ServerPurchaseParams } from '../src/ga4-conversion/ga4-purchase';
import { Ga4ConversionService } from '../src/ga4-conversion/ga4-conversion.service';
import { invalidCredential, findCredentialField } from '../src/credentials/credential-catalog';

const paidOrder = {
  orderNumber: 'DE-10234',
  amountPaid: 6700,
  voucherCode: 'XMAS300',
  lines: [
    { sku: 'AF1-WHT-42', description: 'Nike Air Force 1 — White / 42', quantity: 1, lineTotal: 4000 },
    { sku: 'SOCK-BLK', description: 'Crew Socks — Black', quantity: 3, lineTotal: 3000 },
  ],
};

test("the server's purchase parameters are the browser's, so GA can match the two", () => {
  assert.deepEqual(ga4ServerPurchaseParams(paidOrder), ga4PurchaseParams(paidOrder));
  const noVoucher = { ...paidOrder, voucherCode: null, lines: [{ sku: 'X', description: 'Plain tee', quantity: 0, lineTotal: 500 }] };
  assert.deepEqual(ga4ServerPurchaseParams(noVoucher), ga4PurchaseParams(noVoucher));
});

test("the shopper's own GA client id is used when checkout saved one", () => {
  assert.equal(ga4ClientIdFor({ orderNumber: 'DE-1', gaClientId: '123456789.1700000000' }), '123456789.1700000000');
});

test('without one, the client id is made from the order number and is the same every time', () => {
  const a = ga4ClientIdFor({ orderNumber: 'DE-1', gaClientId: null });
  assert.match(a, /^\d+\.\d+$/);
  assert.equal(ga4ClientIdFor({ orderNumber: 'DE-1' }), a);
  assert.notEqual(ga4ClientIdFor({ orderNumber: 'DE-2' }), a);
  assert.equal(ga4ClientIdFor({ orderNumber: 'DE-1', gaClientId: 'not-a-ga-id' }), a);
});

test('the request body is one purchase event under that client id', () => {
  const body = ga4PurchaseBody({ ...paidOrder, gaClientId: '1.2' });
  assert.equal(body.client_id, '1.2');
  assert.equal(body.events.length, 1);
  assert.equal(body.events[0].name, 'purchase');
  assert.equal(body.events[0].params.transaction_id, 'DE-10234');
  assert.equal(body.events[0].params.value, 6700);
});

test('the _ga cookie gives the client id; anything else gives none', () => {
  assert.equal(gaClientIdFromCookie('a=1; _ga=GA1.1.123456789.1700000000; _ga_FN=GS1'), '123456789.1700000000');
  assert.equal(gaClientIdFromCookie('_ga=GA1.2.42.99'), '42.99');
  assert.equal(gaClientIdFromCookie('_gat=1; x_ga=GA1.1.1.2'), undefined);
  assert.equal(gaClientIdFromCookie(''), undefined);
});

function creds(values: Record<string, string>) {
  return { get: (key: string) => values[key] ?? '' };
}

test('nothing is sent until both the measurement ID and the API secret are set', async () => {
  const calls: unknown[] = [];
  const realFetch = globalThis.fetch;
  const realTag = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID;
  delete process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID;
  globalThis.fetch = (async (...args: unknown[]) => { calls.push(args); return new Response(null, { status: 204 }); }) as typeof fetch;
  try {
    assert.equal(await new Ga4ConversionService(creds({ GA4_MEASUREMENT_ID: 'G-ABC123' })).trackPurchase(paidOrder), false);
    assert.equal(await new Ga4ConversionService(creds({ GA4_API_SECRET: 's' })).trackPurchase(paidOrder), false);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = realFetch;
    if (realTag !== undefined) process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID = realTag;
  }
});

test("with only the secret in Settings, the website tag's measurement ID is used", () => {
  const realTag = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID;
  process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID = 'G-0K7239BRD6';
  try {
    const service = new Ga4ConversionService(creds({ GA4_API_SECRET: 's' }));
    assert.equal(service.configured, true);
    assert.equal(new URL(service.url()).searchParams.get('measurement_id'), 'G-0K7239BRD6');
    assert.equal(new URL(new Ga4ConversionService(creds({ GA4_API_SECRET: 's', GA4_MEASUREMENT_ID: 'G-OTHER1' })).url()).searchParams.get('measurement_id'), 'G-OTHER1');
  } finally {
    if (realTag === undefined) delete process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID; else process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID = realTag;
  }
});

test('when set, the purchase is posted to GA with the ID and secret in the address', async () => {
  const calls: { url: string; body: any }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  try {
    const sent = await new Ga4ConversionService(creds({ GA4_MEASUREMENT_ID: 'G-ABC123', GA4_API_SECRET: 'sec ret' })).trackPurchase({ ...paidOrder, gaClientId: '5.6' });
    assert.equal(sent, true);
    assert.equal(calls.length, 1);
    const url = new URL(calls[0].url);
    assert.equal(url.origin + url.pathname, 'https://www.google-analytics.com/mp/collect');
    assert.equal(url.searchParams.get('measurement_id'), 'G-ABC123');
    assert.equal(url.searchParams.get('api_secret'), 'sec ret');
    assert.equal(calls[0].body.client_id, '5.6');
    assert.equal(calls[0].body.events[0].params.transaction_id, 'DE-10234');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('GA being down never throws into the payment', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error('offline'); }) as typeof fetch;
  try {
    assert.equal(await new Ga4ConversionService(creds({ GA4_MEASUREMENT_ID: 'G-ABC123', GA4_API_SECRET: 's' })).trackPurchase(paidOrder), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Settings accepts a G- measurement ID and refuses anything else', () => {
  const field = findCredentialField('GA4_MEASUREMENT_ID')!;
  assert.equal(invalidCredential(field, 'G-TKG4ZZ9V2B'), null);
  assert.notEqual(invalidCredential(field, 'UA-123-1'), null);
  assert.ok(findCredentialField('GA4_API_SECRET')?.secret);
});
