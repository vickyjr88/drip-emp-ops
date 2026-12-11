"use client";

/**
 * How consignments turn out: what was taken to be shown, how much of it sold, what came back and what is still owed. For one reseller
 * or wholesaler, or across all of them with each ranked. Figures come from GET /consignments/analytics, for the pickups taken in the
 * period chosen.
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
  sellThrough: number | null; valueTaken: number; valueOut: number; valueSold: number; collected: number; owed: number; overdue: number; averageDaysToClose: number | null;
};
type ResellerRow = Figures & { id: string; name: string; code: string | null; priceTier: string; phone: string; lastPickupAt: string };
type ProductRow = { productId: string; name: string; imageUrl: string | null; taken: number; sold: number; returned: number; out: number };
type Analytics = { summary: Figures; resellers: ResellerRow[]; products: ProductRow[]; pickups: Consignment[] };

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
    <CollapseCard title={title} summary={s ? `${pairs(s.pairsTaken)} · ${rate(s.sellThrough)} sold` : undefined} defaultOpen={defaultOpen} style={{ marginBottom: 16 }}>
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
            <Tile label="Pairs taken" value={s.pairsTaken} note={`${s.pickups} pickup${s.pickups === 1 ? '' : 's'} · ${wholeMoney(s.valueTaken)}`} />
            <Tile label="Sold" value={s.pairsSold} note={s.sellThrough === null ? 'nothing decided yet' : `${rate(s.sellThrough)} of those decided`} />
            <Tile label="Came back" value={s.pairsReturned} note={s.pairsLost ? `${s.pairsLost} written off` : s.notSoldPickups ? `${s.notSoldPickups} pickup${s.notSoldPickups === 1 ? '' : 's'} sold nothing` : undefined} />
            <Tile label="Still out" value={s.pairsOut} note={`${wholeMoney(s.valueOut)}${s.overdue ? ` · ${s.overdue} overdue` : ''}`} />
            <Tile label="Sales" value={wholeMoney(s.valueSold)} note={`${wholeMoney(s.collected)} paid`} />
            <Tile label="Owing" value={wholeMoney(s.owed)} note={s.averageDaysToClose === null ? undefined : s.averageDaysToClose < 1 ? 'usually settled the same day' : `settled in ${s.averageDaysToClose} days on average`} />
          </div>

          {!customerId ? (
            <>
              <h3>By reseller</h3>
              <div className="portal-table-wrap">
                <table className="portal-data-table is-doc is-stack">
                  <thead><tr><th>Who</th><th>Taken</th><th>Sold</th><th>Came back</th><th>Out</th><th>Sold rate</th><th>Sales</th><th>Owing</th></tr></thead>
                  <tbody>
                    {data.resellers.map((row) => (
                      <tr key={row.id}>
                        <td className="is-title"><Link href={`/portal/resellers/${row.id}`}>{row.name}</Link> <span className="portal-muted">{TIER[row.priceTier]}{row.overdue ? ` · ${row.overdue} overdue` : ''}</span></td>
                        <td data-label="Pairs taken">{row.pairsTaken}</td>
                        <td data-label="Sold">{row.pairsSold}</td>
                        <td data-label="Came back">{row.pairsReturned}</td>
                        <td data-label="Still out">{row.pairsOut}</td>
                        <td data-label="Sold rate">{rate(row.sellThrough)}</td>
                        <td data-label="Sales">{wholeMoney(row.valueSold)}</td>
                        <td data-label="Owing">{row.owed > 0 ? wholeMoney(row.owed) : '—'}</td>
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
              <h3>Their pickups</h3>
              <div className="portal-list-stack">
                {data.pickups.map((c) => (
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
            </>
          ) : null}
        </>
      )}
    </CollapseCard>
  );
}
