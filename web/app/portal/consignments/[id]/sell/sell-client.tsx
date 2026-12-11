"use client";

/**
 * Reporting back on a pickup: which pairs sold (they become an order, with the money taken), which came home, and which stay out.
 * Three steps on a phone, one screen on a desktop, like keying in an order.
 */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { EliteLayout } from '../../../../components/elite-layout';
import { PortalShell } from '../../../components/portal-shell';
import { Wizard, WizStep } from '../../../components/wizard';
import { ItemThumb } from '../../../components/item-thumb';
import { useErrorState, useFeedbackState } from '../../../components/notifications';
import {
  AuthProfile, TOKEN_KEY, apiRequest, canReadRbacFor, formatMoney, hasPermission, loadProfile, roleLabelFor,
} from '../../../accounting/lib';
import { Consignment, held, imageOf, pairs, sizeOf } from '../../lib';
import '../../../components/items.css';
import '../../consignments.css';

const METHODS: Array<[string, string]> = [['MPESA', 'M-Pesa'], ['CASH', 'Cash'], ['CARD', 'Card'], ['BANK_TRANSFER', 'Bank']];
const num = (text: string) => { const n = Number(text); return Number.isFinite(n) ? n : 0; };
type Entry = { sold: number; returned: number; price: string };

function Stepper({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (n: number) => void }) {
  const set = (n: number) => onChange(Math.max(0, Math.min(max, n)));
  return (
    <div>
      <span>{label}</span>
      <div className="pline-qty">
        <button type="button" aria-label={`${label}: one fewer`} disabled={value <= 0} onClick={() => set(value - 1)}>−</button>
        <input type="number" inputMode="numeric" min={0} max={max} aria-label={label} value={value} onChange={(e) => set(Math.floor(num(e.target.value)))} />
        <button type="button" aria-label={`${label}: one more`} disabled={value >= max} onClick={() => set(value + 1)}>+</button>
      </div>
    </div>
  );
}

