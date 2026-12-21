"use client";

/**
 * The results half of the outreach screen: for one message (or all of them) over a period, how many people it reached, how many
 * read it, who wrote back or replied STOP, what failed and why, and the orders that followed. For an offer, every order that used
 * the code, split by whether the buyer had been sent it. Figures come from GET /whatsapp-outreach/analytics.
 */

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { apiRequest, formatDateTime } from '../accounting/lib';
import { ChartFrame, RankedBars, StackedBar } from '../analytics/charts';
import '../sales-report/sales-report.css';
import './outreach.css';

export type Audience = 'customers' | 'contacts';

type Funnel = {
  attempted: number; accepted: number; pending: number; delivered: number; read: number; failed: number; people: number;
  repliedAfter: number; stoppedAfter: number; orders: number; buyers: number; revenue: number;
};
type DayRow = { day: string; delivered: number; read: number; pending: number; failed: number };
/** undeliverable: failed with 131026 or 131049, so not sent it again (missing from older servers). */
type Coverage = { total: number; reached: number; left: number; undeliverable?: number };
export type Analytics = {
  kind: string;
  label: string;
  period: { days: number | null; from: string; to: string };
  attributionDays: number;
  totals: Funnel;
  medianMinutesToRead: number | null;
  byDay: DayRow[];
  failureReasons: Array<{ reason: string; count: number }>;
  senders: Array<{ sender: string; accepted: number }>;
  byKind: Array<Funnel & { kind: string }>;
  offer: null | {
    code: string; endsAt: string | null; live: boolean; orders: number; revenue: number; discountGiven: number;
    fromMessage: number; fromMessageRevenue: number; byChannel: Array<{ channel: string; count: number }>;
  };
  orders: Array<{ id: string; orderNumber: string; total: number; name: string | null; channel: string; placedAt: string; voucher: boolean; hoursAfterMessage: number }>;
  coverage: null | { customers: Coverage; contacts: Coverage };
};

/** Labels for the messages the shop sends automatically, which are not in the send list. */
export const AUTO_KIND_LABELS: Record<string, string> = {
  REVIEW_REQUEST: 'Review request (after delivery)',
  FOLLOWUP_CART: 'Abandoned-cart follow-up',
  FOLLOWUP_ORDER: 'Unpaid-order follow-up',
};
const SENDER_LABELS: Record<string, string> = {
  'whatsapp-subscription': 'Automatic welcome messages',
  mautic: 'Mautic campaign',
  'lead-followup': 'Cart and order follow-ups',
  'review-request': 'Review requests',
};
const CHANNEL_LABELS: Record<string, string> = { WEBSITE: 'Website', WEB: 'Website', IN_STORE: 'In the shop', APP: 'App', WHATSAPP: 'WhatsApp', CONSIGNMENT: 'Consignment', PHONE: 'Phone order' };

/** What Meta's commonest error codes mean, in words staff can act on. */
const REASON_HINTS: Array<[RegExp, string]> = [
  [/131049/, 'Meta held it back: this person has had several marketing messages lately. Not a problem with the number.'],
  [/131026/, 'The number cannot receive it: not on WhatsApp, an old app version, or they have not accepted the new terms.'],
  [/131042/, 'A billing problem on the WhatsApp Business account. Check the payment method in Meta Business Settings.'],
  [/131047/, 'More than 24 hours since they last wrote, and the message was not a template.'],
  [/131050/, 'They turned off marketing messages from businesses in WhatsApp.'],
  [/132001|132000|template/i, 'The template is missing, not approved yet, or its variables do not match.'],
  [/130472/, 'Part of a Meta experiment that holds back some marketing messages.'],
];
const hintFor = (reason: string) => REASON_HINTS.find(([pattern]) => pattern.test(reason))?.[1];

const PERIODS: Array<[string, string]> = [['1', 'Today'], ['7', '7 days'], ['30', '30 days'], ['all', 'All time']];
const COLORS = { read: 'var(--de-800, #06166e)', delivered: 'var(--de-400, #4a5cc4)', pending: 'var(--de-200, #c3c9ee)', failed: '#a4161a' };

