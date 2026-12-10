"use client";

/** The running voucher code, announced across the top of the shop. Gone by itself once the code ends or is switched off. */

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Voucher, fetchCurrentVoucher, voucherEndDay } from '../lib/voucher';
import { formatKes } from '../lib/shop';
import './voucher.css';

export function VoucherBanner() {
  const [voucher, setVoucher] = useState<Voucher | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchCurrentVoucher().then((found) => { if (!cancelled) setVoucher(found); });
    return () => { cancelled = true; };
  }, []);

  if (!voucher) return null;
  return (
    <aside className="de-voucher-banner" aria-label={`${voucher.name} offer`}>
      <span>
        <strong>{voucher.name}:</strong> {formatKes(voucher.amountKes)} off your order with code <b>{voucher.code}</b>, until {voucherEndDay(voucher.endsAt)}.
      </span>
      <Link href="/shop">Shop now</Link>
    </aside>
  );
}
