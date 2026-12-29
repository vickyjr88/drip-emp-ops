/**
 * Which sizes a shoe should be listed in, worked out from the sizes it already has.
 *
 * The shop's adult ranges are 39-45 or 40-45 for most shoes, 36-45 for some and 36-42 for others (mostly ladies').
 * Kids' shoes get every kids' size. A product's range is the smallest of those that holds every size it already has
 * (active or not); when the evidence cannot tell two ranges apart, or fits none, it is left for a person to decide
 * rather than guessed. Pure, so the plan can be tested and reviewed before anything touches the catalogue.
 */

export type SizeRange = { from: number; to: number; label: string };

export const ADULT_RANGES: SizeRange[] = [
  { from: 40, to: 45, label: '40-45' },
  { from: 39, to: 45, label: '39-45' },
  { from: 36, to: 42, label: '36-42' },
  { from: 36, to: 45, label: '36-45' },
];
export const KIDS_RANGE: SizeRange = { from: 25, to: 35, label: 'kids 25-35' };

/** "EUR 42", "EUR42", "42" -> 42. Null for anything without a number (a watch, "One size"). */
export function sizeNumber(size: string | null | undefined): number | null {
  const match = /(\d{2})/.exec(size ?? '');
  return match ? Number(match[1]) : null;
}

export const sizeLabel = (n: number) => `EUR ${n}`;

export type RangeInput = {
  category: string | null;
  /** Every size the product has, active or not, as stored ("EUR 42"). */
  sizes: string[];
};

export type RangeDecision =
  | { status: 'clear'; range: SizeRange; sizes: number[]; note?: string }
  | { status: 'unclear'; reason: string; candidates: string[] };

const isKids = (category: string | null) => /kid/i.test(category ?? '');
const isLadies = (category: string | null) => /lad(y|ies)|women/i.test(category ?? '');
const span = (r: SizeRange) => r.to - r.from + 1;
const fill = (r: SizeRange) => Array.from({ length: span(r) }, (_, i) => r.from + i);

export function decideRange(input: RangeInput): RangeDecision {
  const present = [...new Set(input.sizes.map(sizeNumber).filter((n): n is number => n !== null))].sort((a, b) => a - b);
  if (!present.length) return { status: 'unclear', reason: 'No sizes recorded', candidates: [] };
  const lo = present[0];
  const hi = present[present.length - 1];

  if (isKids(input.category) || hi <= 35) {
    if (lo < KIDS_RANGE.from || hi > KIDS_RANGE.to) {
      return { status: 'unclear', reason: `Kids' shoe with sizes ${lo}-${hi}, outside 25-35`, candidates: [] };
    }
    return { status: 'clear', range: KIDS_RANGE, sizes: fill(KIDS_RANGE) };
  }

  const candidates = ADULT_RANGES.filter((r) => r.from <= lo && r.to >= hi);
  if (!candidates.length) {
    return { status: 'unclear', reason: `Sizes ${lo}-${hi} fit none of 36-42, 36-45, 39-45, 40-45`, candidates: [] };
  }

  // Ladies' shoes run 36-42 whenever their sizes allow it.
  const ladies = candidates.find((r) => r.label === '36-42');
  if (isLadies(input.category) && ladies) {
    return { status: 'clear', range: ladies, sizes: fill(ladies), note: "ladies' range" };
  }

  // Nothing below 41: it starts at 39 or 40, and the sizes on file do not say which.
  if (lo >= 41) {
    return { status: 'unclear', reason: `Smallest size is ${lo}: could start at 39 or 40`, candidates: candidates.map((c) => c.label) };
  }

  const smallest = Math.min(...candidates.map(span));
  const best = candidates.filter((r) => span(r) === smallest);
  if (best.length > 1) {
    return { status: 'unclear', reason: `Sizes ${lo}-${hi} fit ${best.map((b) => b.label).join(' and ')} equally`, candidates: candidates.map((c) => c.label) };
  }
  const range = best[0];

  // Small sizes but nothing above 41: 36-42 fits, but so would 36-45, and nothing on file rules it out.
  if (range.label === '36-42' && hi < 42) {
    return { status: 'unclear', reason: `Sizes ${lo}-${hi}: likely 36-42, but 36-45 also fits`, candidates: candidates.map((c) => c.label) };
  }

  const added = fill(range).filter((n) => !present.includes(n));
  return { status: 'clear', range, sizes: fill(range), ...(added.length >= 5 ? { note: `adds ${added.length} sizes` } : {}) };
}

/** Orders variants by size number when they have one, otherwise leaves them as they came. */
export function bySize<T extends { size: string | null }>(variants: T[]): T[] {
  const key = (v: T) => sizeNumber(v.size ?? (v as { name?: string }).name ?? null);
  if (!variants.every((v) => key(v) !== null)) return variants;
  return [...variants].sort((a, b) => key(a)! - key(b)!);
}

