"use client";

/**
 * What one customer has bought: a glance at them as a customer, then any day, week, month or range, itemised with photos. The figures come
 * from GET /customers/:id/analytics, which counts a purchase the way the Sales Report counts a sale.
 */
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { CollapseCard } from '../../components/collapse-card';
import { ItemThumb } from '../../components/item-thumb';
import { downloadCsv, toCsv } from '../../components/list-export';
import { apiRequest, formatDateTime, formatMoney } from '../../accounting/lib';
import { SalesBars } from '../../sales-report/sales-bars';
import { Mode, addDays, fmt, isDay, spanOf, step, titleOf } from '../../sales-report/periods';
import '../../sales-report/sales-report.css';
import './customer-insights.css';

type View = 'all' | Mode;
type Line = { productId: string; name: string; brand: string | null; imageUrl: string | null; size: string; sku: string; quantity: number; unitPrice: number; amount: number };
type Visit = {
  kind: 'ORDER' | 'PICKUP'; id: string; number: string; status: string; channel: string; storeName: string; at: string;
  total: number; amountPaid: number | null; closeReason: string | null; linkedByPhone: boolean; purchase: boolean; lines: Line[];
};
type Item = { productId: string; name: string; brand: string | null; imageUrl: string | null; units: number; amount: number; times: number; lastAt: string; sizes: Array<{ size: string; units: number }> };
type Ranked = Array<{ name: string; units: number }>;
type Counted = Array<{ name: string; count: number; amount: number }>;
type Analytics = {
  today: string; period: View; range: { from: string; to: string }; grouping: 'day' | 'week' | 'month';
  summary: { spent: number; purchases: number; units: number; averagePurchase: number; discounts: number; received: number; unpaid: { count: number; value: number }; closed: { count: number; value: number }; grossProfit: number | null; unitsWithoutCost: number };
  comparison: { from: string; to: string; spent: number; changes: { spent: number | null; purchases: number | null; units: number | null; averagePurchase: number | null } } | null;
  series: Array<{ key: string; label: string; from: string; revenue: number; sales: number }>;
  items: Item[];
  history: Visit[];
  historyTotal: number;
  lifetime: {
    spent: number; purchases: number; units: number; firstAt: string | null; lastAt: string | null; daysSinceLast: number | null; averageDaysBetween: number | null;
    owes: number; unpaid: { count: number; value: number }; closed: number; outOnPickup: { units: number; value: number };
    favourites: { sizes: Ranked; brands: Ranked; categories: Ranked }; howTheyBuy: Counted; where: Counted; howTheyPay: Counted;
  };
  linkedByPhone: number;
};

const VIEWS: Array<[View, string]> = [['all', 'All time'], ['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['range', 'Custom']];
const STATUS: Record<string, { label: string; cls: string }> = {
  PENDING: { label: 'Unpaid', cls: 'portal-chip' }, PAID: { label: 'Paid', cls: 'portal-chip is-success' }, PACKED: { label: 'Packed', cls: 'portal-chip is-success' },
  SHIPPED: { label: 'Shipped', cls: 'portal-chip is-success' }, DELIVERED: { label: 'Delivered', cls: 'portal-chip is-success' },
  CANCELLED: { label: 'Cancelled', cls: 'portal-chip is-danger' }, REFUNDED: { label: 'Refunded', cls: 'portal-chip is-danger' },
  SOLD: { label: 'Sold from pickup', cls: 'portal-chip is-success' },
};
const NAMES: Record<string, string> = {
  IN_STORE: 'In store', WHATSAPP: 'WhatsApp', PHONE: 'Phone call', INSTAGRAM: 'Instagram', TIKTOK: 'TikTok', WEBSITE: 'Website', CONSIGNMENT: 'Pickups',
  MPESA: 'M-Pesa', CASH: 'Cash', CARD: 'Card', BANK_TRANSFER: 'Bank transfer', PAYSTACK: 'Paystack (online)',
};
const nameOf = (key: string) => NAMES[key] ?? key.replace(/_/g, ' ').toLowerCase();
const money = (v: number) => formatMoney(v).replace(/\.00$/, '');
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const dayOf = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'short', year: 'numeric' });
/** The shop's day (Nairobi) a moment falls on, as YYYY-MM-DD. */
const dayKey = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
const ago = (days: number) => (days === 0 ? 'Today' : days === 1 ? 'Yesterday' : `${days} days ago`);

