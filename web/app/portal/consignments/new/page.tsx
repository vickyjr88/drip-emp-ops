"use client";

/**
 * New pickup: a reseller or wholesaler is taking pairs to show a customer.
 *
 * Laid out like the new order screen, in the order things are asked: who, which pairs, when they are due back. On a phone each is a step.
 * No money changes hands and no order is made here: that happens when they report a sale.
 */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EliteLayout } from '../../../components/elite-layout';
import { PortalShell } from '../../components/portal-shell';
import { Wizard, WizStep } from '../../components/wizard';
import { Combobox } from '../../components/combobox';
import { ItemThumb } from '../../components/item-thumb';
import { CustomerPicker, PickedCustomer, Tier, TIER_LABEL } from '../../components/customer-picker';
import { useUnsavedGuard } from '../../components/use-unsaved-guard';
import { useErrorState } from '../../components/notifications';
import {
  AuthProfile, TOKEN_KEY, apiRequest, canReadRbacFor, formatMoney, hasPermission, loadProfile, roleLabelFor,
} from '../../accounting/lib';
import { Consignment, dayOf, pairs, shopDay } from '../lib';
import '../../components/items.css';
import '../consignments.css';

type Store = { id: string; code: string; name: string };
type Option = {
  variantId: string; sku: string; variantName: string; productName: string; brand: string | null;
  priceKes: number; resellerPriceKes: number | null; wholesalePriceKes: number | null;
  isDropShip: boolean; sellable: number; imageUrl: string | null; mustOrder: boolean;
};
type Line = { option: Option; quantity: number; unitPrice: number; priceEdited: boolean };

/** The same rule as the server's priceForTier: wholesale falls back to reseller, then retail. */
function tierPrice(o: Option, tier: Tier): number {
  if (tier === 'WHOLESALE') return o.wholesalePriceKes ?? o.resellerPriceKes ?? o.priceKes;
  if (tier === 'RESELLER') return o.resellerPriceKes ?? o.priceKes;
  return o.priceKes;
}

const num = (text: string) => { const n = Number(text); return Number.isFinite(n) ? n : 0; };
const sizeLabel = (o: Option) => o.variantName.replace(o.productName, '').replace(/^[\s—-]+/, '') || o.sku;
const DUE_CHOICES: Array<[number, string]> = [[0, 'Today'], [1, 'Tomorrow'], [3, '3 days'], [7, '1 week']];

