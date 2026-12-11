/** What the consignment screens share: the shape the API sends, and the words used for it. */
import { apiRequest, formatMoney } from '../accounting/lib';

export type ConsignmentStatus = 'OPEN' | 'SETTLED' | 'CANCELLED' | 'WRITTEN_OFF';

export const STATUS: Record<ConsignmentStatus, { label: string; chip: string }> = {
  OPEN: { label: 'Out', chip: 'portal-chip' },
  SETTLED: { label: 'Sold', chip: 'portal-chip is-success' },
  CANCELLED: { label: 'Not sold', chip: 'portal-chip is-muted' },
  WRITTEN_OFF: { label: 'Written off', chip: 'portal-chip is-danger' },
};

export type ConsignmentLine = {
  id: string; quantityOut: number; quantitySold: number; quantityReturned: number; unitPrice: string | number;
  variant: { id: string; sku: string; name: string; product: { id: string; name: string; brand?: string | null; featuredImageUrl?: string | null; imageUrls?: string[] | null } };
};

export type ConsignmentOrder = { id: string; orderNumber: string; status: string; total: string | number; amountPaid: string | number; placedAt: string };

export type Consignment = {
  id: string; reference: string; status: ConsignmentStatus; priceTier: string; totalValue: string | number;
  dueDate?: string | null; issuedAt: string; closedAt?: string | null; notes?: string | null; closeReason?: string | null; createdBy: string;
  unitsOut: number; unitsSold: number; unitsReturned: number; unitsStillOut: number; valueOut: number;
  soldTotal: number; paidTotal: number; balance: number; isOverdue: boolean;
  customer: { id: string; name: string; phone: string; priceTier: string; code?: string | null };
  store: { id: string; code: string; name: string };
  lines: ConsignmentLine[];
  orders: ConsignmentOrder[];
  payments: Array<{ id: string; amount: string | number; method: string; reference?: string | null }>;
  slip?: { phone: string; message: string; url: string } | null;
};

export const held = (line: ConsignmentLine) => line.quantityOut - line.quantitySold - line.quantityReturned;
export const imageOf = (line: ConsignmentLine) => line.variant.product.featuredImageUrl || line.variant.product.imageUrls?.[0] || null;
/** The size, unless the variant is just the product again. */
export const sizeOf = (line: ConsignmentLine) => line.variant.name.replace(line.variant.product.name, '').replace(/^[\s—-]+/, '') || line.variant.sku;
export const wholeMoney = (value: string | number) => formatMoney(value).replace(/\.00$/, '');
export const pairs = (n: number) => `${n} pair${n === 1 ? '' : 's'}`;
export const dayOf = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'short', year: 'numeric' }) : '—');
/** Today in the shop, plus some days, as YYYY-MM-DD. */
export const shopDay = (plus = 0) => new Date(Date.now() + plus * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });

export function apiMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  try { const m = JSON.parse(raw)?.message; return Array.isArray(m) ? m.join(' ') : m || raw; } catch { return raw; }
}

const NOT_SOLD_REASONS = ['Their customer did not buy', 'Wrong size', 'Did not like it', 'Brought it back unused', 'Other'];

type Dialog = { prompt: (options: any) => Promise<Record<string, string> | null> };

/**
 * "It did not sell": asks why, then puts everything still out back on the shelf and cancels the pickup. Returns false if they change
 * their mind.
 */
export async function cancelPickup(dialog: Dialog, token: string, consignment: Consignment): Promise<boolean> {
  const sold = consignment.unitsSold > 0;
  const answer = await dialog.prompt({
    title: sold ? `Put the rest of ${consignment.reference} back?` : `${consignment.reference} did not sell?`,
    message: `${pairs(consignment.unitsStillOut)} go back on the shelf at ${consignment.store.name}. ${sold ? 'What already sold stays as it is.' : 'The pickup is cancelled and no order is made.'}`,
    fields: [
      { name: 'reason', label: 'Why?', type: 'select', required: true, placeholder: 'Choose a reason', options: NOT_SOLD_REASONS.map((r) => ({ value: r, label: r })) },
      { name: 'detail', label: 'Anything to add? (optional)', type: 'textarea' },
    ],
    confirmLabel: sold ? 'Put them back' : 'Cancel the pickup',
    cancelLabel: 'Not now',
  });
  if (!answer) return false;
  const reason = [answer.reason, answer.detail?.trim()].filter(Boolean).join(': ').slice(0, 300);
  await apiRequest(`/consignments/${consignment.id}/return`, { method: 'POST', body: JSON.stringify({ reason }) }, token);
  return true;
}
