import { Prisma } from '@prisma/client';

/**
 * Who a group push can go to. "all" goes to the topic every install subscribes to; the rest are lists of device tokens worked out here.
 * Only signed-in devices are linked to a customer, so the customer segments reach only phones whose owner signed in to the app.
 */
export const PUSH_SEGMENTS = [
  { key: 'all', label: 'Everyone with the app', hint: 'Every install, signed in or not (the "all" topic).' },
  { key: 'signed_in', label: 'Signed-in customers', hint: 'Phones signed in to a customer account.' },
  { key: 'buyers', label: 'Customers who have bought', hint: 'Signed in, with at least one paid order.' },
  { key: 'no_purchase', label: 'Signed in, never bought', hint: 'Signed in, with no paid order yet.' },
  { key: 'recent_carts', label: 'Left a cart in the last 30 days', hint: 'Signed in, with a cart lead in the last 30 days.' },
  { key: 'guests', label: 'Not signed in', hint: 'Installs with no customer account.' },
] as const;

export type PushSegmentKey = (typeof PUSH_SEGMENTS)[number]['key'];

export const isSegmentKey = (value: string): value is PushSegmentKey => PUSH_SEGMENTS.some((s) => s.key === value);

const PAID: Prisma.EnumOrderStatusFilter = { in: ['PAID', 'PACKED', 'SHIPPED', 'DELIVERED'] };

/** The devices in a segment. "all" counts every active device, though the send itself goes to the topic. */
export function segmentWhere(key: PushSegmentKey, now = new Date()): Prisma.PushDeviceWhereInput {
  const active: Prisma.PushDeviceWhereInput = { active: true };
  switch (key) {
    case 'all':
      return active;
    case 'signed_in':
      return { ...active, customerId: { not: null } };
    case 'buyers':
      return { ...active, customer: { orders: { some: { status: PAID } } } };
    case 'no_purchase':
      return { ...active, customerId: { not: null }, customer: { orders: { none: { status: PAID } } } };
    case 'recent_carts':
      return { ...active, customer: { cartLeads: { some: { createdAt: { gte: new Date(now.getTime() - 30 * 86_400_000) } } } } };
    case 'guests':
      return { ...active, customerId: null };
  }
}
