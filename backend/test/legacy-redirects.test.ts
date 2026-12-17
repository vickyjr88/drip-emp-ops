import assert from 'node:assert/strict';
import { test } from 'node:test';
import { legacyHostTarget, legacyPath, shopProductSlug } from '../../web/app/lib/legacy-redirects';

const split = (url: string): [string, URLSearchParams] => {
  const [path, query = ''] = url.split('?');
  return [path, new URLSearchParams(query)];
};
const resolve = (url: string) => legacyPath(...split(url));
const viaHost = (host: string, url: string) => legacyHostTarget(host, ...split(url));

/** Every URL in the old OpenCart sitemap (old.dripemporium.store/sitemap.xml, read 2026-12-17). */
const OLD_SITEMAP = ["/", "/en-gb/catalog/sneakers", "/en-gb/catalog/boots", "/en-gb/catalog/casuals", "/en-gb/catalog/sandals", "/en-gb/catalog/officials", "/en-gb/catalog/Cleaning-Agents", "/en-gb/product/Air-Force-1", "/en-gb/product/Air-Force-1-Black", "/en-gb/product/AF1-Custom-Blue", "/en-gb/product/AF1-Custom-Brown", "/en-gb/product/AF1-Custom-Valentine", "/en-gb/product/Adidas-Campus-Black", "/en-gb/product/Adidas-Campus-Black-White", "/en-gb/product/Adidas-Campus-Grey", "/en-gb/product/Adidas-Campus-Grey-White", "/en-gb/product/Air-Max-90-Black-Grey", "/en-gb/product/Adidas-Casual-Black", "/en-gb/product/Adidas-Casual-Grey", "/en-gb/product/Adidas-Casual-White", "/en-gb/product/Adidas-Samba-Black-White", "/en-gb/product/Adidas-Samba-Orange", "/en-gb/product/Adidas-Samba-White", "/en-gb/product/Boss-Casual-Black", "/en-gb/product/Boss-Casual-Blue", "/en-gb/product/Boss-Casual-Coffee", "/en-gb/product/Boss-Casual-Grey", "/en-gb/product/Timberland-Casual-blue", "/en-gb/product/Timberland-Coffee", "/en-gb/product/Italian-Kanly-Black", "/en-gb/product/Italian-Kanly-Brown", "/en-gb/product/Laced-Patterned-Black", "/en-gb/product/Laced-Patterned-Brown", "/en-gb/product/Moccasins-Black", "/en-gb/product/Moccasins-Brown", "/en-gb/product/Huayi-sandals", "/en-gb/product/foam-cleaner", "/en-gb?route=information/about", "/en-gb?route=information/delivery", "/en-gb/information/terms", "/en-gb?route=information/privacy", "/en-gb?route=information/contact", "/en-gb?route=information/faq", "/en-gb/brands", "/en-gb?route=product/special", "/en-gb?route=account/register", "/en-gb?route=account/login"];

/** Pages that exist on the new site, so a redirect never lands on a 404. */
const LIVE = new Set(['/', '/shop', '/about', '/contact', '/faq', '/privacy', '/delivery', '/terms', '/affiliate', '/cart',
  '/account/login', '/account/signup', '/shop/category/sneakers', '/shop/category/casuals', '/shop/category/officials']);

test('every old sitemap URL reaches a live page of the new site in one step', () => {
  for (const url of OLD_SITEMAP) {
    const target = viaHost('old.dripemporium.store', url);
    assert.ok(LIVE.has(target), `${url} -> ${target}`);
  }
});

test('old information pages and categories map one to one', () => {
  assert.equal(resolve('/en-gb?route=information/about'), '/about');
  assert.equal(resolve('/en-gb?route=account/register'), '/account/signup');
  assert.equal(resolve('/en-gb/information/about-us'), '/about');
  assert.equal(resolve('/en-gb/information/affiliate'), '/affiliate');
  assert.equal(resolve('/en-gb/catalog/Sneakers'), '/shop/category/sneakers');
  assert.equal(resolve('/en-gb/catalog/boots'), '/shop', 'a retired category goes to the shop');
  assert.equal(resolve('/en-gb/product/Air-Force-1'), '/shop');
  assert.equal(resolve('/en-gb'), '/');
  assert.equal(resolve('/index.php?route=product/product&product_id=50'), '/shop');
});

test('/shop?category=x goes to the category page with no query left over', () => {
  assert.equal(resolve('/shop?category=sneakers'), '/shop/category/sneakers');
  assert.equal(resolve('/shop?category=sneakers&size=42'), '/shop/category/sneakers');
  assert.equal(resolve('/shop?category=all'), null, '"all" stays a /shop filter');
  assert.equal(resolve('/shop'), null);
  assert.equal(resolve('/shop?size=42'), null);
  assert.equal(resolve('/shop?category=<script>'), null, 'nothing odd is echoed into a redirect');
});

test('pages of the new site are not redirected', () => {
  for (const url of ['/', '/shop/air-force-1-white', '/watches/bagolee-automatic-watches', '/blog/x', '/shop/category/sneakers']) {
    assert.equal(resolve(url), null, url);
  }
});

test('www keeps its path and query; old. sends unknown addresses to the shop', () => {
  assert.equal(viaHost('www.dripemporium.store', '/shop/air-force-1-white'), '/shop/air-force-1-white');
  assert.equal(viaHost('www.dripemporium.store', '/shop?size=42'), '/shop?size=42');
  assert.equal(viaHost('www.dripemporium.store', '/shop?category=casuals'), '/shop/category/casuals');
  assert.equal(viaHost('www.dripemporium.store', '/'), '/');
  assert.equal(viaHost('old.dripemporium.store', '/'), '/');
  assert.equal(viaHost('old.dripemporium.store', '/image/catalog/logo.png'), '/shop');
});

test('a /shop/<slug> address is recognised so a moved watch can skip a hop', () => {
  assert.equal(shopProductSlug('/shop/bagolee-automatic-watches'), 'bagolee-automatic-watches');
  assert.equal(shopProductSlug('/shop/category/sneakers'), null);
  assert.equal(shopProductSlug('/shop'), null);
});
