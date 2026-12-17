/**
 * Where an old address now lives, worked out in one step so every old URL reaches its page in a single 301.
 *
 * Two kinds of old address:
 * - The old OpenCart storefront's (old.dripemporium.store, and the same paths once served here): `/en-gb/...` SEO URLs and `?route=...`
 *   query URLs. Its sitemap (old.dripemporium.store/sitemap.xml) is the list of what Google indexed; every URL in it is covered (see the test).
 *   Information pages and the categories that still exist map one to one. Old product URLs go to /shop: the catalogue was rebuilt and an old
 *   product slug says nothing reliable about a new one.
 * - `/shop?category=x`: the shop's own filter link. `/shop/category/x` is the indexable page for it. The redirect drops the query, which the
 *   next.config rule it replaces carried along (`/shop/category/x?category=x`).
 *
 * Used by middleware.ts, which answers with a 301 (next.config redirects answer 308, and cannot drop a matched query key).
 */

/** `/en-gb/information/<slug>`: both shapes the old site served, found by probing it (the sitemap lists only the ?route= form). */
const INFORMATION_PAGES: Record<string, string> = {
  terms: '/terms',
  about: '/about',
  'about-us': '/about',
  delivery: '/delivery',
  'delivery-information': '/delivery',
  shipping: '/delivery',
  privacy: '/privacy',
  'privacy-policy': '/privacy',
  // The old page is a copy of the terms that mentions the affiliate programme; a visitor following it wants the programme.
  affiliate: '/affiliate',
};

/** OpenCart's `?route=` values. Anything not listed falls back like any other old address. */
const ROUTES: Record<string, string> = {
  'common/home': '/',
  'information/about': '/about',
  'information/contact': '/contact',
  'information/faq': '/faq',
  'information/privacy': '/privacy',
  'information/delivery': '/delivery',
  'information/terms': '/terms',
  'account/login': '/account/login',
  'account/register': '/account/signup',
  'checkout/cart': '/cart',
  // "Find Your Favorite Brand", specials, search, products and categories: no one-to-one page, so the shop.
  'product/manufacturer': '/shop',
  'product/special': '/shop',
  'product/search': '/shop',
  'product/product': '/shop',
  'product/category': '/shop',
};

/** Old categories that still exist go to their own page; retired ones (boots, sandals, Cleaning-Agents) to /shop. */
const CATEGORIES = new Set(['sneakers', 'casuals', 'officials']);

/**
 * The new path for an old address, or null when the address is not an old one.
 * `pathname` without the query; `params` the query.
 */
export function legacyPath(pathname: string, params: URLSearchParams): string | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;

  if (path === '/shop') {
    const category = params.get('category');
    if (category && category !== 'all' && /^[a-z0-9-]+$/i.test(category)) return `/shop/category/${category.toLowerCase()}`;
    return null;
  }

  if (path === '/en-gb' || path === '/index.php') {
    const route = params.get('route');
    if (route && ROUTES[route]) return ROUTES[route];
    return '/';
  }

  const info = path.match(/^\/en-gb\/information\/([^/]+)$/);
  if (info) return INFORMATION_PAGES[info[1].toLowerCase()] ?? '/shop';

  const category = path.match(/^\/en-gb\/catalog\/([^/]+)$/);
  if (category && CATEGORIES.has(category[1].toLowerCase())) return `/shop/category/${category[1].toLowerCase()}`;

  if (path.startsWith('/en-gb/')) return '/shop';
  return null;
}

/** A path that may be a watch's old address: watches moved from /shop/<slug> to /watches/<slug>. */
export function shopProductSlug(pathname: string): string | null {
  const match = pathname.match(/^\/shop\/([a-z0-9-]+)\/?$/i);
  return match ? match[1] : null;
}

export const CANONICAL_ORIGIN = 'https://dripemporium.store';
/** Set by nginx on requests for www.dripemporium.store and old.dripemporium.store, which are proxied here only to be redirected. */
export const LEGACY_HOST_HEADER = 'x-legacy-host';

/**
 * Where a request for another host (www. or old.) belongs on the main host. Old-storefront addresses resolve through legacyPath; a www
 * address keeps its path and query; an old. address that is not a known old URL goes to the home page or the shop, since that host only
 * ever served the OpenCart store.
 */
export function legacyHostTarget(host: string, pathname: string, params: URLSearchParams): string {
  const resolved = legacyPath(pathname, params);
  if (resolved) return resolved;
  if (host.startsWith('old.')) return pathname === '/' ? '/' : '/shop';
  const query = params.toString();
  return `${pathname}${query ? `?${query}` : ''}`;
}
