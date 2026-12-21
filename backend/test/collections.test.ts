import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCollections, collectionFaqs, collectionTitle, isIndexable, NO_BRAND_PAGE } from '../../web/app/lib/collections';

const product = (name: string, brand: string, priceKes: number, inStock: boolean, category = 'Sneakers') => ({
  id: name, slug: name.toLowerCase().replace(/\W+/g, '-'), name, brand, category: { name: category, slug: category.toLowerCase() },
  priceFrom: priceKes, priceTo: priceKes, anyInStock: inStock, imageUrls: [],
  variants: [{ sku: `${name}-42`, size: 'EUR 42', priceKes, inStock, canOrder: true }],
});

const catalogue = [
  product('Air Max 90 Black', 'Nike', 3800, true),
  product('Air Max 90 Desert', 'Nike', 3800, false),
  product('Air Max 97 Holy Water', 'Nike', 3700, false),
  product('Airmax 97 White/Black', 'Nike', 3700, false),
  product("Kids' Airmax 97", 'Nike', 3500, false, 'Kids Kicks'),
  product('New Balance 530 Black White', 'New Balance', 3500, true),
  product('New Balance 530 Pink', 'New Balance', 3500, false),
  product('New Balance 327 Ivory', 'New Balance', 3800, true),
  product('New Balance 9060 Black', 'New Balance', 4200, false),
  product('New Balance 9060 Atmos', 'New Balance', 4200, false),
  product('Versace Glitters', 'Versace', 5000, false),
  product('Versace Two', 'Versace', 5000, false),
  product('Versace Three', 'Versace', 5000, false),
] as any[];

const bySlug = (slug: string) => buildCollections(catalogue).find((c) => c.kind === 'collection' && c.slug === slug);

test('new model pages pick up the right products, spelled either way', () => {
  assert.deepEqual(bySlug('air-max-90')!.products.map((p) => p.name), ['Air Max 90 Black', 'Air Max 90 Desert']);
  assert.deepEqual(bySlug('air-max-97')!.products.map((p) => p.name), ['Air Max 97 Holy Water', 'Airmax 97 White/Black', "Kids' Airmax 97"]);
  assert.equal(bySlug('new-balance-530')!.products.length, 2);
  assert.equal(bySlug('new-balance-9060')!.products.length, 2);
  // A single 327 is a page, but too thin to index.
  assert.equal(bySlug('new-balance-327')!.products.length, 1);
  assert.equal(isIndexable(bySlug('new-balance-327')!), false);
  assert.equal(isIndexable(bySlug('air-max-90')!), true);
  // The Air Max 90 page does not swallow the Air Max 97s, and the Air Max page still has them all.
  assert.equal(bySlug('air-max')!.products.length, 5);
});

test('titles carry the live starting price', () => {
  assert.equal(collectionTitle(bySlug('air-max-90')!), 'Nike Air Max 90 Price in Kenya: From KSh 3,800');
  assert.equal(collectionTitle(bySlug('new-balance-9060')!), 'New Balance 9060 Price in Kenya: From KSh 4,200');
});

test('a model with nothing on the shelf says so plainly', () => {
  const stock = collectionFaqs(bySlug('new-balance-9060')!).find((f) => f.question.startsWith('Which'))!;
  assert.match(stock.answer, /None are on the shelf right now/);
  const aliased = collectionFaqs(bySlug('air-max-90')!).find((f) => f.question.startsWith('Which'))!;
  assert.equal(aliased.question, 'Which Air Max 90s do you stock?');
  assert.match(aliased.answer, /1 of 2 are on the shelf/);
});

test('luxury brands still get no brand page', () => {
  assert.equal(buildCollections(catalogue).some((c) => c.kind === 'brand' && c.slug === 'versace'), false);
  assert.equal(NO_BRAND_PAGE.has('patek-philippe'), true);
  assert.equal(NO_BRAND_PAGE.has('new-balance'), false);
});