/** A new size's SKU, built the way its siblings' are (ADDS-CMP-BLK-EUR38 -> ADDS-CMP-BLK-EUR44). */
export function skuFor(siblingSkus: string[], productSku: string, size: number, taken: Set<string>): string {
  const pattern = siblingSkus.find((s) => /EUR\s?\d{2}$/i.test(s));
  let sku = pattern ? pattern.replace(/EUR\s?\d{2}$/i, `EUR${size}`) : `${productSku}-EUR${size}`;
  let n = 2;
  while (taken.has(sku)) sku = `${pattern ? pattern.replace(/EUR\s?\d{2}$/i, `EUR${size}`) : `${productSku}-EUR${size}`}-${n++}`;
  return sku;
}

export type PlanVariant = {
  id: string; sku: string; name: string; size: string | null; isActive: boolean; isDropShip: boolean;
  priceKes: number; resellerPriceKes: number | null; wholesalePriceKes: number | null; costKes: number | null;
  attributes: Record<string, unknown> | null; quantity: number;
};
export type PlanProduct = { id: string; slug: string; sku: string; name: string; category: string | null; isActive: boolean; variants: PlanVariant[] };

export type NewSize = {
  productId: string; sku: string; name: string; attributes: Record<string, unknown>;
  priceKes: number; resellerPriceKes: number | null; wholesalePriceKes: number | null; costKes: number | null; isDropShip: boolean;
};
export type SizePlan = {
  products: number;
  clear: { product: PlanProduct; range: SizeRange; add: number[]; reactivate: PlanVariant[]; note?: string }[];
  unclear: { product: PlanProduct; reason: string; candidates: string[]; sizes: number[] }[];
  create: NewSize[];
  reactivate: { variantId: string; sku: string; productName: string }[];
};

/** The most common value, so one odd sibling price does not set the price of every new size. */
function mode<T>(values: T[]): T | null {
  const counts = new Map<string, { v: T; n: number }>();
  for (const v of values) {
    const k = JSON.stringify(v);
    const c = counts.get(k) ?? { v, n: 0 };
    c.n += 1;
    counts.set(k, c);
  }
  let best: { v: T; n: number } | null = null;
  for (const c of counts.values()) if (!best || c.n > best.n) best = c;
  return best ? best.v : null;
}

/**
 * The whole change, as a list: which sizes to add (at zero stock, priced like their siblings) and which switched-off
 * sizes to switch back on. Only active products with a size attribute are planned; anything unclear is listed, not
 * changed. Nothing is removed and no size outside the range is touched.
 */
export function planSizes(products: PlanProduct[], takenSkus: Set<string>): SizePlan {
  const plan: SizePlan = { products: 0, clear: [], unclear: [], create: [], reactivate: [] };
  const taken = new Set(takenSkus);
  for (const product of products) {
    if (!product.isActive) continue;
    const sized = product.variants.filter((v) => sizeNumber(v.size) !== null);
    if (!sized.length) continue;
    plan.products += 1;
    const decision = decideRange({ category: product.category, sizes: sized.map((v) => v.size!) });
    const present = [...new Set(sized.map((v) => sizeNumber(v.size)!))].sort((a, b) => a - b);
    if (decision.status === 'unclear') {
      plan.unclear.push({ product, reason: decision.reason, candidates: decision.candidates, sizes: present });
      continue;
    }
    const add = decision.sizes.filter((n) => !present.includes(n));
    const inRange = new Set(decision.sizes);
    const reactivate = sized.filter((v) => !v.isActive && inRange.has(sizeNumber(v.size)!) &&
      // Only when no active sibling already covers that size.
      !sized.some((o) => o.isActive && sizeNumber(o.size) === sizeNumber(v.size)));
    plan.clear.push({ product, range: decision.range, add, reactivate, note: decision.note });

    const priced = sized.filter((v) => v.isActive).length ? sized.filter((v) => v.isActive) : sized;
    const price = mode(priced.map((v) => [v.priceKes, v.resellerPriceKes, v.wholesalePriceKes, v.costKes] as const))!;
    const dropShip = mode(priced.map((v) => v.isDropShip)) ?? false;
    const key = Object.keys(sized.find((v) => v.attributes)?.attributes ?? { size: '' })[0] ?? 'size';
    for (const n of add) {
      const sku = skuFor(sized.map((v) => v.sku), product.sku, n, taken);
      taken.add(sku);
      plan.create.push({
        productId: product.id, sku, name: sizeLabel(n), attributes: { [key]: sizeLabel(n) },
        priceKes: price[0], resellerPriceKes: price[1], wholesalePriceKes: price[2], costKes: price[3], isDropShip: dropShip,
      });
    }
    for (const v of reactivate) plan.reactivate.push({ variantId: v.id, sku: v.sku, productName: product.name });
  }
  return plan;
}
