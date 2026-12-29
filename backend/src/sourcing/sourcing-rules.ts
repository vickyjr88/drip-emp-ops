/**
 * Sourcing, as rules free of the database: what state a sourced line is in, and what an update does to it.
 */

export type SourcingState = {
  supplierId: string | null;
  costKes: number | null;
  paidKes: number;
  delivered: boolean;
  handedOver: boolean;
};

export type PaidStatus = 'UNPAID' | 'PART' | 'PAID' | 'NO_COST';

/** Paid in full, in part, not at all, or paid something against a cost nobody has entered yet. */
export function paidStatus(costKes: number | null, paidKes: number): PaidStatus {
  if (costKes === null) return paidKes > 0 ? 'NO_COST' : 'UNPAID';
  if (paidKes <= 0) return costKes > 0 ? 'UNPAID' : 'PAID';
  return paidKes + 0.001 >= costKes ? 'PAID' : 'PART';
}

export const owed = (costKes: number | null, paidKes: number) => (costKes === null ? 0 : Math.max(0, costKes - paidKes));

/** What still needs doing for a line, in the order staff do it. Empty means done. */
export function todo(s: SourcingState): ('SOURCE' | 'COST' | 'DELIVERY' | 'PAYMENT' | 'HANDOVER')[] {
  const out: ('SOURCE' | 'COST' | 'DELIVERY' | 'PAYMENT' | 'HANDOVER')[] = [];
  if (!s.supplierId) out.push('SOURCE');
  if (s.costKes === null) out.push('COST');
  if (!s.delivered) out.push('DELIVERY');
  if (paidStatus(s.costKes, s.paidKes) !== 'PAID') out.push('PAYMENT');
  if (!s.handedOver) out.push('HANDOVER');
  return out;
}

export type SourcingUpdate = {
  /** Total cost of the line from the source. Or give unitCostKes and it is multiplied by the quantity. */
  costKes?: number | null;
  unitCostKes?: number;
  delivered?: boolean;
  /** 'full' pays whatever is owed; 'none' clears what was paid; a number is the total paid so far. */
  paid?: 'full' | 'none' | number;
  handedOver?: boolean;
};

export type Resolved = { costKes: number | null; paidKes: number; delivered: boolean; handedOver: boolean };

/** Applies an update to the current state, or throws with a message staff can act on. */
export function resolve(current: Resolved, update: SourcingUpdate, quantity: number): Resolved {
  let costKes = current.costKes;
  if (update.unitCostKes !== undefined) costKes = round(update.unitCostKes * quantity);
  if (update.costKes !== undefined) costKes = update.costKes === null ? null : round(update.costKes);
  if (costKes !== null && (!Number.isFinite(costKes) || costKes < 0)) throw new Error('Cost must be 0 or more.');

  let paidKes = current.paidKes;
  if (update.paid === 'full') {
    if (costKes === null) throw new Error('Enter what it cost before marking it paid in full.');
    paidKes = costKes;
  } else if (update.paid === 'none') paidKes = 0;
  else if (typeof update.paid === 'number') {
    if (!Number.isFinite(update.paid) || update.paid < 0) throw new Error('Amount paid must be 0 or more.');
    paidKes = round(update.paid);
  }
  if (costKes !== null && paidKes > costKes + 0.001) {
    throw new Error(`Paid ${paidKes.toLocaleString()} is more than the cost of ${costKes.toLocaleString()}.`);
  }

  const delivered = update.delivered ?? current.delivered;
  const handedOver = update.handedOver ?? current.handedOver;
  if (handedOver && !delivered) throw new Error('Mark it delivered to the shop before handing it to the customer.');
  if (current.handedOver && !handedOver) throw new Error('It has already been handed to the customer.');
  if (current.delivered && !delivered && current.handedOver) throw new Error('It has already been handed to the customer.');
  return { costKes, paidKes, delivered, handedOver };
}

const round = (n: number) => Math.round(n * 100) / 100;