const errorText = (e: unknown) => {
  const raw = e instanceof Error ? e.message : String(e);
  try { const m = JSON.parse(raw)?.message; return Array.isArray(m) ? m.join(' ') : m || raw; } catch { return raw; }
};

function Delta({ value }: { value: number | null }) {
  if (value === null) return <span className="srp-delta is-flat">Nothing earlier to compare</span>;
  const rounded = Math.round(value);
  if (rounded === 0) return <span className="srp-delta is-flat">No change</span>;
  return <span className={`srp-delta ${rounded > 0 ? 'is-good' : 'is-bad'}`}>{rounded > 0 ? '▲' : '▼'} {Math.abs(rounded).toLocaleString('en-KE')}% {rounded > 0 ? 'up' : 'down'}</span>;
}

function Tile({ label, value, note, delta }: { label: string; value: React.ReactNode; note?: React.ReactNode; delta?: React.ReactNode }) {
  return (
    <div className="srp-tile">
      <span className="srp-tile-label">{label}</span>
      <span className="srp-tile-value">{value}</span>
      {delta}
      {note ? <span className="srp-tile-note">{note}</span> : null}
    </div>
  );
}

/** The day the shop is on, from the device: good enough to open on, and the server's own "today" takes over once it answers. */
const deviceDay = () => dayKey(new Date().toISOString());

function viewFromAddress() {
  const q = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
  const view = (VIEWS.some(([key]) => key === q.get('period')) ? q.get('period') : 'all') as View;
  const today = deviceDay();
  const pick = (name: string, fallback: string) => (isDay(q.get(name)) ? (q.get(name) as string) : fallback);
  return { view, anchor: pick('date', today), rangeFrom: pick('from', addDays(today, -29)), rangeTo: pick('to', today) };
}

