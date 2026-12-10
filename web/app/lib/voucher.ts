/** Discount voucher codes, as the website and the till ask the server about them. The server decides what a code is worth. */

const API = (process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3100').replace(/\/$/, '');

export type Voucher = { code: string; name: string; amountKes: number; endsAt: string };

/** The code the website is announcing, if one is running. Null on any failure: a banner is never worth an error. */
export async function fetchCurrentVoucher(): Promise<Voucher | null> {
  try {
    const response = await fetch(`${API}/checkout/voucher`, { cache: 'no-store' });
    return response.ok ? (await response.json()).voucher ?? null : null;
  } catch {
    return null;
  }
}

/** What a typed code is worth, or an error with the reason it cannot be used. A shopper's own token is sent so trade accounts are told no. */
export async function checkVoucher(code: string, customerToken?: string | null): Promise<Voucher> {
  const response = await fetch(`${API}/checkout/voucher`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(customerToken ? { Authorization: `Bearer ${customerToken}` } : {}) },
    body: JSON.stringify({ code }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof data?.message === 'string' ? data.message : 'Could not check that code. Please try again.');
  return data;
}

export const voucherEndDay = (endsAt: string) =>
  new Date(endsAt).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Nairobi' });
