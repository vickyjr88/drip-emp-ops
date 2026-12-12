"use client";

/**
 * Orders, cart leads and consignments, side by side: the three places a sale starts from. Orders and cart leads share a page, so there
 * they switch in place (`onSelect`); consignments has its own page, so it and the way back are links.
 */

import Link from 'next/link';

type Tab = 'orders' | 'leads' | 'consignments';

const TABS: Array<[Tab, string, string]> = [
  ['orders', 'Orders', '/portal/orders'],
  ['leads', 'Cart Leads', '/portal/orders?tab=leads'],
  ['consignments', 'Consignments', '/portal/consignments'],
];

export function SalesTabs({ active, onSelect, canSeeOrders = true, canSeeConsignments = true }: {
  active: Tab;
  onSelect?: (tab: 'orders' | 'leads') => void;
  canSeeOrders?: boolean;
  canSeeConsignments?: boolean;
}) {
  const shown = TABS.filter(([tab]) => (tab === 'consignments' ? canSeeConsignments : canSeeOrders));
  return (
    <nav className="portal-tabs" aria-label="Orders, cart leads and consignments" style={{ marginBottom: 16 }}>
      {shown.map(([tab, label, href]) => {
        const className = tab === active ? 'is-active' : '';
        return onSelect && tab !== 'consignments' ? (
          <button key={tab} type="button" className={className} aria-current={tab === active ? 'page' : undefined} onClick={() => onSelect(tab)}>{label}</button>
        ) : (
          <Link key={tab} href={href} className={className} aria-current={tab === active ? 'page' : undefined}>{label}</Link>
        );
      })}
    </nav>
  );
}
