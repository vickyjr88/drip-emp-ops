"use client";

/**
 * Sourcing, on a phone: for each item sold but not on the shelf, which shop or supplier it came from, what it cost,
 * whether it has arrived, whether they were paid, and whether the customer has it. Tap one to fill it in, or tick
 * several and set them all at once (the backlog tool).
 */

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest, formatMoney, hasPermission } from '../accounting/lib';
import { useErrorState, useFeedbackState } from '../components/notifications';
import { StockShell, useStockAuth } from '../inventory/stock-shell';

type Kind = 'SHOP' | 'SUPPLIER';
type Source = { id: string; name: string; kind: Kind; phone?: string | null };
type Line = {
  lineId: string;
  order: { id: string; orderNumber: string; status: string; placedAt: string; channel: string; store: string; customer: string | null; customerPaidInFull: boolean };
  item: { product: string; size: string; sku: string; quantity: number; imageUrl: string | null; soldForKes: number; catalogueCostKes: number | null };
  fulfillmentStatus: string;
  source: Source | null;
  costKes: number | null; paidKes: number; owedKes: number; paid: 'UNPAID' | 'PART' | 'PAID' | 'NO_COST';
  delivered: boolean; handedOver: boolean; notes: string | null;
  todo: ('SOURCE' | 'COST' | 'DELIVERY' | 'PAYMENT' | 'HANDOVER')[];
};
type Summary = {
  open: number; openSalesKes: number; needsSource: number; notDelivered: number; unpaid: number; owedKes: number;
  suppliers: { id: string; name: string; kind: Kind; lines: number; owed: number; noCost: number }[];
};

const FILTERS = [
  { value: 'needs-source', label: 'No shop yet' },
  { value: 'not-delivered', label: 'Not delivered' },
  { value: 'unpaid', label: 'Unpaid' },
  { value: 'open', label: 'All open' },
  { value: 'with-customer', label: 'With customer' },
];
const TODO: Record<string, string> = { SOURCE: 'No shop', COST: 'No cost', DELIVERY: 'Not here', PAYMENT: 'Unpaid', HANDOVER: 'Not collected' };
const kes = (n: number) => formatMoney(Math.round(n)).replace(/\.00$/, '');
const days = (iso: string) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));

type Draft = {
  sourceId: string; newName: string; newKind: Kind; unitCost: string;
  delivered: boolean | null; paid: 'keep' | 'none' | 'part' | 'full'; paidAmount: string; handedOver: boolean | null; notes: string;
};
const emptyDraft = (): Draft => ({ sourceId: '', newName: '', newKind: 'SHOP', unitCost: '', delivered: null, paid: 'keep', paidAmount: '', handedOver: null, notes: '' });

