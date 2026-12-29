import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PlanProduct, bySize, decideRange, planSizes, sizeNumber, skuFor } from '../src/catalogue/size-range';

const eur = (...n: number[]) => n.map((x) => `EUR ${x}`);
const range = (category: string, ...n: number[]) => {
  const d = decideRange({ category, sizes: eur(...n) });
  return d.status === 'clear' ? d.range.label : `unclear: ${d.reason}`;
};

test('sizes are read from the stored label', () => {
  assert.deepEqual(['EUR 42', 'EUR42', '42', 'One size', null].map(sizeNumber), [42, 42, 42, null, null]);
});

test('the smallest listed range holding every size on file', () => {
  assert.equal(range('Sneakers', 40, 41, 42, 45), '40-45');
  assert.equal(range('Casuals', 39, 40, 44), '39-45');
  assert.equal(range('Sneakers', 36, 40, 45), '36-45');
  assert.equal(range('Sneakers', 38, 45), '36-45', 'only 36-45 holds a 38 and a 45');
  assert.equal(range('Sneakers', 36, 42), '36-42');
  assert.equal(range('Sneakers', 38, 42), '36-42');
  assert.equal(range('Officials', 40, 44), '40-45');
  assert.equal(range('Sneakers', 37, 43), '36-45');
});

test("ladies' shoes take 36-42 when their sizes allow", () => {
  assert.equal(range("Ladies' Shoes", 37, 41), '36-42');
  assert.equal(range("Ladies' Shoes", 40, 45), '40-45');
});

test('kids shoes get every kids size', () => {
  const d = decideRange({ category: 'Kids Kicks', sizes: eur(28, 30, 35) });
  assert.equal(d.status, 'clear');
  assert.deepEqual(d.status === 'clear' && d.sizes, [25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35]);
});

test('anything the sizes cannot settle is left for a person', () => {
  assert.match(range('Sneakers', 39, 46), /fit none/);
  assert.match(range('Sneakers', 41, 45), /39 or 40/);
  assert.match(range('Officials', 39, 40), /equally/);
  assert.match(range('Sneakers', 36, 40), /likely 36-42/);
  assert.match(decideRange({ category: 'Sneakers', sizes: [] }).status, /unclear/);
});

test('sizes are shown in size order, not name order', () => {
  const sorted = bySize([{ size: 'EUR 42' }, { size: 'EUR 36' }, { size: 'EUR 40' }]).map((v) => v.size);
  assert.deepEqual(sorted, ['EUR 36', 'EUR 40', 'EUR 42']);
  const sizeless = [{ size: null, name: 'Gold' }, { size: null, name: 'Black' }];
  assert.deepEqual(bySize(sizeless), sizeless, 'no sizes: left as they came');
});

test('new SKUs follow the siblings', () => {
  assert.equal(skuFor(['ADDS-CMP-BLK-EUR38'], 'ADDS-CMP-BLK', 44, new Set()), 'ADDS-CMP-BLK-EUR44');
  assert.equal(skuFor(['ODD-1'], 'ODD', 44, new Set()), 'ODD-EUR44');
  assert.equal(skuFor(['X-EUR40'], 'X', 41, new Set(['X-EUR41'])), 'X-EUR41-2');
});

test('the plan adds missing sizes priced like their siblings, switches on in-range sizes, and skips the unclear', () => {
  const v = (id: string, size: number, extra: Partial<PlanProduct['variants'][0]> = {}) => ({
    id, sku: `NB-EUR${size}`, name: `EUR ${size}`, size: `EUR ${size}`, isActive: true, isDropShip: false,
    priceKes: 4000, resellerPriceKes: 3500, wholesalePriceKes: null, costKes: 1800, attributes: { size: `EUR ${size}` }, quantity: 1, ...extra,
  });
  const products: PlanProduct[] = [
    { id: 'p1', slug: 'nb', sku: 'NB', name: 'NB 550', category: 'Sneakers', isActive: true,
      variants: [v('a', 40), v('b', 41), v('c', 42, { isActive: false, quantity: 0 }), v('d', 44, { priceKes: 4500 }), v('e', 45)] },
    { id: 'p2', slug: 'tn', sku: 'TN', name: 'TN', category: 'Sneakers', isActive: true, variants: [v('f', 41), v('g', 43)] },
    { id: 'p3', slug: 'old', sku: 'OLD', name: 'Old', category: 'Sneakers', isActive: false, variants: [v('h', 40)] },
    { id: 'p4', slug: 'w', sku: 'W', name: 'Watch', category: 'Watches', isActive: true, variants: [{ ...v('i', 0), size: null, attributes: null }] },
  ];
  const plan = planSizes(products, new Set(['NB-EUR40']));
  assert.equal(plan.products, 2, 'inactive and sizeless products are not planned');
  assert.deepEqual(plan.create.map((c) => [c.sku, c.name, c.priceKes, c.resellerPriceKes, c.costKes]), [['NB-EUR43', 'EUR 43', 4000, 3500, 1800]]);
  assert.deepEqual(plan.reactivate.map((r) => r.variantId), ['c']);
  assert.deepEqual(plan.unclear.map((u) => u.product.name), ['TN']);
});
