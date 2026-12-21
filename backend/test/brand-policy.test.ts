import assert from 'node:assert/strict';
import { test } from 'node:test';
import { feedSafe, isRestrictedBrand, mentionsRestrictedBrand, schemaBrand } from '../../web/app/lib/brand-policy';
import { watchFeedRows } from '../../web/app/lib/watch-feed';

test('brand fields naming a luxury brand are restricted, however they are spelled', () => {
  for (const brand of ['Rolex', 'ROLEX', 'HUBLOT', 'PATEKPHILIPPE', 'Patek Philippe', 'patek-philippe', 'SEIKO', 'Versace', 'Berluti', 'Off-White', 'Louis Vuitton', 'Hermès', 'Lora Piano', 'LORA PIANO']) {
    assert.equal(isRestrictedBrand(brand), true, brand);
  }
  for (const brand of ['Nike', 'Adidas', 'Curren', 'Bagolee', 'Timberland', 'Santoni Milano', '', null, undefined]) {
    assert.equal(isRestrictedBrand(brand), false, String(brand));
  }
});

test('names are matched on whole words only', () => {
  for (const name of ['HUBLOT GENEVE', 'Rolex Couple Watches', 'SB Dunk LV', 'YSL  Heels', 'Versace Glitters', 'PATEKPHILIPPE', 'Lora Piano Ladies Loafers']) {
    assert.equal(mentionsRestrictedBrand(name), true, name);
  }
  // "LV" inside a word, "Omega" as part of another word, and ordinary catalogue names are not matches.
  for (const name of ['Air Max 90 Black', 'Nike Shox Black And Silver', 'Converse Pink', 'Silver Velvet Loafer', 'Omegaman Tee', 'CURREN GENTS 8407']) {
    assert.equal(mentionsRestrictedBrand(name), false, name);
  }
});

test('feeds keep ordinary products and drop luxury-named ones', () => {
  assert.equal(feedSafe({ name: 'Air Max 90 Black', brand: 'Nike' }), true);
  assert.equal(feedSafe({ name: 'Laceless Men Official Black', brand: null }), true);
  assert.equal(feedSafe({ name: 'Berluti Smart Casuals', brand: 'Berluti' }), false);
  assert.equal(feedSafe({ name: 'SB Dunk LV', brand: 'Nike' }), false);
  assert.equal(feedSafe({ name: 'YSL  Heels', brand: '' }), false);
});

test('structured data never names a luxury brand as the brand', () => {
  assert.equal(schemaBrand('Nike'), 'Nike');
  assert.equal(schemaBrand(' Curren '), 'Curren');
  assert.equal(schemaBrand('ROLEX'), null);
  assert.equal(schemaBrand(''), null);
  assert.equal(schemaBrand(null), null);
});

test('the watch feed leaves luxury-named watches out', () => {
  const watch = (name: string, brand: string) => ({
    id: name, slug: name.toLowerCase().replace(/\W+/g, '-'), name, brand, description: '', imageUrls: ['https://api.example/w.jpg'],
    variants: [{ id: 'v', sku: `${name}-1`, name: 'Default', priceKes: 3500, inStock: true }],
  });
  const rows = watchFeedRows([watch('CURREN GENTS 8407', 'Curren'), watch('ROLEX', 'ROLEX'), watch('Rolex Couple Watches', 'Rolex'), watch('HUBLOT GENEVE', 'HUBLOT')] as any, 'https://dripemporium.store');
  assert.deepEqual(rows.map((r) => r.title), ['CURREN GENTS 8407']);
});