const num = (n: number) => n.toLocaleString('en-KE');
const kes = (n: number) => `KES ${Math.round(n).toLocaleString('en-KE')}`;
const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—');
const minutes = (m: number | null) => (m === null ? null : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`);
const shortDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

export function countdown(endsAt: string | null, now = Date.now()): string | null {
  if (!endsAt) return null;
  const ms = new Date(endsAt).getTime() - now;
  if (ms <= 0) return null;
  const h = Math.floor(ms / 3_600_000);
  const d = Math.floor(h / 24);
  return d >= 1 ? `${d}d ${h % 24}h left` : h >= 1 ? `${h}h ${Math.floor((ms % 3_600_000) / 60_000)}m left` : `${Math.max(1, Math.floor(ms / 60_000))}m left`;
}

function Tile({ label, value, note }: { label: string; value: React.ReactNode; note?: React.ReactNode }) {
  return (
    <div className="srp-tile">
      <span className="srp-tile-label">{label}</span>
      <span className="srp-tile-value">{value}</span>
      {note ? <span className="srp-tile-note">{note}</span> : null}
    </div>
  );
}

/** Each day's messages as one column, split by what became of them. Days with nothing still take their place. */
function DayColumns({ days }: { days: DayRow[] }) {
  const max = Math.max(1, ...days.map((d) => d.read + d.delivered + d.pending + d.failed));
  const stride = Math.max(1, Math.ceil(days.length / 10));
  if (!days.length) return <p className="chart-empty">Nothing sent in this period.</p>;
  return (
    <div className="ow-cols" role="img" aria-label="Messages per day by outcome">
      {days.map((d, i) => {
        const total = d.read + d.delivered + d.pending + d.failed;
        const seg = (value: number, color: string) => (value ? <div style={{ height: `${(value / max) * 140}px`, background: color }} /> : null);
        return (
          <div key={d.day} className="ow-col" title={`${shortDay(d.day)}: ${total} sent · ${d.read} read · ${d.delivered} delivered · ${d.pending} waiting · ${d.failed} failed`}>
            {total && days.length <= 31 ? <span className="ow-col-total">{total}</span> : null}
            <div className="ow-col-stack">
              {seg(d.read, COLORS.read)}{seg(d.delivered, COLORS.delivered)}{seg(d.pending, COLORS.pending)}{seg(d.failed, COLORS.failed)}
            </div>
            <span className="ow-col-label">{i % stride === 0 || i === days.length - 1 ? shortDay(d.day) : ''}</span>
          </div>
        );
      })}
    </div>
  );
}

function FunnelRows({ t, offerOrders }: { t: Funnel; offerOrders?: number }) {
  const base = Math.max(t.accepted, 1);
  const rows: Array<{ label: string; value: number; note: string; tone?: string }> = [
    { label: 'Sent', value: t.accepted, note: `${num(t.people)} people` },
    { label: 'Delivered', value: t.delivered, note: pct(t.delivered, t.accepted), tone: 'is-soft' },
    { label: 'Read', value: t.read, note: pct(t.read, t.accepted) },
    { label: 'Wrote back', value: t.repliedAfter, note: pct(t.repliedAfter, t.people) + ' of people', tone: 'is-soft' },
    { label: 'Ordered', value: offerOrders ?? t.buyers, note: pct(offerOrders ?? t.buyers, t.people) + ' of people', tone: 'is-money' },
    { label: 'Replied STOP', value: t.stoppedAfter, note: pct(t.stoppedAfter, t.people) + ' of people', tone: 'is-bad' },
  ];
  return (
    <ul className="ow-funnel">
      {rows.map((r) => (
        <li key={r.label} className={r.tone}>
          <span className="ow-funnel-label">{r.label}</span>
          <div className="ow-funnel-track"><div className="ow-funnel-fill" style={{ width: `${Math.min(100, (r.value / base) * 100)}%` }} /></div>
          <span className="ow-funnel-num">{num(r.value)}<small>{r.note}</small></span>
        </li>
      ))}
    </ul>
  );
}

export function OutreachResults({
  token, kinds, defaultKind, refreshKey, onSendRemaining,
}: {
  token: string;
  kinds: Array<{ kind: string; label: string }>;
  defaultKind: string;
  refreshKey: number;
  onSendRemaining: (kind: string, audience: Audience) => void;
}) {
  const [kind, setKind] = useState(defaultKind);
  const [days, setDays] = useState(defaultKind === 'ALL' ? '7' : 'all');
  const [data, setData] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [allOrders, setAllOrders] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    apiRequest<Analytics>(`/whatsapp-outreach/analytics?${new URLSearchParams({ kind, days })}`, { signal: controller.signal }, token)
      .then((next) => { setData(next); setError(null); })
      .catch((e) => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not load the results.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [kind, days, token, refreshKey]);

  const labelFor = useMemo(() => {
    const map = new Map<string, string>([...kinds.map((k) => [k.kind, k.label] as [string, string]), ...Object.entries(AUTO_KIND_LABELS)]);
    return (k: string) => map.get(k) ?? k;
  }, [kinds]);

  const t = data?.totals;
  const offer = data?.offer;
  const left = offer ? countdown(offer.endsAt) : null;

  return (
    <section aria-label="Results">
      <div className="ow-filters">
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="srp-tile-label">Message</span>
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="ALL">Every WhatsApp message</option>
            <optgroup label="Sent from this screen">
              {kinds.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
            </optgroup>
            <optgroup label="Sent automatically">
              {Object.entries(AUTO_KIND_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </optgroup>
          </select>
        </label>
        <div className="pchips" role="radiogroup" aria-label="Period">
          {PERIODS.map(([value, label]) => (
            <button key={value} type="button" role="radio" aria-checked={days === value} className={`pchip${days === value ? ' is-on' : ''}`} onClick={() => setDays(value)}>{label}</button>
          ))}
        </div>
      </div>

      {error ? <article className="portal-card portal-error">{error}</article> : null}
      {!data && loading ? <article className="portal-card portal-loading">Loading results…</article> : null}

      {data && t ? (
        <div style={{ opacity: loading ? 0.6 : 1, transition: 'opacity 0.2s' }}>
          {offer ? (
            <div className={`ow-offer${offer.live ? '' : ' is-ended'}`}>
              <div>
                <span className="ow-offer-code">{offer.code}</span>
                <p>
                  {offer.live ? 'Live' : 'Not live'}{offer.endsAt ? ` · ${offer.live ? 'ends' : 'ended'} ${formatDateTime(offer.endsAt)}` : ''} ·{' '}
                  {num(offer.orders)} order{offer.orders === 1 ? '' : 's'} used the code, {kes(offer.revenue)} in sales, {kes(offer.discountGiven)} given away
                </p>
              </div>
              {left ? <span className="ow-countdown">{left}</span> : null}
            </div>
          ) : null}

          <div className="ow-tiles">
            <Tile label="People reached" value={num(t.people)} note={`${num(t.accepted)} messages accepted${t.attempted > t.accepted ? `, ${num(t.attempted - t.accepted)} refused` : ''}`} />
            <Tile label="Delivered" value={pct(t.delivered, t.accepted)} note={`${num(t.delivered)} reached the phone${t.pending ? ` · ${num(t.pending)} waiting for a report` : ''}`} />
            <Tile label="Read" value={pct(t.read, t.accepted)} note={`${num(t.read)} read${data.medianMinutesToRead !== null ? ` · usually within ${minutes(data.medianMinutesToRead)}` : ''}`} />
            <Tile label="Wrote back" value={num(t.repliedAfter)} note={`${num(t.stoppedAfter)} replied STOP (${pct(t.stoppedAfter, t.people)})`} />
            {offer ? (
              <Tile label={`Orders with ${offer.code}`} value={num(offer.fromMessage)} note={`${kes(offer.fromMessageRevenue)} from people we messaged · ${num(offer.orders - offer.fromMessage)} more used it some other way`} />
            ) : (
              <Tile label={`Ordered within ${data.attributionDays} days`} value={kes(t.revenue)} note={`${num(t.orders)} order${t.orders === 1 ? '' : 's'} from ${num(t.buyers)} people`} />
            )}
          </div>

          {t.attempted === 0 ? (
            <article className="portal-card"><div className="portal-empty-state">Nothing was sent {days === '1' ? 'today' : days === 'all' ? 'yet' : `in the last ${days} days`} for this message.</div></article>
          ) : (
            <div className="ow-grid">
              <ChartFrame
                title="From sent to sold"
                subtitle={`Delivered and read are out of messages sent; replies, orders and STOPs are out of people. An order counts when it was placed within ${data.attributionDays} days of the first message.`}
              >
                <FunnelRows t={t} offerOrders={offer ? offer.fromMessage : undefined} />
              </ChartFrame>

              <ChartFrame
                title="Sent per day"
                subtitle="Each column is a day in Nairobi time, split by what became of the messages."
                legend={[{ label: 'Read', color: COLORS.read }, { label: 'Delivered', color: COLORS.delivered }, { label: 'Waiting for a report', color: COLORS.pending }, { label: 'Failed', color: COLORS.failed }]}
                table={{ headers: ['Day', 'Read', 'Delivered', 'Waiting', 'Failed'], rows: data.byDay.filter((d) => d.read + d.delivered + d.pending + d.failed > 0).map((d) => [shortDay(d.day), d.read, d.delivered, d.pending, d.failed]) }}
              >
                <DayColumns days={data.byDay} />
              </ChartFrame>

              {offer ? (
                <ChartFrame title={`Who used ${offer.code}`} subtitle="Every order in the period that used the code. 'Sent the offer' means the buyer's number had been sent this message before they ordered.">
                  <StackedBar
                    valueFormat={num}
                    segments={[
                      { label: 'Sent the offer', value: offer.fromMessage, color: 'var(--chart-good, #1c7d47)' },
                      { label: 'Found it another way', value: offer.orders - offer.fromMessage, color: 'var(--de-300, #8a95dc)' },
                    ]}
                  />
                  {offer.byChannel.length ? (
                    <p className="ow-note">Where: {offer.byChannel.map((c) => `${CHANNEL_LABELS[c.channel] ?? c.channel} ${c.count}`).join(' · ')}</p>
                  ) : null}
                </ChartFrame>
              ) : null}

              {data.coverage ? (
                <ChartFrame title="Who has it" subtitle="Everyone who could be sent this message, and how many have received it. Already-sent people are never sent it twice.">
                  {(['customers', 'contacts'] as Audience[]).map((a) => {
                    const c = data.coverage![a];
                    return (
                      <div key={a} className="ow-meter">
                        <div className="ow-meter-head">
                          <strong>{a === 'customers' ? 'Customers' : 'People who messaged us'}</strong>
                          <span>{num(c.reached)} of {num(c.total)} · {pct(c.reached, c.total)}</span>
                        </div>
                        <div className="ow-meter-track"><div className="ow-meter-fill" style={{ width: c.total ? `${(c.reached / c.total) * 100}%` : 0 }} /></div>
                        {c.left > 0 ? (
                          <button type="button" className="portal-inline-btn" style={{ justifySelf: 'start' }} onClick={() => onSendRemaining(data.kind, a)}>
                            Send to the {num(c.left)} who have not had it →
                          </button>
                        ) : <span className="ow-hint">{c.undeliverable ? 'Everyone who can get it has it.' : 'Everyone has it.'}</span>}
                        {c.undeliverable ? (
                          <span className="ow-hint">{num(c.undeliverable)} not sent again: Meta couldn&apos;t deliver to them (131026) or held it back (131049).</span>
                        ) : null}
                      </div>
                    );
                  })}
                </ChartFrame>
              ) : null}

              {data.failureReasons.length ? (
                <ChartFrame title="Why messages failed" subtitle={`${num(t.failed)} did not arrive. Meta's own wording, with what it usually means.`}>
                  <RankedBars valueFormat={num} color="#a4161a" data={data.failureReasons.map((r) => ({ label: r.reason, value: r.count, sublabel: hintFor(r.reason) }))} />
                </ChartFrame>
              ) : null}

              {data.byKind.length ? (
                <article className="portal-card chart-card is-wide">
                  <header className="chart-card-head"><div><h3 className="chart-title">By message</h3><p className="chart-subtitle">Click a message to see it on its own.</p></div></header>
                  <div className="ow-table-wrap">
                    <table className="ow-table">
                      <thead><tr><th>Message</th><th className="num">Sent</th><th className="num">Delivered</th><th className="num">Read</th><th className="num">Failed</th><th className="num">Wrote back</th><th className="num">STOP</th><th className="num">Orders ({data.attributionDays}d)</th><th className="num">Sales</th></tr></thead>
                      <tbody>
                        {data.byKind.map((k) => (
                          <tr key={k.kind}>
                            <td><button type="button" className="ow-linkbtn" onClick={() => { setKind(k.kind); setDays('all'); }}>{labelFor(k.kind)}</button></td>
                            <td className="num">{num(k.accepted)}</td>
                            <td className="num">{pct(k.delivered, k.accepted)}</td>
                            <td className="num">{pct(k.read, k.accepted)}</td>
                            <td className="num">{num(k.failed)}</td>
                            <td className="num">{num(k.repliedAfter)}</td>
                            <td className="num">{num(k.stoppedAfter)}</td>
                            <td className="num">{num(k.orders)}</td>
                            <td className="num">{kes(k.revenue)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </article>
              ) : null}

              <ChartFrame title="Orders that followed" subtitle={`Orders by people who were sent this, within ${data.attributionDays} days of their first message. Cancelled and refunded orders are left out.`}>
                {data.orders.length === 0 ? <p className="chart-empty">No orders from these people yet.</p> : (
                  <div className="ow-table-wrap">
                    <table className="ow-table">
                      <thead><tr><th>Order</th><th>Customer</th><th className="num">Total</th><th>After</th></tr></thead>
                      <tbody>
                        {(allOrders ? data.orders : data.orders.slice(0, 8)).map((o) => (
                          <tr key={o.id}>
                            <td><Link href={`/portal/orders/${o.id}`}>{o.orderNumber}</Link>{o.voucher && offer ? <span className="portal-chip is-success is-dense" style={{ marginLeft: 6 }}>{offer.code}</span> : null}<span className="ow-hint">{CHANNEL_LABELS[o.channel] ?? o.channel}</span></td>
                            <td>{o.name || '—'}</td>
                            <td className="num">{kes(o.total)}</td>
                            <td>{o.hoursAfterMessage < 24 ? `${o.hoursAfterMessage} h` : `${Math.round(o.hoursAfterMessage / 24)} d`}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {data.orders.length > 8 ? (
                      <button type="button" className="portal-inline-btn" style={{ marginTop: 8 }} onClick={() => setAllOrders((v) => !v)}>
                        {allOrders ? 'Show fewer' : `Show all ${data.orders.length}`}
                      </button>
                    ) : null}
                  </div>
                )}
              </ChartFrame>

              {data.senders.length ? (
                <ChartFrame title="Who sent them" subtitle="Messages accepted, by the member of staff or the automatic sender that started them.">
                  <RankedBars valueFormat={num} data={data.senders.map((s) => ({ label: SENDER_LABELS[s.sender] ?? s.sender, value: s.accepted }))} />
                </ChartFrame>
              ) : null}
            </div>
          )}
          <p className="ow-note">
            Delivered and read come from WhatsApp&apos;s delivery reports; people who switched off read receipts show as delivered, so the real read rate is a little higher.
            &ldquo;Wrote back&rdquo; means they sent the shop a WhatsApp message after this one. People are matched on their phone number.
          </p>
        </div>
      ) : null}
    </section>
  );
}
