"use client";

/**
 * Stock adjustment, made for a phone at the shelf: find the item, tap a reason, set the number, save.
 *
 * An adjustment is never a sale. Something sold but never keyed in comes off the count here with that reason, and no
 * order, revenue or journal entry is made. Every adjustment lands in the movement log with who, when, why and the
 * count before and after.
 */

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest, formatDate, hasPermission } from '../../accounting/lib';
import { useErrorState, useFeedbackState } from '../../components/notifications';
import { StockShell, StockStore, useStockAuth } from '../stock-shell';

type Reason = 'SOLD_UNRECORDED' | 'NEW_ARRIVAL' | 'RESTOCK' | 'COUNT_CORRECTION' | 'FOUND' | 'LOST' | 'OTHER';

const REASONS: { value: Reason; label: string; hint: string; rule: 'in' | 'out' | 'set' | 'either' }[] = [
  { value: 'SOLD_UNRECORDED', label: 'Sold, not recorded', hint: 'Takes it off the count. Not a sale.', rule: 'out' },
  { value: 'NEW_ARRIVAL', label: 'New arrival', hint: 'A product the shop has not held before.', rule: 'in' },
  { value: 'RESTOCK', label: 'Restock', hint: 'More of something already stocked.', rule: 'in' },
  { value: 'COUNT_CORRECTION', label: 'Count correction', hint: 'Enter what you counted.', rule: 'set' },
  { value: 'FOUND', label: 'Found', hint: 'Turned up in a count or the back.', rule: 'in' },
  { value: 'LOST', label: 'Lost or missing', hint: 'Missing or stolen.', rule: 'out' },
  { value: 'OTHER', label: 'Other', hint: 'Say what happened.', rule: 'either' },
];
const LABEL = new Map(REASONS.map((r) => [r.value, r.label]));

type Hit = { variantId: string; sku: string; variantName: string; productName: string; brand: string | null; imageUrl: string | null };
type Movement = {
  id: string; quantity: number; quantityBefore: number | null; quantityAfter: number | null; reason: Reason | null;
  notes: string | null; createdBy: string; createdAt: string;
  store: StockStore; variant: { sku: string; name: string; product?: { name: string } };
};

