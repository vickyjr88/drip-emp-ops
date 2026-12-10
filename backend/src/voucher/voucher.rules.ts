/**
 * Discount voucher codes: a fixed amount off the goods on one order, between two dates. Used by the website checkout and the till, so the
 * rules live here once. One code per order. Retail only, like offers: a reseller's or wholesaler's price is already their discount.
 */

export type VoucherRow = {
  code: string; name: string; amountKes: unknown; startsAt: Date | null; endsAt: Date; isActive: boolean;
};

export type VoucherResult = { ok: true; code: string; amount: number } | { ok: false; message: string };

/** Codes are typed by hand at a counter and on phones, so case and stray spaces do not matter. */
export function normaliseVoucherCode(code: string | null | undefined): string {
  return (code ?? '').replace(/\s+/g, '').toUpperCase();
}

const dayLabel = (date: Date) =>
  date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Nairobi' });

/** Why a code cannot be used right now, or null when it can. Says nothing about the order it would go on. */
export function voucherProblem(voucher: VoucherRow | null, now: Date): string | null {
  if (!voucher || !voucher.isActive) return 'That voucher code is not valid.';
  if (voucher.startsAt && now < voucher.startsAt) return `That code can be used from ${dayLabel(voucher.startsAt)}.`;
  if (now > voucher.endsAt) return `That code ended on ${dayLabel(voucher.endsAt)}.`;
  return null;
}

/** What the code takes off this order. `goods` is what the items come to after other discounts: delivery is never discounted. */
export function applyVoucher(voucher: VoucherRow | null, order: { goods: number; priceTier: string; now?: Date }): VoucherResult {
  const problem = voucherProblem(voucher, order.now ?? new Date());
  if (problem) return { ok: false, message: problem };
  if (order.priceTier !== 'RETAIL') return { ok: false, message: 'Voucher codes are for retail orders. Reseller and wholesale prices are already discounted.' };
  if (order.goods <= 0) return { ok: false, message: 'There is nothing left on this order to take the voucher off.' };
  return { ok: true, code: voucher!.code, amount: Math.min(Number(voucher!.amountKes), order.goods) };
}