export default function SellClient({ consignmentId }: { consignmentId: string }) {
  const router = useRouter();
  const [initialized, setInitialized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<AuthProfile | null>(null);
  const [pickup, setPickup] = useState<Consignment | null>(null);
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [pay, setPay] = useState({ on: true, method: 'MPESA', amount: '', reference: '' });
  const [payTouched, setPayTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useErrorState();
  const [, setFeedback] = useFeedbackState();

  useEffect(() => { setToken(window.localStorage.getItem(TOKEN_KEY)); setInitialized(true); }, []);

  const load = useCallback(async (authToken: string) => {
    setLoading(true);
    try {
      const [nextProfile, found] = await Promise.all([
        loadProfile(authToken),
        apiRequest<Consignment>(`/consignments/${consignmentId}`, { method: 'GET' }, authToken),
      ]);
      setProfile(nextProfile);
      setPickup(found);
      // The usual case is that what they took is what sold.
      setEntries(Object.fromEntries(found.lines.filter((l) => held(l) > 0).map((l) => [l.id, { sold: held(l), returned: 0, price: String(Number(l.unitPrice)) }])));
    } catch (error) {
      setErrorMessage(error);
    } finally {
      setLoading(false);
    }
  }, [consignmentId, setErrorMessage]);

  useEffect(() => {
    if (!initialized) return;
    if (!token) { setLoading(false); return; }
    void load(token);
  }, [initialized, token, load]);

  const lines = (pickup?.lines ?? []).filter((l) => held(l) > 0);
  const entry = (id: string): Entry => entries[id] ?? { sold: 0, returned: 0, price: '0' };
  const patch = (id: string, change: Partial<Entry>) => setEntries((current) => ({ ...current, [id]: { ...current[id], ...change } }));
  const all = (kind: 'sold' | 'returned') => setEntries((current) => Object.fromEntries(lines.map((l) => [l.id, { ...current[l.id], sold: kind === 'sold' ? held(l) : 0, returned: kind === 'returned' ? held(l) : 0 }])));

  const soldPairs = lines.reduce((n, l) => n + entry(l.id).sold, 0);
  const returnedPairs = lines.reduce((n, l) => n + entry(l.id).returned, 0);
  const stayingPairs = lines.reduce((n, l) => n + held(l) - entry(l.id).sold - entry(l.id).returned, 0);
  const total = lines.reduce((sum, l) => sum + entry(l.id).sold * num(entry(l.id).price), 0);
  const canPay = hasPermission(profile, 'order-payment.create');
  const paying = soldPairs > 0 && canPay && pay.on && num(pay.amount) > 0;
  const paid = paying ? num(pay.amount) : 0;

  // Until the person types an amount themselves, the payment is the whole total.
  useEffect(() => { if (!payTouched) setPay((p) => ({ ...p, amount: total > 0 ? String(Math.round(total * 100) / 100) : '' })); }, [total, payTouched]);

  const nothing = soldPairs + returnedPairs === 0 ? 'Say how many sold or came back.' : null;
  const tooMuch = paying && paid > total + 0.001 ? 'The payment is more than the total.' : null;
  const problems = [nothing, tooMuch].filter(Boolean) as string[];

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!token || !pickup || problems.length || saving) return;
    setSaving(true);
    try {
      if (soldPairs > 0) {
        const made = await apiRequest<{ orderId: string; orderNumber: string }>(`/consignments/${pickup.id}/sell`, {
          method: 'POST',
          body: JSON.stringify({
            lines: lines.filter((l) => entry(l.id).sold + entry(l.id).returned > 0)
              .map((l) => ({ lineId: l.id, sold: entry(l.id).sold, returned: entry(l.id).returned, unitPrice: num(entry(l.id).price) })),
            payment: paying ? { amount: paid, method: pay.method, reference: pay.reference.trim() || undefined } : undefined,
          }),
        }, token);
        setFeedback(`${made.orderNumber} created from ${pickup.reference}.`);
        router.push(`/portal/orders/${made.orderId}`);
      } else {
        await apiRequest(`/consignments/${pickup.id}/return`, {
          method: 'POST',
          body: JSON.stringify({ lines: lines.filter((l) => entry(l.id).returned > 0).map((l) => ({ lineId: l.id, quantity: entry(l.id).returned })) }),
        }, token);
        setFeedback(`${pairs(returnedPairs)} back on the shelf.`);
        router.push(`/portal/consignments/${pickup.id}`);
      }
    } catch (error) {
      setErrorMessage(error);
      setSaving(false);
    }
  }

  if (!initialized || loading) {
    return (
      <EliteLayout active="portal"><main className="lp-main-content portal-main"><section className="lp-container" style={{ paddingTop: 72 }}><article className="portal-card portal-loading">Loading…</article></section></main></EliteLayout>
    );
  }
  if (!token || !profile) {
    return (
      <EliteLayout active="portal"><main className="lp-main-content portal-main"><section className="lp-container" style={{ paddingTop: 72 }}>
        <article className="portal-card"><h2>Authentication required</h2><Link href="/portal" className="portal-primary-btn" style={{ display: 'inline-flex', width: 'fit-content' }}>Go to Portal Login</Link></article>
      </section></main></EliteLayout>
    );
  }

  const allowed = hasPermission(profile, 'consignment.update') && hasPermission(profile, 'order.create');
  const submitLabel = soldPairs > 0 ? 'Create order' : 'Put back on the shelf';

  return (
    <EliteLayout active="portal">
      <main className="lp-main-content portal-main is-authenticated">
        <section className="lp-container portal-auth-section">
          <PortalShell
            active="consignments"
            pageTitle={pickup ? 'Report back' : 'Pickup not found'}
            pageSubtitle={pickup ? `${pickup.reference} · ${pickup.customer.name}` : undefined}
            email={profile.email}
            roleLabel={roleLabelFor(profile)}
            permissionCount={profile.permissions?.length || 0}
            canReadRbac={canReadRbacFor(profile)}
            canReadUsers={hasPermission(profile, 'user.read')}
            onLogout={() => { window.localStorage.removeItem(TOKEN_KEY); window.location.href = '/portal'; }}
          >
            {errorMessage ? <article className="portal-card portal-error">{errorMessage}</article> : null}

            {!allowed ? (
              <article className="portal-card"><h2>You cannot do this</h2><p className="portal-muted">Selling from a pickup needs the consignment.update and order.create permissions.</p></article>
            ) : !pickup || pickup.status !== 'OPEN' || !lines.length ? (
              <article className="portal-card">
                <h2>Nothing is still out</h2>
                <p className="portal-muted">This pickup is already closed.</p>
                <Link href={pickup ? `/portal/consignments/${pickup.id}` : '/portal/consignments'} className="portal-ghost-btn" style={{ display: 'inline-flex', width: 'fit-content' }}>{pickup ? 'View the pickup' : 'All pickups'}</Link>
              </article>
            ) : (
              <Wizard
                titles={['What sold', 'Payment', 'Review']}
                submitLabel={submitLabel}
                saving={saving}
                submitDisabled={problems.length > 0}
                desktopBar={false}
                onCancel={() => router.push(`/portal/consignments/${pickup.id}`)}
                check={(step) => (step === 0 ? nothing : step === 1 ? tooMuch : null)}
              >
              {(wiz) => (
              <form className="pord" onSubmit={wiz.onSubmit(submit)} noValidate>
                <div className="pord-main">
                  <WizStep wiz={wiz} index={0}>
                  <section className="portal-card pord-section">
                    <h2><span className="pord-step">1</span> What happened to each?</h2>
                    <div className="pchips con-quick">
                      <button type="button" className={`pchip${soldPairs && !returnedPairs && !stayingPairs ? ' is-on' : ''}`} onClick={() => all('sold')}>All sold</button>
                      <button type="button" className={`pchip${returnedPairs && !soldPairs && !stayingPairs ? ' is-on' : ''}`} onClick={() => all('returned')}>All came back</button>
                    </div>
                    <ul className="con-report">
                      {lines.map((line) => {
                        const e = entry(line.id);
                        const out = held(line);
                        return (
                          <li key={line.id} className="con-report-line">
                            <div className="con-report-head">
                              <ItemThumb src={imageOf(line)} name={line.variant.product.name} />
                              <div>
                                <strong>{line.variant.product.name}</strong>
                                <span className="pcust-sub">{sizeOf(line)} · {pairs(out)} with them at {formatMoney(line.unitPrice)}</span>
                                {out - e.sold - e.returned > 0 ? <span className="pcust-sub">{out - e.sold - e.returned} stays with them</span> : null}
                              </div>
                            </div>
                            <div className="con-report-controls">
                              <Stepper label="Sold" value={e.sold} max={out - e.returned} onChange={(sold) => patch(line.id, { sold })} />
                              <Stepper label="Came back" value={e.returned} max={out - e.sold} onChange={(returned) => patch(line.id, { returned })} />
                              {e.sold > 0 ? (
                                <label className="pline-price">
                                  <span>Price per pair</span>
                                  <input type="number" inputMode="decimal" min={0} step="50" value={e.price} onChange={(ev) => patch(line.id, { price: ev.target.value })} />
                                </label>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                  </WizStep>

                  <WizStep wiz={wiz} index={1}>
                  <section className="portal-card pord-section">
                    <h2><span className="pord-step">2</span> Payment</h2>
                    {soldPairs === 0 ? <p className="pcb-hint">Nothing sold, so there is nothing to pay.</p> : !canPay ? <p className="pcb-hint">The order is saved as unpaid; someone who records payments can take the money from the order.</p> : (
                      <>
                        <label className="portal-check pord-check"><input type="checkbox" checked={pay.on} onChange={(e) => setPay((p) => ({ ...p, on: e.target.checked }))} /> <span>They have paid (or are paying part) now</span></label>
                        {pay.on ? (
                          <div className="pform" style={{ marginTop: 12 }}>
                            <div className="pchips" role="radiogroup" aria-label="Payment method">
                              {METHODS.map(([value, label]) => <button key={value} type="button" role="radio" aria-checked={pay.method === value} className={`pchip${pay.method === value ? ' is-on' : ''}`} onClick={() => setPay((p) => ({ ...p, method: value }))}>{label}</button>)}
                            </div>
                            <div className="pform-row">
                              <label className="pform-field"><span>Amount received <i>(KES)</i></span><input type="number" inputMode="decimal" min={0} value={pay.amount} onChange={(e) => { setPayTouched(true); setPay((p) => ({ ...p, amount: e.target.value })); }} />
                                <small className="pcb-hint"><button type="button" className="portal-inline-btn" onClick={() => setPayTouched(false)}>Full amount</button></small>
                              </label>
                              <label className="pform-field"><span>{pay.method === 'MPESA' ? 'M-Pesa code' : 'Reference'} <i>(optional)</i></span><input value={pay.reference} autoCapitalize="characters" placeholder={pay.method === 'MPESA' ? 'e.g. SKH3A7B9XQ' : ''} onChange={(e) => setPay((p) => ({ ...p, reference: e.target.value.toUpperCase() }))} /></label>
                            </div>
                          </div>
                        ) : <p className="pcb-hint">The order is saved as unpaid; record the money later from the order.</p>}
                      </>
                    )}
                  </section>
                  </WizStep>
                </div>

                <WizStep wiz={wiz} index={2}>
                <aside className="pord-side">
                  <div className="portal-card pord-summary">
                    <h2>Summary</h2>
                    <dl>
                      <div><dt>Reseller</dt><dd>{pickup.customer.name}</dd></div>
                      <div><dt>Sold</dt><dd>{pairs(soldPairs)}</dd></div>
                      <div><dt>Back on the shelf</dt><dd>{pairs(returnedPairs)}</dd></div>
                      {stayingPairs > 0 ? <div><dt>Still with them</dt><dd>{pairs(stayingPairs)}</dd></div> : null}
                      <div className="pord-total"><dt>Order total</dt><dd>{formatMoney(total)}</dd></div>
                      {paying ? <div><dt>Paid now</dt><dd>{formatMoney(paid)}</dd></div> : null}
                      {soldPairs > 0 ? <div><dt>Owing</dt><dd>{formatMoney(Math.max(0, total - paid))}</dd></div> : null}
                    </dl>
                    {problems.length ? <ul className="pord-problems">{problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}
                    <button type="submit" className="portal-primary-btn pord-place" disabled={saving || problems.length > 0}>{saving ? 'Saving…' : soldPairs > 0 ? `Create order · ${formatMoney(total)}` : submitLabel}</button>
                    <Link href={`/portal/consignments/${pickup.id}`} className="portal-ghost-btn pord-cancel">Cancel</Link>
                  </div>
                </aside>
                </WizStep>
                {wiz.bar}
              </form>
              )}
              </Wizard>
            )}
          </PortalShell>
        </section>
      </main>
    </EliteLayout>
  );
}
