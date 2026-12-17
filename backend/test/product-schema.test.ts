import assert from 'node:assert/strict';
import { test } from 'node:test';
import { productOffers, productRating } from '../../web/app/lib/product-schema';

const url = 'https://dripemporium.store/shop/air-force-1-white';
const seller = 'https://dripemporium.store/#organization';
const size = (name: string, inStock: boolean, priceKes = 4000) => ({ sku: `AF1-${name}`, name, priceKes, inStock, canOrder: true });

test('one Offer per size, each with its price in KES and its own stock', () => {
  const offers = productOffers([size('EUR 41', true), size('EUR 42', false, 4200)], url, seller);
  assert.deepEqual(offers, [
    { '@type': 'Offer', sku: 'AF1-EUR 41', name: 'EUR 41', price: 4000, priceCurrency: 'KES', availability: 'https://schema.org/InStock', itemCondition: 'https://schema.org/NewCondition', url, seller: { '@id': seller } },
    { '@type': 'Offer', sku: 'AF1-EUR 42', name: 'EUR 42', price: 4200, priceCurrency: 'KES', availability: 'https://schema.org/OutOfStock', itemCondition: 'https://schema.org/NewCondition', url, seller: { '@id': seller } },
  ]);
});

test('made-to-order products say PreOrder off the shelf, matching their feed', () => {
  assert.equal(productOffers([size('M', false)], url, seller, 'PreOrder')[0].availability, 'https://schema.org/PreOrder');
});

test('a size with no price is left out rather than offered at zero', () => {
  assert.equal(productOffers([size('EUR 40', true, 0), size('EUR 41', true)], url, seller).length, 1);
});

test('a rating only when the page shows the reviews', () => {
  assert.deepEqual(productRating(undefined), {});
  assert.deepEqual(productRating({ visible: false, count: 2, average: null, distribution: null, minToShow: 3, items: [] }), {});
  const shown = productRating({
    visible: true, count: 3, average: 4.7, distribution: [0, 0, 0, 1, 2], minToShow: 3,
    items: [{ id: 'r1', rating: 5, title: null, body: 'Great fit', displayName: 'Wanjiru K.', verified: true, createdAt: '2026-12-01T10:00:00Z', reply: null, repliedAt: null }],
  }) as any;
  assert.deepEqual(shown.aggregateRating, { '@type': 'AggregateRating', ratingValue: 4.7, reviewCount: 3, bestRating: 5, worstRating: 1 });
  assert.equal(shown.review[0].datePublished, '2026-12-01');
  assert.equal('name' in shown.review[0], false);
});
