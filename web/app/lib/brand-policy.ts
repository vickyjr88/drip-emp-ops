/**
 * Luxury names the site must not trade on.
 *
 * Also used by the per-product FAQ markup: "Is this an original/authentic product? Yes, genuine branded footwear" is
 * left off these items, because for them it would not be true.
 *
 * Some catalogue items are named after, or described as "styled after", a luxury brand ("ROLEX", "Versace Glitters",
 * "Berluti Smart Casuals") at a few thousand shillings. The products stay on the site under their own names, but:
 *
 * - no brand landing page is built or indexed for these names (a page titled "Rolex watches in Kenya: from KSh 3,500"
 *   tells searchers they can buy the real thing for that);
 * - the name is never given to search engines as the product's `brand` in structured data;
 * - such items are left out of the shopping feeds (Google Merchant Center, Meta, X, TikTok), whose counterfeit-goods
 *   policies can suspend the whole account, not just the listing, over one luxury-branded item at that price.
 *
 * Plain module with no imports, so the pages, feeds and tests all load the same list.
 */

const RESTRICTED_BRANDS = [
  'rolex', 'hublot', 'patek philippe', 'audemars piguet', 'richard mille', 'tag heuer', 'omega', 'cartier', 'seiko',
  'versace', 'dior', 'christian dior', 'berluti', 'gucci', 'prada', 'balenciaga', 'louis vuitton', 'lv', 'fendi',
  'burberry', 'chanel', 'hermes', 'off white', 'ysl', 'yves saint laurent', 'saint laurent', 'loro piana', 'lora piano',
  'christian louboutin',
];

/** Lower case, accents dropped, anything that is not a letter or digit turned into a single space. */
const words = (text: string) =>
  ` ${text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;
const compact = (text: string) => words(text).replace(/\s+/g, '');

const RESTRICTED_WORDS = RESTRICTED_BRANDS.map(words);
const RESTRICTED_COMPACT = new Set(RESTRICTED_BRANDS.map(compact));

/** True when a brand field names a restricted brand, however it is spelled or spaced ("PATEKPHILIPPE", "Off-White"). */
export function isRestrictedBrand(brand: string | null | undefined): boolean {
  if (!brand?.trim()) return false;
  return RESTRICTED_COMPACT.has(compact(brand));
}

/** True when a product name contains a restricted brand as a whole word ("HUBLOT GENEVE", "SB Dunk LV", "YSL Heels"). */
export function mentionsRestrictedBrand(name: string | null | undefined): boolean {
  if (!name?.trim()) return false;
  const text = words(name);
  if (RESTRICTED_WORDS.some((w) => text.includes(w))) return true;
  // A name written as one run-together word, "PATEKPHILIPPE".
  return text.trim().split(' ').some((token) => RESTRICTED_COMPACT.has(token));
}

/** The product's brand field or its name trades on a restricted brand. */
export const namedAfterLuxuryBrand = (product: { name: string; brand?: string | null }) =>
  isRestrictedBrand(product.brand) || mentionsRestrictedBrand(product.name);

/** A product may go into a shopping feed only if neither its brand nor its name trades on a restricted brand. */
export const feedSafe = (product: { name: string; brand?: string | null }) => !namedAfterLuxuryBrand(product);

/** The brand to state in structured data, or null to state none. */
export const schemaBrand = (brand: string | null | undefined) => (brand?.trim() && !isRestrictedBrand(brand) ? brand.trim() : null);
