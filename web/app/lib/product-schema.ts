/**
 * The Product structured data's `offers` and `aggregateRating`, shared by shoe, watch and kit pages.
 *
 * Offers are one `Offer` per size/option rather than one `AggregateOffer` price range: Google's merchant listings (the shopping results with
 * price and stock) accept only `Offer`, and a price range says nothing about which sizes are on the shelf. Each offer carries its own price in
 * KES and its own availability, which says the same as the product feed for that kind of product so Merchant Center finds no mismatch:
 * - on the shelf: InStock
 * - not on the shelf: OutOfStock for shoes (product-feed.ts: "out of stock"), PreOrder for made-to-order kits and watches (kit-feed.ts and
 *   watch-feed.ts: "available for order").
 */

import type { ProductReviews, ShopVariant } from './shop';

const SCHEMA = 'https://schema.org/';

export type NotOnShelf = 'OutOfStock' | 'PreOrder';

export function variantAvailability(variant: Pick<ShopVariant, 'inStock'>, notOnShelf: NotOnShelf = 'OutOfStock'): string {
  return `${SCHEMA}${variant.inStock ? 'InStock' : notOnShelf}`;
}

export function productOffers(
  variants: Array<Pick<ShopVariant, 'sku' | 'name' | 'priceKes' | 'inStock'>>,
  url: string,
  sellerId: string,
  notOnShelf: NotOnShelf = 'OutOfStock',
) {
  return variants
    .filter((variant) => Number.isFinite(variant.priceKes) && variant.priceKes > 0)
    .map((variant) => ({
      '@type': 'Offer',
      sku: variant.sku,
      name: variant.name,
      price: variant.priceKes,
      priceCurrency: 'KES',
      availability: variantAvailability(variant, notOnShelf),
      itemCondition: `${SCHEMA}NewCondition`,
      url,
      seller: { '@id': sellerId },
    }));
}

/**
 * The rating, only when the page itself shows the reviews (`visible`: enough approved reviews to show a list and an average). Google does not
 * allow a rating that a visitor cannot see on the page, so a page without the reviews block gets none.
 */
export function productRating(reviews: ProductReviews | undefined) {
  if (!reviews?.visible || reviews.average === null || reviews.count < 1) return {};
  return {
    aggregateRating: {
      '@type': 'AggregateRating',
      ratingValue: reviews.average,
      reviewCount: reviews.count,
      bestRating: 5,
      worstRating: 1,
    },
    review: reviews.items.slice(0, 5).map((r) => ({
      '@type': 'Review',
      author: { '@type': 'Person', name: r.displayName },
      datePublished: r.createdAt.slice(0, 10),
      reviewRating: { '@type': 'Rating', ratingValue: r.rating, bestRating: 5, worstRating: 1 },
      ...(r.title ? { name: r.title } : {}),
      reviewBody: r.body,
    })),
  };
}
