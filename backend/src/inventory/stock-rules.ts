import { StockAdjustmentReason, StockBucket, StockMovementType } from '@prisma/client';

/**
 * The rules of the stock movement log, kept free of the database so they can be tested on their own.
 */

/** Which way a manual movement moves the shop-floor count. Consignment types go through the consignment service. */
export const DIRECTION: Partial<Record<StockMovementType, 1 | -1>> = {
  PURCHASE: 1,
  RETURN: 1,
  TRANSFER_IN: 1,
  SALE: -1,
  TRANSFER_OUT: -1,
  DAMAGE: -1,
};

/** in: adds stock. out: removes it. set: the count is set to what was counted. either: staff choose, and say why. */
export type ReasonRule = 'in' | 'out' | 'set' | 'either';

export const REASONS: Record<StockAdjustmentReason, { rule: ReasonRule; label: string; needsNote: boolean }> = {
  SOLD_UNRECORDED: { rule: 'out', label: 'Sold, not recorded', needsNote: false },
  NEW_ARRIVAL: { rule: 'in', label: 'New arrival', needsNote: false },
  RESTOCK: { rule: 'in', label: 'Restock', needsNote: false },
  COUNT_CORRECTION: { rule: 'set', label: 'Count correction', needsNote: false },
  FOUND: { rule: 'in', label: 'Found', needsNote: false },
  LOST: { rule: 'out', label: 'Lost or missing', needsNote: false },
  OTHER: { rule: 'either', label: 'Other', needsNote: true },
};

export type AdjustmentInput = {
  reason: StockAdjustmentReason;
  /** How many to add or remove. Always positive. Not used by a count correction. */
  quantity?: number;
  /** For a count correction: what was physically counted. */
  countedQuantity?: number;
  /** For OTHER only: which way. */
  direction?: 'in' | 'out';
  notes?: string;
};

/**
 * How far an adjustment moves the floor count, given what the count is now.
 * Throws a plain Error with a message fit for staff when the input does not make sense.
 */
export function adjustmentDelta(input: AdjustmentInput, current: number): number {
  const rule = REASONS[input.reason];
  if (!rule) throw new Error(`Unknown reason ${input.reason}.`);
  if (rule.needsNote && !input.notes?.trim()) throw new Error('Say what happened in the note.');

  if (rule.rule === 'set') {
    const counted = input.countedQuantity;
    if (counted === undefined || counted === null || !Number.isInteger(counted) || counted < 0) {
      throw new Error('Enter the quantity counted, 0 or more.');
    }
    if (counted === current) throw new Error(`The count already says ${current}; nothing to correct.`);
    return counted - current;
  }

  const quantity = input.quantity;
  if (!quantity || !Number.isInteger(quantity) || quantity < 1) throw new Error('Enter a quantity of 1 or more.');
  let sign: 1 | -1;
  if (rule.rule === 'in') sign = 1;
  else if (rule.rule === 'out') sign = -1;
  else if (input.direction === 'in' || input.direction === 'out') sign = input.direction === 'in' ? 1 : -1;
  else throw new Error('Choose whether stock is coming in or going out.');

  if (current + sign * quantity < 0) {
    throw new Error(`Only ${current} in stock; cannot remove ${quantity}.`);
  }
  return sign * quantity;
}

/** A movement as the value replay needs it. */
export type ReplayMovement = { variantId: string; storeId: string; type: StockMovementType; bucket: StockBucket; quantity: number };
export type Counts = { quantity: number; onConsignment: number };

/** How one movement changed the floor count and the consignment count. */
export function effectOf(m: ReplayMovement): Counts {
  // A sourced item passes through for a customer who already bought it: never part of either count.
  if (m.bucket === 'SOURCED') return { quantity: 0, onConsignment: 0 };
  if (m.bucket === 'CONSIGNMENT') return { quantity: 0, onConsignment: m.quantity };
  if (m.type === 'CONSIGNMENT_OUT' || m.type === 'CONSIGNMENT_RETURN') {
    // Leaves the floor for a reseller, or comes back: the consignment count moves the other way.
    return { quantity: m.quantity, onConsignment: -m.quantity };
  }
  return { quantity: m.quantity, onConsignment: 0 };
}

/**
 * The counts at an earlier time: today's counts with every movement since then undone.
 * Working back from today, rather than adding up from the first movement, stays right even for stock that was
 * loaded before the movement log existed.
 */
export function countsAt(
  current: Map<string, Counts>,
  movementsSince: ReplayMovement[],
  key: (variantId: string, storeId: string) => string = (v, s) => `${v}|${s}`,
): Map<string, Counts> {
  const out = new Map<string, Counts>();
  for (const [k, c] of current) out.set(k, { ...c });
  for (const m of movementsSince) {
    const k = key(m.variantId, m.storeId);
    const c = out.get(k) ?? { quantity: 0, onConsignment: 0 };
    const e = effectOf(m);
    out.set(k, { quantity: c.quantity - e.quantity, onConsignment: c.onConsignment - e.onConsignment });
  }
  return out;
}

export type ValuedRow = { storeId: string; quantity: number; onConsignment: number; costKes: number | null; priceKes: number };
export type StoreValue = {
  units: number; valueAtCost: number; valueAtRetail: number;
  unitsWithoutCost: number; variantsWithoutCost: number; retailWithoutCost: number;
  onConsignmentUnits: number; onConsignmentAtCost: number;
};

/** Adds up stock value per store. A variant with no cost is counted apart, never as zero cost. */
export function valueRows(rows: ValuedRow[]): Map<string, StoreValue> {
  const out = new Map<string, StoreValue>();
  for (const r of rows) {
    if (r.quantity <= 0 && r.onConsignment <= 0) continue;
    const v = out.get(r.storeId) ?? {
      units: 0, valueAtCost: 0, valueAtRetail: 0, unitsWithoutCost: 0, variantsWithoutCost: 0,
      retailWithoutCost: 0, onConsignmentUnits: 0, onConsignmentAtCost: 0,
    };
    const costed = r.costKes !== null && r.costKes > 0;
    const floor = Math.max(0, r.quantity);
    v.units += floor;
    v.valueAtRetail += floor * r.priceKes;
    if (costed) v.valueAtCost += floor * r.costKes!;
    else if (floor > 0) { v.unitsWithoutCost += floor; v.variantsWithoutCost += 1; v.retailWithoutCost += floor * r.priceKes; }
    const held = Math.max(0, r.onConsignment);
    v.onConsignmentUnits += held;
    if (costed) v.onConsignmentAtCost += held * r.costKes!;
    out.set(r.storeId, v);
  }
  return out;
}