export default function StockAdjustPage() {
  const auth = useStockAuth();
  const { token, profile } = auth;
  const [stores, setStores] = useState<StockStore[]>([]);
  const [storeId, setStoreId] = useState('');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [picked, setPicked] = useState<Hit | null>(null);
  const [onHand, setOnHand] = useState<number | null>(null);
  const [reason, setReason] = useState<Reason>('SOLD_UNRECORDED');
  const [quantity, setQuantity] = useState(1);
  const [counted, setCounted] = useState('');
  const [direction, setDirection] = useState<'in' | 'out' | ''>('');
  const [notes, setNotes] = useState('');
  const [unitCost, setUnitCost] = useState('');
  const [saving, setSaving] = useState(false);
  const [recent, setRecent] = useState<Movement[]>([]);
  const [errorMessage, setErrorMessage] = useErrorState();
  const [, setFeedback] = useFeedbackState();
  const searchRef = useRef<HTMLInputElement>(null);

  const rule = REASONS.find((r) => r.value === reason)!.rule;
  const canAdjust = hasPermission(profile, 'stock-movement.create');

  const loadRecent = useCallback(async () => {
    if (!token) return;
    const page = await apiRequest<{ items: Movement[] }>('/inventory/movements?type=ADJUSTMENT&take=10', { method: 'GET' }, token);
    setRecent(page.items ?? []);
  }, [token]);

  useEffect(() => {
    if (!token || auth.state !== 'ready') return;
    apiRequest<StockStore[] | { items: StockStore[] }>('/stores', { method: 'GET' }, token)
      .then((rows) => {
        const list = Array.isArray(rows) ? rows : rows.items ?? [];
        setStores(list);
        const remembered = window.localStorage.getItem('stock.storeId');
        setStoreId((prev) => prev || (list.some((s) => s.id === remembered) ? remembered! : list[0]?.id ?? ''));
      })
      .catch(setErrorMessage);
    void loadRecent().catch(setErrorMessage);
  }, [token, auth.state, auth.refreshKey, loadRecent, setErrorMessage]);

  // Search as you type, a beat after the last key, so a phone keyboard does not fire a request per letter.
  useEffect(() => {
    if (!token || picked) return;
    const q = query.trim();
    if (q.length < 2) { setHits([]); return; }
    const timer = window.setTimeout(() => {
      apiRequest<Hit[]>(`/products/variants/lookup?q=${encodeURIComponent(q)}&storeId=${storeId}&limit=15`, { method: 'GET' }, token)
        .then(setHits)
        .catch(setErrorMessage);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [query, token, storeId, picked, setErrorMessage]);

  // The exact count on the shelf for what was picked, at the chosen shop.
  useEffect(() => {
    if (!token || !picked || !storeId) { setOnHand(null); return; }
    apiRequest<{ quantity: number }[]>(`/inventory/levels?variantId=${picked.variantId}&storeId=${storeId}`, { method: 'GET' }, token)
      .then((rows) => setOnHand(rows[0]?.quantity ?? 0))
      .catch(setErrorMessage);
  }, [token, picked, storeId, setErrorMessage]);

  const after = useMemo(() => {
    if (onHand === null) return null;
    if (rule === 'set') return counted === '' ? null : Number(counted);
    const sign = rule === 'in' ? 1 : rule === 'out' ? -1 : direction === 'in' ? 1 : direction === 'out' ? -1 : 0;
    return sign === 0 ? null : onHand + sign * quantity;
  }, [onHand, rule, counted, quantity, direction]);

  function reset() {
    setPicked(null); setQuery(''); setHits([]); setQuantity(1); setCounted(''); setNotes(''); setUnitCost(''); setDirection('');
    window.setTimeout(() => searchRef.current?.focus(), 0);
  }

  async function onSave(event: FormEvent) {
    event.preventDefault();
    if (!token || !picked) return;
    setSaving(true);
    try {
      const body: Record<string, unknown> = { variantId: picked.variantId, storeId, reason, notes: notes.trim() || undefined };
      if (rule === 'set') body.countedQuantity = Number(counted);
      else body.quantity = quantity;
      if (rule === 'either') body.direction = direction || undefined;
      if (unitCost && (rule === 'in' || direction === 'in')) body.unitCostKes = Number(unitCost);
      const saved = await apiRequest<{ movement: Movement }>('/inventory/adjustments', { method: 'POST', body: JSON.stringify(body) }, token);
      setFeedback(`${picked.productName} ${picked.variantName}: ${saved.movement.quantityBefore} → ${saved.movement.quantityAfter} (${LABEL.get(reason)}).`);
      reset();
      void loadRecent();
    } catch (error) {
      setErrorMessage(error);
    } finally {
      setSaving(false);
    }
  }

  const blocked = !picked || !storeId || after === null || after < 0 || (rule === 'either' && !notes.trim());

  return (
    <StockShell auth={auth} title="Adjust stock" subtitle="Unrecorded sales, arrivals, restocks and counts. Never a sale.">
      {errorMessage ? <article className="portal-card portal-error">{errorMessage}</article> : null}
      {!canAdjust ? (
        <article className="portal-card">You can see stock but not adjust it. Ask an admin for stock movement access.</article>
      ) : (
        <form className="portal-card stk-form" onSubmit={onSave}>
          <label className="stk-field">
            <span>Shop</span>
            <select value={storeId} onChange={(e) => { setStoreId(e.target.value); window.localStorage.setItem('stock.storeId', e.target.value); }}>
              {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>

          {picked ? (
            <div className="stk-picked">
              {picked.imageUrl ? <img src={picked.imageUrl} alt="" width={56} height={56} loading="lazy" /> : null}
              <div>
                <strong>{picked.productName}</strong>
                <span>{picked.variantName} · {picked.sku}</span>
                <span className="stk-onhand">{onHand === null ? 'Checking count…' : `${onHand} on the shelf`}</span>
              </div>
              <button type="button" className="portal-inline-btn" onClick={reset}>Change</button>
            </div>
          ) : (
            <label className="stk-field">
              <span>Item</span>
              <input ref={searchRef} value={query} autoFocus inputMode="search" placeholder="Name, size or SKU, e.g. AF1 42"
                onChange={(e) => setQuery(e.target.value)} />
              {hits.length ? (
                <div className="stk-hits">
                  {hits.map((h) => (
                    <button key={h.variantId} type="button" onClick={() => { setPicked(h); setHits([]); }}>
                      <strong>{h.productName}</strong>
                      <span>{h.variantName} · {h.sku}</span>
                    </button>
                  ))}
                </div>
              ) : query.trim().length >= 2 ? <small className="portal-muted">No match yet…</small> : null}
            </label>
          )}

          <fieldset className="stk-reasons">
            <legend>Reason</legend>
            {REASONS.map((r) => (
              <button key={r.value} type="button" aria-pressed={reason === r.value}
                className={reason === r.value ? 'is-on' : ''} onClick={() => setReason(r.value)}>
                <strong>{r.label}</strong>
                <small>{r.hint}</small>
              </button>
            ))}
          </fieldset>

          {rule === 'either' ? (
            <div className="stk-seg" role="group" aria-label="Direction">
              <button type="button" className={direction === 'in' ? 'is-on' : ''} onClick={() => setDirection('in')}>Stock in</button>
              <button type="button" className={direction === 'out' ? 'is-on' : ''} onClick={() => setDirection('out')}>Stock out</button>
            </div>
          ) : null}

          {rule === 'set' ? (
            <label className="stk-field">
              <span>Counted on the shelf</span>
              <input type="number" inputMode="numeric" min={0} value={counted} onChange={(e) => setCounted(e.target.value)} placeholder="0" />
            </label>
          ) : (
            <div className="stk-field">
              <span>Quantity</span>
              <div className="stk-stepper">
                <button type="button" aria-label="One fewer" onClick={() => setQuantity((q) => Math.max(1, q - 1))}>−</button>
                <input type="number" inputMode="numeric" min={1} value={quantity}
                  onChange={(e) => setQuantity(Math.max(1, Math.floor(Number(e.target.value) || 1)))} />
                <button type="button" aria-label="One more" onClick={() => setQuantity((q) => q + 1)}>+</button>
              </div>
            </div>
          )}

          {rule === 'in' || direction === 'in' ? (
            <label className="stk-field">
              <span>Cost per pair (optional)</span>
              <input type="number" inputMode="decimal" min={0} value={unitCost} onChange={(e) => setUnitCost(e.target.value)} placeholder="Defaults to the item's cost" />
            </label>
          ) : null}

          <label className="stk-field">
            <span>Note{rule === 'either' ? '' : ' (optional)'}</span>
            <input value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} placeholder="Why, in a few words" />
          </label>

          <div className="stk-submit">
            <span className={after !== null && after < 0 ? 'is-bad' : ''}>
              {onHand !== null && after !== null ? `${onHand} → ${after}` : ' '}
            </span>
            <button type="submit" className="portal-primary-btn" disabled={blocked || saving}>
              {saving ? 'Saving…' : 'Save adjustment'}
            </button>
          </div>
        </form>
      )}

      <article className="portal-card">
        <h3 style={{ marginTop: 0 }}>Latest adjustments</h3>
        {recent.length === 0 ? <p className="portal-muted">None yet.</p> : (
          <ul className="stk-log">
            {recent.map((m) => (
              <li key={m.id}>
                <div>
                  <strong>{m.variant.product?.name ?? m.variant.sku} · {m.variant.name}</strong>
                  <span>{m.reason ? LABEL.get(m.reason) : 'Adjustment'}{m.notes ? ` · ${m.notes}` : ''}</span>
                  <small>{formatDate(m.createdAt)} · {m.createdBy.split('@')[0]} · {m.store.name}</small>
                </div>
                <span className={m.quantity < 0 ? 'stk-out' : 'stk-in'}>
                  {m.quantity > 0 ? `+${m.quantity}` : m.quantity}
                  {m.quantityBefore !== null ? <small>{m.quantityBefore} → {m.quantityAfter}</small> : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </article>
    </StockShell>
  );
}