export default function SourcingPage() {
  const auth = useStockAuth();
  const { token, profile } = auth;
  const [filter, setFilter] = useState('needs-source');
  const [search, setSearch] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [sources, setSources] = useState<Source[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Line | 'bulk' | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useErrorState();
  const [, setFeedback] = useFeedbackState();
  const canEdit = hasPermission(profile, 'line-sourcing.update');

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const q = new URLSearchParams({ status: filter, take: '50' });
      if (search.trim()) q.set('search', search.trim());
      const [page, sum, src] = await Promise.all([
        apiRequest<{ items: Line[]; total: number }>(`/sourcing?${q}`, { method: 'GET' }, token),
        apiRequest<Summary>('/sourcing/summary', { method: 'GET' }, token),
        apiRequest<Source[]>('/sourcing/suppliers', { method: 'GET' }, token),
      ]);
      setLines(page.items); setTotal(page.total); setSummary(sum); setSources(src);
    } catch (error) {
      setErrorMessage(error);
    } finally {
      setLoading(false);
    }
  }, [token, filter, search, setErrorMessage]);

  useEffect(() => {
    if (auth.state !== 'ready') return;
    const timer = window.setTimeout(() => void load(), search ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [auth.state, auth.refreshKey, load, search]);

  function open(target: Line | 'bulk') {
    const d = emptyDraft();
    if (target !== 'bulk') {
      d.sourceId = target.source?.id ?? '';
      d.unitCost = target.costKes !== null ? String(target.costKes / target.item.quantity) : '';
      d.notes = target.notes ?? '';
    }
    setDraft(d);
    setEditing(target);
  }

  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  async function onSave(event: FormEvent) {
    event.preventDefault();
    if (!token || !editing) return;
    const body: Record<string, unknown> = {};
    if (draft.sourceId === 'new') body.newSupplier = { name: draft.newName.trim(), kind: draft.newKind };
    else if (draft.sourceId) body.supplierId = draft.sourceId;
    if (draft.unitCost !== '') body.unitCostKes = Number(draft.unitCost);
    if (draft.delivered !== null) body.delivered = draft.delivered;
    if (draft.handedOver !== null) body.handedOver = draft.handedOver;
    if (draft.paid === 'full' || draft.paid === 'none') body.paid = draft.paid;
    if (draft.paid === 'part') body.paid = Number(draft.paidAmount || 0);
    if (editing !== 'bulk' && draft.notes !== (editing.notes ?? '')) body.notes = draft.notes;
    setSaving(true);
    try {
      if (editing === 'bulk') {
        const done = await apiRequest<{ updated: number }>('/sourcing/bulk', { method: 'POST', body: JSON.stringify({ ...body, lineIds: Array.from(selected) }) }, token);
        setFeedback(`${done.updated} items updated.`);
        setSelected(new Set());
      } else {
        await apiRequest(`/sourcing/lines/${editing.lineId}`, { method: 'PUT', body: JSON.stringify(body) }, token);
        setFeedback(`${editing.order.orderNumber} updated.`);
      }
      setEditing(null);
      await load();
    } catch (error) {
      setErrorMessage(error);
    } finally {
      setSaving(false);
    }
  }

  const single = editing && editing !== 'bulk' ? editing : null;
  const needsSourceToSave = !draft.sourceId && (!single || !single.source);
  const blocked = (draft.sourceId === 'new' && !draft.newName.trim()) || (needsSourceToSave && (draft.unitCost !== '' || draft.delivered !== null || draft.paid !== 'keep' || draft.handedOver !== null));

  const tiles = useMemo(() => summary ? [
    { key: 'open', label: 'Open', value: String(summary.open), sub: `${kes(summary.openSalesKes)} sold` },
    { key: 'needs-source', label: 'No shop yet', value: String(summary.needsSource), sub: 'say where from' },
    { key: 'not-delivered', label: 'Not delivered', value: String(summary.notDelivered), sub: 'still to arrive' },
    { key: 'unpaid', label: 'Owed to shops', value: kes(summary.owedKes), sub: `${summary.unpaid} not paid in full` },
  ] : [], [summary]);

  return (
    <StockShell auth={auth} active="sourcing" title="Sourcing" subtitle="Items sold from other shops: where from, delivered, paid.">
      {errorMessage ? <article className="portal-card portal-error">{errorMessage}</article> : null}

      <div className="stk-kpis src-tiles">
        {tiles.map((t) => (
          <button key={t.key} type="button" className={filter === t.key ? 'is-on' : ''} onClick={() => setFilter(t.key)}>
            <small>{t.label}</small><strong>{t.value}</strong><span>{t.sub}</span>
          </button>
        ))}
      </div>

      <article className="portal-card stk-form">
        <div className="src-filters">
          {FILTERS.map((f) => (
            <button key={f.value} type="button" className={filter === f.value ? 'is-on' : ''} onClick={() => setFilter(f.value)}>{f.label}</button>
          ))}
        </div>
        <label className="stk-field">
          <input value={search} inputMode="search" placeholder="Order, customer, item or shop" onChange={(e) => setSearch(e.target.value)} />
        </label>
        <p className="portal-muted" style={{ margin: 0 }}>{loading ? 'Loading…' : `${total} item${total === 1 ? '' : 's'}${total > lines.length ? `, first ${lines.length} shown` : ''}`}</p>

        <ul className="src-list">
          {lines.map((l) => (
            <li key={l.lineId} className={selected.has(l.lineId) ? 'is-picked' : ''}>
              {canEdit ? (
                <input type="checkbox" aria-label={`Select ${l.order.orderNumber}`} checked={selected.has(l.lineId)} onChange={() => toggle(l.lineId)} />
              ) : null}
              <button type="button" className="src-row" onClick={() => canEdit && open(l)} disabled={!canEdit}>
                <strong>{l.item.product} · {l.item.size}{l.item.quantity > 1 ? ` ×${l.item.quantity}` : ''}</strong>
                <span>{l.order.orderNumber} · {l.order.customer ?? 'walk-in'} · {days(l.order.placedAt)}d ago</span>
                <span className="src-chips">
                  {l.source ? <em className="is-ok">{l.source.name}</em> : null}
                  {l.costKes !== null ? <em>{kes(l.costKes)}{l.owedKes > 0 ? `, owe ${kes(l.owedKes)}` : ' paid'}</em> : null}
                  {l.todo.map((t) => <em key={t} className="is-todo">{TODO[t]}</em>)}
                </span>
              </button>
            </li>
          ))}
          {!loading && lines.length === 0 ? <li className="portal-muted">Nothing here.</li> : null}
        </ul>
      </article>

      {summary?.suppliers.length ? (
        <article className="portal-card">
          <h3 style={{ marginTop: 0 }}>Owed by shop</h3>
          <ul className="stk-log">
            {summary.suppliers.map((s) => (
              <li key={s.id}>
                <div><strong>{s.name}</strong><small>{s.kind === 'SHOP' ? 'Shop' : 'Supplier'} · {s.lines} items{s.noCost ? ` · ${s.noCost} with no cost` : ''}</small></div>
                <span>{kes(s.owed)}<small>owed</small></span>
              </li>
            ))}
          </ul>
        </article>
      ) : null}

      {selected.size ? (
        <div className="src-bulkbar">
          <span>{selected.size} selected</span>
          <button type="button" className="portal-inline-btn" onClick={() => setSelected(new Set())}>Clear</button>
          <button type="button" className="portal-primary-btn" onClick={() => open('bulk')}>Update {selected.size}</button>
        </div>
      ) : null}

      {editing ? (
        <div className="src-sheet" role="dialog" aria-modal="true" aria-label="Sourcing details">
          <form className="src-sheet-body stk-form" onSubmit={onSave}>
            <header>
              <strong>{single ? `${single.item.product} · ${single.item.size}` : `${selected.size} items`}</strong>
              <span className="portal-muted">
                {single ? `${single.order.orderNumber} · sold for ${kes(single.item.soldForKes)}${single.item.catalogueCostKes !== null ? ` · usual cost ${kes(single.item.catalogueCostKes)}` : ''}` : 'Only what you fill in is changed.'}
              </span>
              <button type="button" className="portal-inline-btn" onClick={() => setEditing(null)}>Close</button>
            </header>

            <div className="stk-field">
              <span>From which shop or supplier</span>
              <div className="src-sources">
                {sources.slice(0, 8).map((s) => (
                  <button key={s.id} type="button" className={draft.sourceId === s.id ? 'is-on' : ''} onClick={() => setDraft({ ...draft, sourceId: s.id })}>{s.name}</button>
                ))}
                <button type="button" className={draft.sourceId === 'new' ? 'is-on' : ''} onClick={() => setDraft({ ...draft, sourceId: 'new' })}>+ New</button>
              </div>
              {draft.sourceId === 'new' ? (
                <div className="src-new">
                  <input value={draft.newName} placeholder="Shop or supplier name" autoFocus onChange={(e) => setDraft({ ...draft, newName: e.target.value })} />
                  <div className="stk-seg">
                    <button type="button" className={draft.newKind === 'SHOP' ? 'is-on' : ''} onClick={() => setDraft({ ...draft, newKind: 'SHOP' })}>Shop</button>
                    <button type="button" className={draft.newKind === 'SUPPLIER' ? 'is-on' : ''} onClick={() => setDraft({ ...draft, newKind: 'SUPPLIER' })}>Supplier</button>
                  </div>
                </div>
              ) : null}
              {sources.length > 8 && draft.sourceId !== 'new' ? (
                <select value={draft.sourceId} onChange={(e) => setDraft({ ...draft, sourceId: e.target.value })}>
                  <option value="">More…</option>
                  {sources.slice(8).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              ) : null}
            </div>

            <label className="stk-field">
              <span>Cost per pair</span>
              <input type="number" inputMode="decimal" min={0} value={draft.unitCost} placeholder="KES" onChange={(e) => setDraft({ ...draft, unitCost: e.target.value })} />
            </label>

            <div className="stk-field">
              <span>Delivered to the shop</span>
              <div className="stk-seg">
                <button type="button" className={draft.delivered === true ? 'is-on' : ''} onClick={() => setDraft({ ...draft, delivered: true })}>Yes, it's here</button>
                <button type="button" className={draft.delivered === false ? 'is-on' : ''} onClick={() => setDraft({ ...draft, delivered: false })}>Not yet</button>
              </div>
            </div>

            <div className="stk-field">
              <span>Paid to them</span>
              <div className="stk-seg src-paid">
                <button type="button" className={draft.paid === 'full' ? 'is-on' : ''} onClick={() => setDraft({ ...draft, paid: 'full' })}>In full</button>
                <button type="button" className={draft.paid === 'part' ? 'is-on' : ''} onClick={() => setDraft({ ...draft, paid: 'part' })}>Part</button>
                <button type="button" className={draft.paid === 'none' ? 'is-on' : ''} onClick={() => setDraft({ ...draft, paid: 'none' })}>Not paid</button>
              </div>
              {draft.paid === 'part' ? (
                <input type="number" inputMode="decimal" min={0} value={draft.paidAmount} placeholder="Total paid so far, KES" onChange={(e) => setDraft({ ...draft, paidAmount: e.target.value })} />
              ) : null}
              {single && draft.paid === 'keep' ? <small className="portal-muted">Now: {single.paid === 'PAID' ? 'paid' : single.paidKes ? `${kes(single.paidKes)} paid, ${kes(single.owedKes)} owed` : 'not paid'}</small> : null}
            </div>

            <div className="stk-field">
              <span>Customer has it</span>
              <div className="stk-seg">
                <button type="button" className={draft.handedOver === true ? 'is-on' : ''} onClick={() => setDraft({ ...draft, handedOver: true, delivered: draft.delivered ?? true })}>Yes, collected</button>
                <button type="button" className={draft.handedOver === null ? 'is-on' : ''} onClick={() => setDraft({ ...draft, handedOver: null })}>Not yet</button>
              </div>
            </div>

            {single ? (
              <label className="stk-field">
                <span>Note</span>
                <input value={draft.notes} maxLength={500} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
              </label>
            ) : null}

            <div className="stk-submit">
              <span>{blocked && needsSourceToSave ? 'Pick a shop first' : ' '}</span>
              <button type="submit" className="portal-primary-btn" disabled={saving || blocked}>{saving ? 'Saving…' : single ? 'Save' : `Save ${selected.size}`}</button>
            </div>
          </form>
        </div>
      ) : null}
    </StockShell>
  );
}
