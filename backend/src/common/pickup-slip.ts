import { greetingName } from './follow-up';
import { normalizePhoneNumber } from './phone.util';

/**
 * The pickup slip, as a WhatsApp message staff send a reseller: what they are holding, at what price, and when it is due back. Like the
 * receipt it is only a wa.me link that opens the chat with the text ready; nothing is sent from here.
 */

export type SlipInput = {
  reference: string;
  storeName: string;
  issuedAt: Date | string;
  dueDate?: Date | string | null;
  name?: string | null;
  phone?: string | null;
  /** Only the pairs still with them. */
  lines: Array<{ name: string; size?: string | null; quantity: number; unitPrice: number }>;
};

export type Slip = { phone: string; message: string; url: string };

const kes = (n: number) => `KES ${Math.round(n).toLocaleString('en-KE')}`;
const NO_SIZE = /^(standard|one size|default)$/i;
const MAX_LINES = 12;

const dateLabel = (value: Date | string) => new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Nairobi' });

/** Null when there is no number to send it to, or nothing is still with them. */
export function buildPickupSlip(input: SlipInput): Slip | null {
  const normalised = input.phone ? normalizePhoneNumber(input.phone) : null;
  const phone = normalised ? normalised.replace(/\D/g, '') : '';
  if (!phone || input.lines.length === 0) return null;

  const shown = input.lines.slice(0, MAX_LINES);
  const rows = shown.map((line, i) => {
    const size = line.size?.trim() && !NO_SIZE.test(line.size.trim()) ? `, size ${line.size.trim()}` : '';
    return `${i + 1}. ${line.name}${size} (x${line.quantity}): ${kes(line.unitPrice)} each`;
  });
  if (input.lines.length > shown.length) rows.push(`...and ${input.lines.length - shown.length} more.`);
  const total = input.lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);

  const message = [
    `Hi ${greetingName(input.name)}, here is what you are holding from Drip Emporium (${input.storeName}).`,
    '',
    `Pickup ${input.reference}, ${dateLabel(input.issuedAt)}`,
    ...rows,
    '',
    `Value: ${kes(total)}`,
    ...(input.dueDate ? [`Sell or return by: ${dateLabel(input.dueDate)}`] : []),
    '',
    'Tell us what sold and send the M-Pesa code, or bring back what did not.',
  ].join('\n');

  return { phone, message, url: `https://wa.me/${phone}?text=${encodeURIComponent(message)}` };
}