export default function NewPickupPage() {
  const router = useRouter();
  const [initialized, setInitialized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<AuthProfile | null>(null);
  const [stores, setStores] = useState<Store[]>([]);
  const [errorMessage, setErrorMessage] = useErrorState();

  const [storeId, setStoreId] = useState('');
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [holding, setHolding] = useState<Consignment[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [itemQuery, setItemQuery] = useState('');
  const [due, setDue] = useState(() => shopDay(3));
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<Consignment | null>(null);
  const itemInput = useRef<HTMLInputElement | null>(null);

  useEffect(() => { setToken(window.localStorage.getItem(TOKEN_KEY)); setInitialized(true); }, []);

  const load = useCallback(async (authToken: string) => {
    setLoading(true);
    try {
      const [nextProfile, storeRows] = await Promise.all([loadProfile(authToken), apiRequest<Store[]>('/stores', { method: 'GET' }, authToken)]);
      setProfile(nextProfile);
      setStores(storeRows);
      setStoreId((current) => current || storeRows[0]?.id || '');
    } catch (error) {
      setErrorMessage(error);
    } finally {
      setLoading(false);
    }
  }, [setErrorMessage]);

  useEffect(() => {
    if (!initialized) return;
    if (!token) { setLoading(false); return; }
    void load(token);
  }, [initialized, token, load]);

  // A reseller chosen elsewhere ("New pickup" on their page).
  useEffect(() => {
    if (!token) return;
    const id = new URLSearchParams(window.location.search).get('customer');
    if (!id) return;
    apiRequest<PickedCustomer>(`/customers/${encodeURIComponent(id)}`, { method: 'GET' }, token)
      .then((found) => { if (found?.id) setCustomer(found); })
      // An old link to someone who is gone: leave the search box to be used.
      .catch(() => undefined);
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  // What they already have, so it is seen before more goes out.
  const customerId = customer?.id;
  useEffect(() => {
    setHolding([]);
    if (!token || !customerId) return;
    let stale = false;
    apiRequest<{ items: Consignment[] }>(`/consignments?customerId=${customerId}&status=OPEN&take=50`, { method: 'GET' }, token)
      .then((page) => { if (!stale) setHolding(page.items); })
      .catch(() => undefined);
    return () => { stale = true; };
  }, [token, customerId]);

  const tier: Tier = customer?.priceTier ?? 'RESELLER';
  const trade = Boolean(customer && customer.priceTier !== 'RETAIL');

  // Re-price every line that was not typed by hand when the price list changes.
  useEffect(() => {
    setLines((current) => current.map((line) => (line.priceEdited ? line : { ...line, unitPrice: tierPrice(line.option, tier) })));
  }, [tier]);

  function addOption(option: Option) {
    setLines((current) => {
      const at = current.findIndex((line) => line.option.variantId === option.variantId);
      if (at >= 0) return current.map((line, i) => (i === at ? { ...line, quantity: Math.min(option.sellable, line.quantity + 1) } : line));
      return [...current, { option, quantity: 1, unitPrice: tierPrice(option, tier), priceEdited: false }];
    });
    setTimeout(() => itemInput.current?.focus(), 0);
  }
  const patchLine = (variantId: string, patch: Partial<Line>) => setLines((current) => current.map((line) => (line.option.variantId === variantId ? { ...line, ...patch } : line)));
  const removeLine = (variantId: string) => setLines((current) => current.filter((line) => line.option.variantId !== variantId));

  // A different shop has a different shelf, so the pairs picked from the last one are cleared.
  function chooseStore(id: string) { setStoreId(id); setLines([]); setItemQuery(''); }

  const count = lines.reduce((n, l) => n + l.quantity, 0);
  const total = lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
  const heldPairs = holding.reduce((n, c) => n + c.unitsStillOut, 0);
  const heldValue = holding.reduce((n, c) => n + c.valueOut, 0);
  const late = holding.filter((c) => c.isOverdue).length;

  const whoProblem = !customer ? 'Choose who is taking the pairs.' : !trade ? 'Tag them as Reseller or Wholesale first: only trade customers can take pairs away unpaid.' : null;
  const problems = useMemo(() => {
    const out: string[] = [];
    if (whoProblem) out.push(whoProblem);
    if (!lines.length) out.push('Add at least one item.');
    if (due && due < shopDay()) out.push('The due date is in the past.');
    return out;
  }, [whoProblem, lines.length, due]);

  useUnsavedGuard(lines.length > 0 && !done);

  async function record(event: FormEvent) {
    event.preventDefault();
    if (!token || problems.length || saving || !customer) return;
    setSaving(true);
    try {
      const made = await apiRequest<Consignment>('/consignments', {
        method: 'POST',
        body: JSON.stringify({
          customerId: customer.id, storeId, dueDate: due || undefined, notes: notes.trim() || undefined,
          // Only a price changed by hand is sent; otherwise the server prices it from the list.
          lines: lines.map((l) => ({ variantId: l.option.variantId, quantity: l.quantity, ...(l.priceEdited ? { unitPrice: l.unitPrice } : {}) })),
        }),
      }, token);
      setDone(made);
      window.scrollTo({ top: 0 });
    } catch (error) {
      setErrorMessage(error);
    } finally {
      setSaving(false);
    }
  }

  function startAgain() {
    setDone(null); setLines([]); setCustomer(null); setNotes(''); setDue(shopDay(3)); setItemQuery('');
    window.history.replaceState(null, '', '/portal/consignments/new');
    window.scrollTo({ top: 0 });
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

  return (
    <EliteLayout active="portal">
      <main className="lp-main-content portal-main is-authenticated">
        <section className="lp-container portal-auth-section">
          <PortalShell
            active="consignments"
            pageTitle="New pickup"
            pageSubtitle="Pairs going out to be shown. No order until they sell."
            email={profile.email}
            roleLabel={roleLabelFor(profile)}
            permissionCount={profile.permissions?.length || 0}
            canReadRbac={canReadRbacFor(profile)}
            canReadUsers={hasPermission(profile, 'user.read')}
            onLogout={() => { window.localStorage.removeItem(TOKEN_KEY); window.location.href = '/portal'; }}
          >
            {errorMessage ? <article className="portal-card portal-error">{errorMessage}</article> : null}

            {!hasPermission(profile, 'consignment.create') ? (
              <article className="portal-card"><h2>You cannot record pickups</h2><p className="portal-muted">Ask an admin for the consignment.create permission.</p></article>
            ) : done ? (
              <article className="portal-card pord-done">
                <h2>{done.reference} recorded</h2>
                <p>{pairs(done.unitsOut)} with {done.customer.name} · {formatMoney(done.totalValue)} · due back {dayOf(done.dueDate)}</p>
                <div className="portal-inline-actions">
                  {done.slip ? <a href={done.slip.url} target="_blank" rel="noopener noreferrer" className="portal-primary-btn" title="Opens WhatsApp with the slip written. You press send.">Send slip on WhatsApp</a> : null}
                  <Link href={`/portal/consignments/${done.id}/slip`} target="_blank" className="portal-ghost-btn">Print slip</Link>
                  <Link href={`/portal/consignments/${done.id}`} className="portal-ghost-btn">View the pickup</Link>
                  <button type="button" className="portal-ghost-btn" onClick={startAgain}>Record another</button>
                  <Link href="/portal/consignments" className="portal-ghost-btn">All pickups</Link>
                </div>
              </article>
            ) : (
              <Wizard
                titles={['Reseller', 'Items', 'Due back', 'Review']}
                submitLabel="Record pickup"
                saving={saving}
                submitDisabled={problems.length > 0}
                desktopBar={false}
                onCancel={() => router.push('/portal/consignments')}
                check={(step) => {
                  if (step === 0) return whoProblem;
                  if (step === 1 && !lines.length) return 'Add at least one item.';
                  if (step === 2 && due && due < shopDay()) return 'The due date is in the past.';
                  return null;
                }}
              >
              {(wiz) => (
              <form className="pord" onSubmit={wiz.onSubmit(record)} noValidate>
                <div className="pord-main">
                  <WizStep wiz={wiz} index={0}>
                  <section className="portal-card pord-section">
                    <h2><span className="pord-step">1</span> Who is taking them?</h2>
                    {hasPermission(profile, 'customer.read') ? (
                      <CustomerPicker
                        token={token}
                        value={customer}
                        onChange={setCustomer}
                        // A new one has to be tagged trade to take anything, so adding needs the right to tag too.
                        canCreate={hasPermission(profile, 'customer.create') && hasPermission(profile, 'customer.update')}
                        canTag={hasPermission(profile, 'customer.update')}
                        noun="pickup"
                        tradeOnly
                        autoFocus
                      />
                    ) : <p className="portal-muted">You cannot search customers. Ask an admin for the customer.read permission.</p>}
                    {customer && !trade ? <p className="con-holding is-late">{whoProblem}</p> : null}
                    {holding.length ? (
                      <p className={`con-holding${late ? ' is-late' : ''}`}>
                        Already holding {pairs(heldPairs)} worth {formatMoney(heldValue)}{late ? `, with ${late} pickup${late === 1 ? '' : 's'} overdue` : ''}.{' '}
                        <Link href={`/portal/consignments?customer=${customerId}&status=OPEN`} target="_blank">See what</Link>
                      </p>
                    ) : null}
                    {stores.length > 1 ? (
                      <label className="pform-field" style={{ marginTop: 12, maxWidth: 320 }}>
                        <span>Taken from</span>
                        <select value={storeId} onChange={(e) => chooseStore(e.target.value)}>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                      </label>
                    ) : null}
                  </section>
                  </WizStep>

                  <WizStep wiz={wiz} index={1}>
                  <section className="portal-card pord-section">
                    <h2><span className="pord-step">2</span> What are they taking?</h2>
                    <Combobox<Option>
                      label="Add an item"
                      hint="Type any of: the name, brand, size or SKU, e.g. “air max 42”. Only pairs on the shelf are listed."
                      placeholder="Search products…"
                      value={itemQuery}
                      onValueChange={setItemQuery}
                      inputRef={itemInput}
                      clearOnSelect
                      minChars={2}
                      fetchOptions={(q, signal) => apiRequest<Option[]>(`/products/variants/lookup?q=${encodeURIComponent(q)}&storeId=${storeId}&limit=30`, { method: 'GET', signal }, token)
                        .then((found) => found.filter((o) => !o.mustOrder).slice(0, 12))}
                      optionKey={(o) => o.variantId}
                      onSelect={addOption}
                      emptyText={(q) => `Nothing on the shelf matches “${q}”.`}
                      renderOption={(o) => (
                        <span className="pitem-row">
                          {o.imageUrl ? <img src={o.imageUrl} alt="" loading="lazy" /> : <span className="pitem-noimg" aria-hidden="true" />}
                          <span className="pitem-main">
                            <strong>{o.productName}</strong>
                            <span className="pcust-sub">{sizeLabel(o)} · {o.sku}</span>
                          </span>
                          <span className="pitem-side">
                            <strong>{formatMoney(tierPrice(o, tier))}</strong>
                            <span className={`pstock${o.sellable <= 3 ? ' is-low' : ''}`}>{o.sellable} on shelf</span>
                          </span>
                        </span>
                      )}
                    />

                    {lines.length === 0 ? <p className="pord-empty">Nothing added yet.</p> : (
                      <ul className="con-report" style={{ marginTop: 16 }}>
                        {lines.map((line) => {
                          const list = tierPrice(line.option, tier);
                          return (
                            <li key={line.option.variantId} className="con-report-line">
                              <div className="con-report-head">
                                <ItemThumb src={line.option.imageUrl} name={line.option.productName} />
                                <div>
                                  <strong>{line.option.productName}</strong>
                                  <span className="pcust-sub">{sizeLabel(line.option)}</span>
                                  <span className="pcust-sub">{line.option.sellable} on shelf</span>
                                </div>
                              </div>
                              <div className="con-report-controls">
                                <div>
                                  <span>Pairs</span>
                                  <div className="pline-qty" aria-label="Pairs">
                                    <button type="button" aria-label="One fewer" onClick={() => (line.quantity > 1 ? patchLine(line.option.variantId, { quantity: line.quantity - 1 }) : removeLine(line.option.variantId))}>−</button>
                                    <input type="number" inputMode="numeric" min={1} max={line.option.sellable} value={line.quantity}
                                      onChange={(e) => patchLine(line.option.variantId, { quantity: Math.max(1, Math.min(line.option.sellable, Math.floor(num(e.target.value)) || 1)) })} />
                                    <button type="button" aria-label="One more" disabled={line.quantity >= line.option.sellable} onClick={() => patchLine(line.option.variantId, { quantity: line.quantity + 1 })}>+</button>
                                  </div>
                                </div>
                                <label className="pline-price">
                                  <span>Their price per pair</span>
                                  <input type="number" inputMode="decimal" min={0} step="50" value={line.unitPrice}
                                    onChange={(e) => patchLine(line.option.variantId, { unitPrice: Math.max(0, num(e.target.value)), priceEdited: true })} />
                                  {line.priceEdited && line.unitPrice !== list ? (
                                    <small>List {formatMoney(list)} · <button type="button" className="portal-inline-btn" onClick={() => patchLine(line.option.variantId, { unitPrice: list, priceEdited: false })}>reset</button></small>
                                  ) : <small>{TIER_LABEL[tier]} price</small>}
                                </label>
                                <button type="button" className="portal-inline-btn is-danger" onClick={() => removeLine(line.option.variantId)}>Remove</button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                  </WizStep>

                  <WizStep wiz={wiz} index={2}>
                  <section className="portal-card pord-section">
                    <h2><span className="pord-step">3</span> When is it due back?</h2>
                    <div className="pchips" role="radiogroup" aria-label="Due back">
                      {DUE_CHOICES.map(([days, label]) => (
                        <button key={days} type="button" role="radio" aria-checked={due === shopDay(days)} className={`pchip${due === shopDay(days) ? ' is-on' : ''}`} onClick={() => setDue(shopDay(days))}>{label}</button>
                      ))}
                    </div>
                    <label className="pform-field" style={{ marginTop: 12, maxWidth: 240 }}><span>Sell or return by</span><input type="date" min={shopDay()} value={due} onChange={(e) => setDue(e.target.value)} /></label>
                    <label className="pform-field" style={{ marginTop: 12 }}><span>Notes <i>(optional)</i></span><input value={notes} maxLength={500} placeholder="e.g. showing a customer in town, collecting tomorrow" onChange={(e) => setNotes(e.target.value)} /></label>
                  </section>
                  </WizStep>
                </div>

                <WizStep wiz={wiz} index={3}>
                <aside className="pord-side">
                  <div className="portal-card pord-summary">
                    <h2>Summary</h2>
                    <dl>
                      <div><dt>Taken by</dt><dd>{customer ? customer.businessName || `${customer.firstName} ${customer.lastName}` : '—'}</dd></div>
                      <div><dt>Price list</dt><dd>{customer ? TIER_LABEL[tier] : '—'}</dd></div>
                      <div><dt>From</dt><dd>{stores.find((s) => s.id === storeId)?.name ?? '—'}</dd></div>
                      <div><dt>Pairs</dt><dd>{count}</dd></div>
                      <div><dt>Due back</dt><dd>{due ? dayOf(`${due}T12:00:00+03:00`) : 'In 3 days'}</dd></div>
                      <div className="pord-total"><dt>Value</dt><dd>{formatMoney(total)}</dd></div>
                    </dl>
                    {lines.length ? (
                      <ul className="items">
                        {lines.map((line) => (
                          <li key={line.option.variantId} className="item">
                            <ItemThumb src={line.option.imageUrl} name={line.option.productName} small />
                            <div className="item-main"><span className="item-name">{line.option.productName}</span><span className="item-sub">{sizeLabel(line.option)} · {line.quantity} × {formatMoney(line.unitPrice)}</span></div>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {problems.length ? <ul className="pord-problems">{problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}
                    <button type="submit" className="portal-primary-btn pord-place" disabled={saving || problems.length > 0}>{saving ? 'Recording…' : `Record pickup · ${formatMoney(total)}`}</button>
                    <Link href="/portal/consignments" className="portal-ghost-btn pord-cancel">Cancel</Link>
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