export function CustomerInsights({ customerId, token, customerName }: { customerId: string; token: string; customerName: string }) {
  const [start] = useState(viewFromAddress);
  const [view, setView] = useState<View>(start.view);
  const [anchor, setAnchor] = useState(start.anchor);
  const [rangeFrom, setRangeFrom] = useState(start.rangeFrom);
  const [rangeTo, setRangeTo] = useState(start.rangeTo);
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [allItems, setAllItems] = useState(false);
  const [shownVisits, setShownVisits] = useState(10);

  const today = data?.today ?? deviceDay();
  const span = view === 'all' ? null : spanOf(view, anchor, rangeFrom, rangeTo, today);
  const query = span ? `period=${view}&from=${span.from}&to=${span.to}` : 'period=all';

  const load = useCallback(async (signal: AbortSignal) => {
    setLoading(true);
    try {
      const next = await apiRequest<Analytics>(`/customers/${customerId}/analytics?${query}`, { signal }, token);
      setData(next);
      setError(null);
    } catch (e) {
      if (!signal.aborted) setError(errorText(e));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [customerId, query, token]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // The choice stays in the address, so coming back from an order returns to the same period.
  useEffect(() => {
    const q = new URLSearchParams();
    if (view !== 'all') q.set('period', view);
    if (view === 'range') { q.set('from', rangeFrom); q.set('to', rangeTo); } else if (view !== 'all') q.set('date', anchor);
    const text = q.toString(); // not q.size, which older iPhones lack
    window.history.replaceState(null, '', `${window.location.pathname}${text ? `?${text}` : ''}`);
    setAllItems(false);
    setShownVisits(10);
  }, [view, anchor, rangeFrom, rangeTo]);

  if (error && !data) return <article className="portal-card portal-error">{error}</article>;
  if (!data) return <article className="portal-card">Working out what they have bought…</article>;

  const { lifetime, summary, comparison } = data;
  const title = view === 'all' || !span ? 'Everything they have bought' : titleOf(view, span.from, span.to, today);
  const items = allItems ? data.items : data.items.slice(0, 8);
  const bars = data.series.map((s) => ({ key: s.key, label: s.label, short: data.grouping === 'month' ? s.label : fmt(s.from, { day: 'numeric', month: 'short' }), revenue: s.revenue, sales: s.sales }));
  const lastDay = lifetime.lastAt ? dayKey(lifetime.lastAt) : null;

  const preferences: Array<[string, string]> = [
    ['Sizes', lifetime.favourites.sizes.map((r) => `${r.name} (${r.units})`).join(', ')],
    ['Brands', lifetime.favourites.brands.map((r) => `${r.name} (${r.units})`).join(', ')],
    ['Kinds', lifetime.favourites.categories.map((r) => `${r.name} (${r.units})`).join(', ')],
    ['Buys via', lifetime.howTheyBuy.map((r) => `${nameOf(r.name)} (${r.count})`).join(', ')],
    ['Pays by', lifetime.howTheyPay.map((r) => `${nameOf(r.name)} (${r.count})`).join(', ')],
    ['Shop', lifetime.where.map((r) => `${r.name} (${r.count})`).join(', ')],
  ].filter((row): row is [string, string] => Boolean(row[1]));

  const exportItems = () => downloadCsv(
    toCsv(data.items, [
      { header: 'Product', value: (i) => i.name },
      { header: 'Brand', value: (i) => i.brand ?? '' },
      { header: 'Sizes', value: (i) => i.sizes.map((s) => `${s.size} x${s.units}`).join('; ') },
      { header: 'Quantity', value: (i) => i.units },
      { header: 'Amount (KES)', value: (i) => i.amount },
      { header: 'Times bought', value: (i) => i.times },
      { header: 'Last bought', value: (i) => dayKey(i.lastAt) },
    ]),
    `${customerName.trim().replace(/\W+/g, '-').toLowerCase() || 'customer'}-bought-${data.range.from}-to-${data.range.to}.csv`,
  );

  return (
    <>
      <section className="srp-tiles" aria-label="About this customer">
        <Tile label="Spent all time" value={money(lifetime.spent)} note={`${plural(lifetime.purchases, 'purchase')} · ${plural(lifetime.units, 'item')}`} />
        <Tile label="Last bought" value={lifetime.daysSinceLast === null ? 'Never' : ago(lifetime.daysSinceLast)} note={lifetime.firstAt ? `First bought ${dayOf(lifetime.firstAt)}` : 'No purchases yet'} />
        <Tile label="Comes back" value={lifetime.averageDaysBetween === null ? '—' : `Every ${plural(lifetime.averageDaysBetween, 'day')}`} note={lifetime.averageDaysBetween === null ? 'Needs purchases on two different days' : 'On average, between purchases'} />
        <Tile
          label="Owes now" value={lifetime.owes > 0 ? money(lifetime.owes) : 'Nothing'}
          note={[
            lifetime.unpaid.count ? `${plural(lifetime.unpaid.count, 'unpaid order')} (${money(lifetime.unpaid.value)}) not counted` : '',
            lifetime.outOnPickup.units ? `${plural(lifetime.outOnPickup.units, 'item')} out on pickup, worth ${money(lifetime.outOnPickup.value)}` : '',
          ].filter(Boolean).join('. ') || undefined}
        />
      </section>

      {preferences.length ? (
        <CollapseCard title="What they like" summary={lifetime.favourites.sizes[0]?.name}>
          <div className="portal-info-list">
            {preferences.map(([label, value]) => (
              <div key={label} className="portal-info-row"><span>{label}</span><strong>{value}</strong></div>
            ))}
          </div>
        </CollapseCard>
      ) : null}

      <article className="portal-card" aria-busy={loading}>
        <div className="srp-bar">
          <div className="srp-seg" role="group" aria-label="Kind of period">
            {VIEWS.map(([key, label]) => (
              <button key={key} type="button" className={view === key ? 'is-on' : ''} aria-pressed={view === key} onClick={() => { setView(key); if (key !== 'range') setAnchor(today); }}>{label}</button>
            ))}
          </div>
          {view === 'day' || view === 'week' || view === 'month' ? (
            <div className="srp-stepper">
              <button type="button" className="srp-arrow" aria-label="Earlier" onClick={() => setAnchor(step(view, anchor, -1))}>‹</button>
              {view === 'month'
                ? <input type="month" aria-label="Month" value={anchor.slice(0, 7)} max={today.slice(0, 7)} onChange={(e) => e.target.value && setAnchor(`${e.target.value}-01`)} />
                : <input type="date" aria-label={view === 'week' ? 'Any day of the week' : 'Day'} value={anchor} max={today} onChange={(e) => e.target.value && setAnchor(e.target.value)} />}
              <button type="button" className="srp-arrow" aria-label="Later" disabled={!span || span.to >= today} onClick={() => setAnchor(step(view, anchor, 1))}>›</button>
            </div>
          ) : null}
          {view === 'range' ? (
            <div className="srp-stepper">
              <input type="date" aria-label="From" value={rangeFrom} max={today} onChange={(e) => e.target.value && setRangeFrom(e.target.value)} />
              <span aria-hidden="true">to</span>
              <input type="date" aria-label="To" value={rangeTo} max={today} onChange={(e) => e.target.value && setRangeTo(e.target.value)} />
            </div>
          ) : null}
        </div>
        <h2 className="srp-title">{title}</h2>
        {comparison ? <p className="portal-muted srp-compared">Compared with {fmt(comparison.from)}{comparison.from === comparison.to ? '' : ` – ${fmt(comparison.to)}`} ({money(comparison.spent)})</p> : null}
        {error ? <p className="portal-error">{error}</p> : null}

        <div className="srp-tiles ci-period-tiles">
          <Tile label="Spent" value={money(summary.spent)} delta={comparison ? <Delta value={comparison.changes.spent} /> : undefined} note={summary.discounts > 0 ? `${money(summary.discounts)} given in discounts` : undefined} />
          <Tile label="Purchases" value={summary.purchases} delta={comparison ? <Delta value={comparison.changes.purchases} /> : undefined} note={summary.purchases ? `${money(summary.averagePurchase)} each on average` : undefined} />
          <Tile label="Items" value={summary.units} delta={comparison ? <Delta value={comparison.changes.units} /> : undefined} />
          <Tile
            label="Money received" value={money(summary.received)}
            note={summary.grossProfit === null ? undefined : `Estimated profit ${money(summary.grossProfit)}${summary.unitsWithoutCost ? ` (${plural(summary.unitsWithoutCost, 'item')} with no buying price)` : ''}`}
          />
        </div>

        {data.series.filter((s) => s.revenue > 0).length > 1 ? (
          <div className="ci-chart">
            <h3>Spent per {data.grouping}</h3>
            <SalesBars data={bars} />
          </div>
        ) : null}

        <div className="ci-head">
          <h3>What they bought</h3>
          {data.items.length ? <button type="button" className="portal-inline-btn" onClick={exportItems}>Download CSV</button> : null}
        </div>
        {data.items.length === 0 ? (
          <div className="portal-empty-state">
            {lifetime.lastAt && view !== 'all'
              ? <>Nothing bought in this period. They last bought on {dayOf(lifetime.lastAt)}.{' '}
                  <button type="button" className="srp-link" onClick={() => { setView('month'); setAnchor(lastDay!); }}>Show that month</button></>
              : 'Nothing bought yet.'}
          </div>
        ) : (
          <ul className="items">
            {items.map((item) => (
              <li key={item.productId} className="item">
                <ItemThumb src={item.imageUrl} name={item.name} />
                <div className="item-main">
                  <strong className="item-name">{item.name}</strong>
                  <span className="item-sub">{item.sizes.map((s) => (s.units > 1 ? `${s.size} × ${s.units}` : s.size)).join(', ')}</span>
                  <span className="item-sub">Last bought {dayOf(item.lastAt)}{item.times > 1 ? ` · ${item.times} times` : ''}</span>
                </div>
                <div className="item-money">
                  <span className="item-sub">{plural(item.units, 'item')}</span>
                  <strong>{money(item.amount)}</strong>
                </div>
              </li>
            ))}
          </ul>
        )}
        {data.items.length > 8 ? (
          <button type="button" className="portal-inline-btn ci-more" onClick={() => setAllItems((v) => !v)}>{allItems ? 'Show fewer' : `Show all ${data.items.length} products`}</button>
        ) : null}
      </article>

      <CollapseCard title="Orders" summary={`${data.historyTotal}`} defaultOpen>
        {data.linkedByPhone ? <p className="portal-muted">{plural(data.linkedByPhone, 'order')} rung up under their phone number without being linked to them {data.linkedByPhone === 1 ? 'is' : 'are'} included.</p> : null}
        {data.history.length === 0 ? (
          <div className="portal-empty-state">{view === 'all' ? 'No orders for this customer yet.' : 'No orders in this period.'}</div>
        ) : (
          data.history.slice(0, shownVisits).map((visit) => {
            const status = STATUS[visit.status] ?? { label: visit.status, cls: 'portal-chip' };
            const owing = visit.purchase && visit.amountPaid !== null ? visit.total - visit.amountPaid : 0;
            return (
              <section key={`${visit.kind}-${visit.id}-${visit.at}`} className={`ci-visit${visit.purchase ? '' : ' is-not-bought'}`}>
                <header>
                  <div>
                    <Link href={visit.kind === 'ORDER' ? `/portal/orders/${visit.id}` : '/portal/consignments'}><strong>{visit.number}</strong></Link>
                    <span className="item-sub">{formatDateTime(visit.at)} · {visit.storeName} · {visit.kind === 'PICKUP' ? 'Pickup' : nameOf(visit.channel)}{visit.linkedByPhone ? ' · matched by phone' : ''}</span>
                  </div>
                  <div className="ci-visit-money">
                    <strong>{money(visit.total)}</strong>
                    <span className={status.cls}>{status.label}</span>
                    {owing > 0 ? <span className="ci-owing">{money(owing)} owing</span> : null}
                  </div>
                </header>
                {visit.closeReason ? <p className="item-sub">Reason: {visit.closeReason}</p> : null}
                <ul>
                  {visit.lines.map((line, index) => (
                    <li key={index}>
                      <ItemThumb src={line.imageUrl} name={line.name} small />
                      <div className="item-main">
                        <span>{line.name}</span>
                        <span className="item-sub">{line.size} · {line.quantity} × {money(line.unitPrice)}</span>
                      </div>
                      <span className="ci-line-amount">{money(line.amount)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })
        )}
        {data.history.length > shownVisits ? (
          <button type="button" className="portal-inline-btn ci-more" onClick={() => setShownVisits((n) => n + 20)}>Show more ({data.history.length - shownVisits} left)</button>
        ) : null}
        {data.historyTotal > data.history.length && data.history.length <= shownVisits ? (
          <p className="portal-muted">Showing the latest {data.history.length} of {data.historyTotal}. Choose a shorter period to see older ones.</p>
        ) : null}
      </CollapseCard>
    </>
  );
}
