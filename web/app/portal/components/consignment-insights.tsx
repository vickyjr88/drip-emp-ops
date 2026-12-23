"use client";

/**
 * How consignments turn out: what was taken to be shown, how much of it sold, what came back and what is still owed. For one reseller
 * or wholesaler, or across all of them with each ranked. Figures come from GET /consignments/analytics, for the pickups taken in the
 * period chosen. Money is valued at the agreed tier price: consigned, sold, returned, paid, owed (sold, not yet paid) and still out,
 * with what is owed split by age.
 */

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { apiRequest } from '../accounting/lib';
import { Consignment, STATUS, apiMessage, dayOf, pairs, shopDay, sizeOf, wholeMoney } from '../consignments/lib';
import { CollapseCard } from './collapse-card';
import { ItemThumb } from './item-thumb';
import './items.css';
import '../sales-report/sales-report.css';
import '../consignments/consignments.css';

type Figures = {
  pickups: number; openPickups: number; notSoldPickups: number; pairsTaken: number; pairsSold: number; pairsReturned: number; pairsLost: number; pairsOut: number;
  sellThrough: number | null; valueTaken: number; valueOut: number; valueSold: number; valueReturned: number; valueWrittenOff: number; collected: number; owed: number;
  exposure: number; oldestUnpaidDays: number | null; overdue: number; averageDaysToClose: number | null;
};
type AgingRow = { key: string; label: string; amount: number; debts: number };
type ResellerRow = Figures & { id: string; name: string; code: string | null; priceTier: string; phone: string; lastPickupAt: string };
type ProductRow = { productId: string; name: string; imageUrl: string | null; taken: number; sold: number; returned: number; out: number };
type Analytics = { summary: Figures; aging: AgingRow[]; resellers: ResellerRow[]; products: ProductRow[]; pickups: Consignment[] };

/** How many of a customer's pickups to list; the rest are one tap away on the consignments screen. */
const RECENT_PICKUPS = 10;
const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

type Period = 'all' | '30' | '90' | 'month' | 'custom';
const PERIODS: Array<[Period, string]> = [['all', 'All time'], ['30', '30 days'], ['90', '90 days'], ['month', 'This month'], ['custom', 'Custom']];
const rate = (value: number | null) => (value === null ? '—' : `${Math.round(value * 100)}%`);
const TIER: Record<string, string> = { RESELLER: 'Reseller', WHOLESALE: 'Wholesale', RETAIL: 'Retail' };

function Tile({ label, value, note }: { label: string; value: React.ReactNode; note?: React.ReactNode }) {
  return (
    <div className="srp-tile">
      <span className="srp-tile-label">{label}</span>
      <span className="srp-tile-value">{value}</span>
      {note ? <span className="srp-tile-note">{note}</span> : null}
    </div>
  );
}

