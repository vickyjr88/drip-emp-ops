/**
 * The public catalogue, as the storefront sees it.
 *
 * Deliberately mirrors what the API returns and nothing more: the shop window
 * has no business knowing cost, trade pricing or per-branch quantities, so
 * those never appear in these types either -- except a logged-in reseller or
 * wholesale customer's own tier price, which the API includes only for the
 * customer it belongs to (verified server-side from their bearer token), and
 * which surfaces here as `retailPriceKes`/`retailPriceFrom` for comparison.
 */

const BROWSER_API = (process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3100').replace(/\/$/, '');
const SERVER_API = (process.env.INTERNAL_API_BASE_URL || BROWSER_API).replace(/\/$/, '');
const API = typeof window === 'undefined' ? SERVER_API : BROWSER_API;

export type ShopVariant = {
  id: string;
  sku: string;
  /** The staff-entered variant name/label, e.g. "UK 8 / Black" -- always
   *  present, unlike size below. */
  name: string;
  /** The category's size-like attribute value (e.g. "EUR 42", "M"), when
   *  the category has one. Null for a category with none -- Watches and
   *  Perfumes have no size at all, so every variant there is null. */
  size: string | null;
  priceKes: number;
  /** Retail before the markdown. Null when nothing is discounted. */
  wasPriceKes?: number | null;
  offerLabel?: string | null;
  /** Present only for a logged-in reseller/wholesale viewer: retail, for
   *  comparison against the tier price now in priceKes. Null otherwise. */
  retailPriceKes?: number | null;
  /** Availability, not a count. */
  inStock: boolean;
  /** Always true today: out-of-shelf sizes are still orderable, sourced from the supplier. */
  canOrder: boolean;
};

/** A review as the shop window may show it: a name and initial, the stars, the words, and whether it was a verified purchase. Nothing about who wrote it. */
export type PublicReview = {
  id: string;
  rating: number;
  title: string | null;
  body: string;
  displayName: string;
  verified: boolean;
  createdAt: string;
  reply: string | null;
  repliedAt: string | null;
};

/**
 * A product's reviews. `visible` is false until the product has enough approved reviews: until then there is no list, no average and no spread of
 * stars, only how many there are, and the page offers to take a review instead of showing a thin one.
 */
export type ProductReviews = {
  visible: boolean;
  count: number;
  average: number | null;
  distribution: number[] | null;
  minToShow: number;
  items: PublicReview[];
};

export type ShopProduct = {
  /** Set when any size is discounted, so a card can badge itself. */
  onOffer?: boolean;
  offerLabel?: string | null;
  id: string;
  slug: string;
  name: string;
  brand?: string | null;
  description?: string | null;
  imageUrls: string[];
  category?: { name: string; slug: string } | null;
  /** Top-level ancestor of `category` -- "Shoes" for a product filed under
   *  Sneakers, or the same as `category` when it has no parent (Watches).
   *  Only present in the /shop list response; used to group an unfiltered
   *  ("All", or a category-less search) view by top-level category. */
  parentCategory?: { name: string; slug: string } | null;
  /** Merchant-picked for the "Featured" rail, not the per-product hero image. */
  isFeatured?: boolean;
  /** When the listing last changed (the sitemap's lastmod). */
  updatedAt?: string;
  variants: ShopVariant[];
  priceFrom: number;
  priceTo: number;
  /** Product-level retail comparison price, mirroring priceFrom. Present only
   *  for a logged-in reseller/wholesale viewer. */
  retailPriceFrom?: number | null;
  sizesInStock: string[];
  anyInStock: boolean;
  related?: ShopProduct[];
  /** Present on a product's own page only. */
  reviews?: ProductReviews;
};

export type ShopCategory = { name: string; slug: string; productCount: number; isTopLevel: boolean };
export type ShopStore = { code: string; name: string; location?: string | null };

/** How long a server render may reuse an API answer, in seconds. */
export type ServerCache = { revalidate: number };

/** A failed fetch returns empty rather than throwing: a shop window that is
 *  missing a section still sells; one that shows an error page does not. */
async function get<T>(path: string, fallback: T, token?: string | null, cache?: ServerCache): Promise<T> {
  try {
    // A server render may reuse a guest's (retail) response for `cache.revalidate` seconds. A signed-in shopper's prices depend on their tier,
    // and the browser always wants the live answer, so both stay uncached.
    const cacheable = cache && !token && typeof window === 'undefined';
    const response = await fetch(`${API}${path}`, {
      ...(cacheable ? { next: { revalidate: cache.revalidate } } : { cache: 'no-store' as const }),
      ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
    });
    if (!response.ok) return fallback;
    return (await response.json()) as T;
  } catch {
    return fallback;
  }
}

/**
 * The category actually sent to the API for a given raw `?category=` value.
 *
 * "all" is the dropdown's explicit "everything" choice, kept as a real value
 * distinct from no param at all so a bookmark/link to it is unambiguous --
 * both resolve to no filter either way. There is no single hardcoded
 * category (e.g. "shoes") that reliably exists across environments: the
 * category tree is merchant-configured and varies (production currently has
 * no such parent at all, just several top-level lines side by side), so
 * defaulting to a guessed slug silently showed nothing rather than degrading
 * to "everything". Shared between the server-rendered first paint and the
 * client so both agree on what an unadorned /shop actually shows.
 */
export function resolveShopCategory(rawCategory: string): string {
  return rawCategory === 'all' ? '' : rawCategory;
}

/** Listing pages may show a guest's product list up to a minute old; a product's own page is always live. */
export const LISTING_CACHE: ServerCache = { revalidate: 60 };

export function fetchProducts(query: Record<string, string | undefined> = {}, token?: string | null, cache?: ServerCache) {
  const params = new URLSearchParams();
  Object.entries(query).forEach(([key, value]) => {
    if (value) params.set(key, value);
  });
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return get<ShopProduct[]>(`/shop/products${suffix}`, [], token, cache);
}

/**
 * `token` is only ever supplied from a client-side re-fetch: the product
 * detail page is server-rendered for SEO/link-sharing and has no access to
 * the customer's token (held in localStorage) on that first render, so its
 * initial fetch is always retail. A logged-in reseller's tier price appears a
 * moment later once the client component re-fetches with its token.
 */
export function fetchProduct(slug: string, token?: string | null) {
  return get<ShopProduct | null>(`/shop/products/${slug}`, null, token);
}

/** The "Featured" rail for the home, shop and product pages. */
export function fetchFeaturedProducts(limit = 10, token?: string | null, cache?: ServerCache) {
  return get<ShopProduct[]>(`/shop/products/featured?limit=${limit}`, [], token, cache);
}

export const fetchCategories = (cache?: ServerCache) => get<ShopCategory[]>('/shop/categories', [], null, cache);
export const fetchFilters = (cache?: ServerCache) => get<{ brands: string[]; sizes: string[] }>('/shop/filters', { brands: [], sizes: [] }, null, cache);
export const fetchStores = () => get<ShopStore[]>('/shop/stores', []);

export function formatKes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 'Price on request';
  return `KSh ${Math.round(value).toLocaleString('en-KE')}`;
}

/** "KSh 3,499" when every size is the same, "from KSh 3,499" when they differ. */
export function priceLabel(product: ShopProduct) {
  if (product.priceFrom <= 0) return 'Price on request';
  if (product.priceFrom === product.priceTo) return formatKes(product.priceFrom);
  return `from ${formatKes(product.priceFrom)}`;
}