export function ConsignmentInsights({ token, customerId, title = 'Consignments', defaultOpen = true }: { token: string; customerId?: string; title?: string; defaultOpen?: boolean }) {
  const [period, setPeriod] = useState<Period>('all');
  const [from, setFrom] = useState(() => shopDay(-29));
  const [to, setTo] = useState(() => shopDay());
  const [tier, setTier] = useState('');
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState<string | null>(null);

  const range = period === 'all' ? null
    : period === 'custom' ? { from, to }
    : period === 'month' ? { from: `${shopDay().slice(0, 8)}01`, to: shopDay() }
    : { from: shopDay(1 - Number(period)), to: shopDay() };
  const query = new URLSearchParams({
    ...(customerId ? { customerId } : {}),
    ...(tier ? { priceTier: tier } : {}),
    ...(range?.from ? { from: range.from } : {}),
    ...(range?.to ? { to: range.to } : {}),
  }).toString();

  useEffect(() => {
    const controller = new AbortController();
    apiRequest<Analytics>(`/consignments/analytics?${query}`, { signal: controller.signal }, token)
      .then((next) => { setData(next); setError(null); })
      .catch((e) => { if (!controller.signal.aborted) setError(apiMessage(e)); });
    return () => controller.abort();
  }, [query, token]);

  const s = data?.summary;

  return (
    <CollapseCard title={title} summary={s ? (s.owed > 0 || s.valueOut > 0 ? `${wholeMoney(s.owed)} owed · ${wholeMoney(s.valueOut)} out` : `${pairs(s.pairsTaken)} · ${rate(s.sellThrough)} sold`) : undefined} defaultOpen={defaultOpen} style={{ marginBottom: 16 }}>
      <div className="pchips" role="radiogroup" aria-label="Pickups taken in" style={{ marginBottom: 12 }}>
        {PERIODS.map(([value, label]) => <button key={value} type="button" role="radio" aria-checked={period === value} className={`pchip${period === value ? ' is-on' : ''}`} onClick={() => setPeriod(value)}>{label}</button>)}
      </div>
      {period === 'custom' ? (
        <div className="pform-row" style={{ marginBottom: 12, maxWidth: 440 }}>
          <label className="pform-field"><span>From</span><input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
          <label className="pform-field"><span>To</span><input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
        </div>
      ) : null}
      {!customerId ? (
        <div className="pchips" role="radiogroup" aria-label="Price list" style={{ marginBottom: 12 }}>
          {[['', 'Everyone'], ['RESELLER', 'Resellers'], ['WHOLESALE', 'Wholesalers']].map(([value, label]) => <button key={value} type="button" role="radio" aria-checked={tier === value} className={`pchip${tier === value ? ' is-on' : ''}`} onClick={() => setTier(value)}>{label}</button>)}
        </div>
      ) : null}

      {error ? <p className="portal-error">{error}</p> : null}
      {!data || !s ? (error ? null : <p className="portal-muted">Loading…</p>) : s.pickups === 0 ? (
        <div className="portal-empty-state">No pickups taken in this period.</div>
      ) : (
        <>
          <div className="srp-tiles con-tiles">
            <Tile label="Consigned" value={wholeMoney(s.valueTaken)} note={`${pairs(s.pairsTaken)} on ${s.pickups} pickup${s.pickups === 1 ? '' : 's'}`} />
            <Tile label="Sold" value={wholeMoney(s.valueSold)} note={`${pairs(s.pairsSold)} · ${s.sellThrough === null ? 'nothing decided yet' : `${rate(s.sellThrough)} sell-through`}`} />
            <Tile label="Returned" value={wholeMoney(s.valueReturned)} note={`${pairs(s.pairsReturned)}${s.pairsLost ? ` · ${s.pairsLost} written off (${wholeMoney(s.valueWrittenOff)})` : ''}`} />
            <Tile label="Paid" value={wholeMoney(s.collected)} note={s.averageDaysToClose === null ? undefined : s.averageDaysToClose < 1 ? 'usually settled the same day' : `settled in ${s.averageDaysToClose} days on average`} />
            <Tile label="Owed" value={<span className={s.owed > 0 ? 'con-owed' : undefined}>{wholeMoney(s.owed)}</span>} note={s.oldestUnpaidDays === null ? 'sold, not yet paid' : `oldest unpaid ${days(s.oldestUnpaidDays)}`} />
            <Tile label="Still out" value={wholeMoney(s.valueOut)} note={`${pairs(s.pairsOut)}${s.overdue ? ` · ${s.overdue} overdue` : ''}`} />
          </div>
          {s.valueOut > 0 ? (
            <p className="portal-muted con-exposure">If nothing more comes back: {wholeMoney(s.exposure)} ({wholeMoney(s.owed)} owed + {wholeMoney(s.valueOut)} still out).</p>
          ) : null}

          <h3>Unpaid, by age</h3>
          {s.owed > 0 ? (
            <ul className="con-aging">
              {data.aging.map((row) => (
                <li key={row.key} className={row.amount > 0 && row.key !== '0-7' ? 'is-late' : undefined}>
                  <span className="con-aging-label">{row.label}</span>
                  <span className="con-aging-bar" aria-hidden="true"><span style={{ width: `${Math.round((row.amount / s.owed) * 100)}%` }} /></span>
                  <span className="con-aging-value">{row.amount ? wholeMoney(row.amount) : '—'}{row.debts ? <span className="portal-muted"> · {row.debts}</span> : null}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="portal-muted">Nothing is owed for sales{customerId ? '' : ' in this period'}.</p>
          )}

          {!customerId ? (
            <>
              <h3>By reseller and wholesaler <span className="portal-muted con-h-note">biggest balance first</span></h3>
              <div className="portal-table-wrap">
                <table className="portal-data-table is-doc is-stack">
                  <thead><tr><th>Who</th><th>Consigned</th><th>Sold</th><th>Returned</th><th>Paid</th><th>Sell-through</th><th>Still out</th><th>Owed</th></tr></thead>
                  <tbody>
                    {data.resellers.map((row) => (
                      <tr key={row.id}>
                        <td className="is-title"><Link href={`/portal/resellers/${row.id}`}>{row.name}</Link> <span className="portal-muted">{TIER[row.priceTier] ?? row.priceTier}{row.overdue ? ` · ${row.overdue} overdue` : ''}</span></td>
                        <td data-label="Consigned">{wholeMoney(row.valueTaken)} <span className="portal-muted">· {row.pairsTaken}</span></td>
                        <td data-label="Sold">{wholeMoney(row.valueSold)} <span className="portal-muted">· {row.pairsSold}</span></td>
                        <td data-label="Returned">{row.valueReturned ? wholeMoney(row.valueReturned) : '—'}{row.pairsReturned ? <span className="portal-muted"> · {row.pairsReturned}</span> : null}</td>
                        <td data-label="Paid">{row.collected ? wholeMoney(row.collected) : '—'}</td>
                        <td data-label="Sell-through">{rate(row.sellThrough)}</td>
                        <td data-label="Still out">{row.valueOut ? `${wholeMoney(row.valueOut)} · ${row.pairsOut}` : '—'}</td>
                        <td data-label="Owed">{row.owed > 0 ? <strong className="con-owed">{wholeMoney(row.owed)}</strong> : '—'}{row.oldestUnpaidDays !== null ? <span className="portal-muted"> · {days(row.oldestUnpaidDays)}</span> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}

          <h3>Most taken</h3>
          <ul className="items">
            {data.products.map((p) => (
              <li key={p.productId} className="item">
                <ItemThumb src={p.imageUrl} name={p.name} small />
                <div className="item-main">
                  <span className="item-name">{p.name}</span>
                  <span className="item-sub">taken {p.taken} · sold {p.sold} · came back {p.returned}{p.out ? ` · ${p.out} still out` : ''}</span>
                </div>
              </li>
            ))}
          </ul>

          {customerId ? (
            <>
              <h3>Recent pickups</h3>
              <div className="portal-list-stack">
                {data.pickups.slice(0, RECENT_PICKUPS).map((c) => (
                  <div key={c.id} className="portal-record">
                    <div className="portal-list-row">
                      <div>
                        <div className="con-row-title"><strong>{c.reference}</strong><span className={STATUS[c.status].chip}>{STATUS[c.status].label}</span>{c.isOverdue ? <span className="portal-chip is-danger">Overdue</span> : null}</div>
                        <p>{c.lines.map((l) => `${l.variant.product.name}, ${sizeOf(l)}${l.quantityOut > 1 ? ` ×${l.quantityOut}` : ''}`).join(' · ')}</p>
                        <p className="portal-muted">{dayOf(c.issuedAt)} · {c.unitsSold} of {c.unitsOut} sold{c.soldTotal ? ` · ${wholeMoney(c.soldTotal)}` : ''}{c.balance > 0 ? ` · ${wholeMoney(c.balance)} owing` : ''}</p>
                      </div>
                      <div className="portal-action-row"><Link href={`/portal/consignments/${c.id}`} className="portal-inline-btn">Open</Link></div>
                    </div>
                  </div>
                ))}
              </div>
              {data.pickups.length > RECENT_PICKUPS || s.pickups > RECENT_PICKUPS ? (
                <p style={{ marginTop: 10 }}><Link href={`/portal/consignments?customer=${customerId}`} className="portal-inline-btn">All {s.pickups} pickups</Link></p>
              ) : null}
            </>
          ) : null}
        </>
      )}
    </CollapseCard>
  );
}
