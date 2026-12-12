"use client";

/**
 * Expenses: the shop's everyday costs, keyed in as they happen, with totals by category and by week.
 *
 * Each one is posted to the ledger as it is saved, so the accounting reports include it. See docs/EXPENSES.md.
 */

import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EliteLayout } from '../../components/elite-layout';
import { PortalShell } from '../components/portal-shell';
import { ServerListPager, ServerListSearch, ServerPage, useServerPager } from '../components/server-pager';
import { ListExport } from '../components/list-export';
import { FilterFold } from '../components/mobile-bits';
import { usePortalDialog } from '../components/portal-dialog';
import { useErrorState, useFeedbackState } from '../components/notifications';
import { AuthProfile, TOKEN_KEY, apiRequest, canReadRbacFor, hasPermission, loadProfile, roleLabelFor } from '../accounting/lib';
import { shopDay, wholeMoney } from '../consignments/lib';
import { fmt } from '../sales-report/periods';
import { CATEGORIES, Expense, ExpenseCategory, ExpenseOptions, ExpenseSummary, PERIODS, Period, dayLabel, fullLabel, paidFromFields, paidFromKey, rangeOf, weekLabel } from './lib';
import './expenses.css';

export default function ExpensesPage() {
  const dialog = usePortalDialog();
  const formRef = useRef<HTMLElement | null>(null);
  const amountRef = useRef<HTMLInputElement | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<AuthProfile | null>(null);
  const [errorMessage, setErrorMessage] = useErrorState();
  const [, setFeedback] = useFeedbackState();

  const [today, setToday] = useState(() => shopDay());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [spentOn, setSpentOn] = useState(() => shopDay());
  const [category, setCategory] = useState<ExpenseCategory | ''>('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [paidFrom, setPaidFrom] = useState('');
  const [storeId, setStoreId] = useState('');
  const [options, setOptions] = useState<ExpenseOptions | null>(null);
  // The entry being changed: its account, box or shop may have been switched off since, and must still be offered.
  const [editing, setEditing] = useState<Expense | null>(null);
  // Counts saves: each one gives the amount box a fresh start, or the browser marks the emptied box as a mistake.
  const [saves, setSaves] = useState(0);

  const [period, setPeriod] = useState<Period>('WEEKS_8');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<ExpenseCategory | ''>('');
  const [summary, setSummary] = useState<ExpenseSummary | null>(null);

  useEffect(() => {
    setToken(window.localStorage.getItem(TOKEN_KEY));
    setInitialized(true);
  }, []);

  useEffect(() => {
    if (!initialized) return;
    if (!token) { setLoading(false); return; }
    loadProfile(token).then(setProfile).catch(setErrorMessage).finally(() => setLoading(false));
  }, [initialized, token, setErrorMessage]);

  const canRead = hasPermission(profile, 'expense.read');
  const canCreate = hasPermission(profile, 'expense.create');
  const canUpdate = hasPermission(profile, 'expense.update');
  const canDelete = hasPermission(profile, 'expense.delete');

  const { from, to } = rangeOf(period, today, customFrom, customTo);

  useEffect(() => {
    if (!token || !canRead) return;
    apiRequest<ExpenseOptions>('/expenses/options', { method: 'GET' }, token).then((next) => {
      setOptions(next);
      const main = next.bankAccounts.find((a) => a.isDefault) ?? next.bankAccounts[0];
      if (main) setPaidFrom((was) => was || `bank:${main.id}`);
      if (next.stores.length === 1) setStoreId((was) => was || next.stores[0].id);
    }).catch(setErrorMessage);
  }, [token, canRead, setErrorMessage]);

  function onPaidFrom(key: string) {
    setPaidFrom(key);
    const box = options?.pettyCashBoxes.find((b) => `box:${b.id}` === key);
    if (box?.storeId) setStoreId(box.storeId);
  }

  const loadSummary = useCallback(async () => {
    if (!token || !canRead) return;
    try {
      const next = await apiRequest<ExpenseSummary>(`/expenses/summary?from=${from}&to=${to}`, { method: 'GET' }, token);
      setSummary(next);
      setToday(next.today);
    } catch (error) {
      setErrorMessage(error);
    }
  }, [token, canRead, from, to, setErrorMessage]);
  useEffect(() => { void loadSummary(); }, [loadSummary]);

  const filters = useMemo(() => ({ from, to, category: categoryFilter || undefined }), [from, to, categoryFilter]);
  const fetchPage = useCallback(
    async (params: { skip: number; take: number; search: string; from: string; to: string; category?: string }): Promise<ServerPage<Expense>> => {
      if (!token) return { items: [], total: 0, skip: params.skip, take: params.take };
      const query = new URLSearchParams({ skip: String(params.skip), take: String(params.take), from: params.from, to: params.to });
      if (params.search) query.set('search', params.search);
      if (params.category) query.set('category', params.category);
      return apiRequest<ServerPage<Expense>>(`/expenses?${query}`, { method: 'GET' }, token);
    },
    [token],
  );
  const pager = useServerPager<Expense, typeof filters>({ fetchPage, filters, enabled: Boolean(token) && canRead });

  const [exportRows, setExportRows] = useState<Expense[]>([]);
  useEffect(() => {
    if (!token || !canRead) return;
    const timer = setTimeout(() => {
      void fetchPage({ skip: 0, take: 500, search: pager.search, ...filters }).then((page) => setExportRows(page.items)).catch(() => undefined);
    }, 350);
    return () => clearTimeout(timer);
    // pager.items: export again after something is added, changed or deleted.
  }, [fetchPage, pager.search, pager.items, filters, token, canRead]);

  useEffect(() => { if (saves) amountRef.current?.focus(); }, [saves]);

  function refresh() {
    pager.reload();
    void loadSummary();
  }

  function clearForm() {
    setEditingId(null);
    setEditing(null);
    setAmount('');
    setNote('');
  }

  async function onSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || saving || !category) return;
    setSaving(true);
    setErrorMessage(null);
    try {
      const body = JSON.stringify({ spentOn, category, amountKes: Number(amount), note: note.trim(), ...paidFromFields(paidFrom), storeId: storeId || null });
      await apiRequest(editingId ? `/expenses/${editingId}` : '/expenses', { method: editingId ? 'PATCH' : 'POST', body }, token);
      setFeedback(`${fullLabel(category)}: ${wholeMoney(amount)} ${editingId ? 'updated' : 'saved'}.`);
      // The date and category stay, so several wages or rider trips go in one after another.
      clearForm();
      setSaves((n) => n + 1);
      refresh();
    } catch (error) {
      setErrorMessage(error);
    } finally {
      setSaving(false);
    }
  }

  function onEdit(row: Expense) {
    setEditingId(row.id);
    setEditing(row);
    setPaidFrom(paidFromKey(row));
    setStoreId(row.storeId || '');
    setSpentOn(row.spentOn);
    setCategory(row.category);
    setAmount(String(row.amountKes));
    setNote(row.note || '');
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  async function onDelete(row: Expense) {
    if (!token) return;
    const sure = await dialog.confirm({
      title: 'Delete this expense?',
      message: `${fullLabel(row.category)}, ${wholeMoney(row.amountKes)}, ${dayLabel(row.spentOn)}. It comes out of the accounting reports${row.pettyCashBoxId ? ' and goes back into the petty cash box' : ''}. This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!sure) return;
    try {
      await apiRequest(`/expenses/${row.id}`, { method: 'DELETE' }, token);
      if (editingId === row.id) clearForm();
      setFeedback('Expense deleted.');
      refresh();
    } catch (error) {
      setErrorMessage(error);
    }
  }

  if (!initialized || loading) {
    return (
      <EliteLayout active="portal"><main className="lp-main-content portal-main"><section className="lp-container" style={{ paddingTop: 72 }}><article className="portal-card portal-loading">Loading expenses…</article></section></main></EliteLayout>
    );
  }
  if (!token || !profile) {
    return (
      <EliteLayout active="portal"><main className="lp-main-content portal-main"><section className="lp-container" style={{ paddingTop: 72 }}>
        <article className="portal-card"><h2>Authentication required</h2><Link href="/portal" className="portal-primary-btn" style={{ display: 'inline-flex', width: 'fit-content' }}>Go to Portal Login</Link></article>
      </section></main></EliteLayout>
    );
  }

  const filterCount = categoryFilter ? 1 : 0;

  return (
    <EliteLayout active="portal">
      <main className="lp-main-content portal-main is-authenticated">
        <section className="lp-container portal-auth-section">
          <PortalShell
            active="expenses"
            tourUserId={profile.id}
            tourPermissions={profile.permissions || []}
            tourIsAdmin={profile.role === 'ADMIN' || (profile.roles || []).some((r) => r.name === 'ADMIN')}
            pageTitle="Expenses"
            pageSubtitle="Everyday shop costs. Each one goes straight into the accounting reports."
            email={profile.email}
            roleLabel={roleLabelFor(profile)}
            permissionCount={profile.permissions?.length || 0}
            canReadRbac={canReadRbacFor(profile)}
            canReadUsers={hasPermission(profile, 'user.read')}
            onLogout={() => { window.localStorage.removeItem(TOKEN_KEY); window.location.href = '/portal'; }}
            onRefresh={refresh}
          >
            {errorMessage ? <article className="portal-card portal-error">{errorMessage}</article> : null}
            {!canRead ? <article className="portal-card">You do not have permission to see expenses. Ask an administrator for it.</article> : null}

            {canRead && (editingId ? canUpdate : canCreate) ? (
              <article className="portal-card" ref={formRef}>
                <h2 style={{ marginTop: 0 }}>{editingId ? 'Change expense' : 'Add expense'}</h2>
                <form className="portal-entity-form" onSubmit={onSave}>
                  <div className="portal-entity-grid-3">
                    <label><span>Date</span>
                      <input type="date" required max={today} value={spentOn} onChange={(e) => setSpentOn(e.target.value)} />
                    </label>
                    <label><span>Category</span>
                      <select required value={category} onChange={(e) => setCategory(e.target.value as ExpenseCategory)}>
                        <option value="" disabled>Choose…</option>
                        {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.full}</option>)}
                      </select>
                    </label>
                    <label><span>Amount (KES)</span>
                      <input key={saves} ref={amountRef} type="number" inputMode="decimal" required min="1" max="10000000" step="0.01" placeholder="0" value={amount} onChange={(e) => setAmount(e.target.value)} />
                    </label>
                  </div>
                  <div className="portal-entity-grid-2">
                    <label><span>Paid from</span>
                      <select required value={paidFrom} onChange={(e) => onPaidFrom(e.target.value)}>
                        <option value="" disabled>Choose…</option>
                        <optgroup label="Bank and M-Pesa">
                          {(options?.bankAccounts || []).map((a) => <option key={a.id} value={`bank:${a.id}`}>{a.name}</option>)}
                        </optgroup>
                        {options?.pettyCashBoxes.length ? (
                          <optgroup label="Petty cash">
                            {options.pettyCashBoxes.map((b) => <option key={b.id} value={`box:${b.id}`}>{b.name}</option>)}
                          </optgroup>
                        ) : null}
                        {editing && ![...(options?.bankAccounts || []), ...(options?.pettyCashBoxes || [])].some((x) => x.id === (editing.pettyCashBoxId || editing.bankAccountId))
                          ? <option value={paidFromKey(editing)}>{editing.paidFrom}</option> : null}
                      </select>
                    </label>
                    <label><span>Shop</span>
                      <select value={storeId} onChange={(e) => setStoreId(e.target.value)}>
                        <option value="">No particular shop</option>
                        {(options?.stores || []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                        {editing?.storeId && !options?.stores.some((s) => s.id === editing.storeId) ? <option value={editing.storeId}>{editing.storeName}</option> : null}
                      </select>
                    </label>
                  </div>
                  <label><span>Note</span>
                    <input type="text" maxLength={200} placeholder="Who or what it was for (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
                  </label>
                  <div className="portal-inline-actions">
                    <button type="submit" className="portal-primary-btn" disabled={saving}>{saving ? 'Saving…' : editingId ? 'Save changes' : 'Save expense'}</button>
                    {editingId ? <button type="button" className="portal-ghost-btn" onClick={clearForm}>Cancel</button> : null}
                  </div>
                </form>
              </article>
            ) : null}

            {canRead ? (
              <>
                <article className="portal-card">
                  <div className="portal-card-header-row">
                    <div>
                      <h2 style={{ margin: 0 }}>Totals</h2>
                      <p className="portal-muted" style={{ margin: '4px 0 0' }}>{fmt(from)} – {fmt(to)}</p>
                    </div>
                    <div className="exp-period">
                      <select aria-label="Period" value={period} onChange={(e) => {
                        const next = e.target.value as Period;
                        // Starts from what is on screen, so the two date boxes are never blank.
                        if (next === 'CUSTOM') { setCustomFrom(from); setCustomTo(to); }
                        setPeriod(next);
                      }}>
                        {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                      </select>
                      {period === 'CUSTOM' ? (
                        <>
                          <input type="date" aria-label="From" max={today} value={customFrom} onChange={(e) => { if (e.target.value) setCustomFrom(e.target.value); }} />
                          <input type="date" aria-label="To" max={today} value={customTo} onChange={(e) => { if (e.target.value) setCustomTo(e.target.value); }} />
                        </>
                      ) : null}
                    </div>
                  </div>

                  {summary ? (
                    <>
                      <h3>By category</h3>
                      <div className="portal-stat-grid exp-tiles">
                        <article className="portal-stat-card"><p>Total</p><h3>{wholeMoney(summary.total)}</h3></article>
                        {CATEGORIES.map((c) => (
                          <article key={c.value} className="portal-stat-card"><p>{c.short}</p><h3>{wholeMoney(summary.byCategory[c.value])}</h3></article>
                        ))}
                      </div>

                      <h3>By week</h3>
                      <div className="portal-table-wrap">
                        <table className="portal-data-table is-stack">
                          <thead><tr><th>Week (Mon–Sun)</th>{CATEGORIES.map((c) => <th key={c.value}>{c.short}</th>)}<th>Total</th></tr></thead>
                          <tbody>
                            {summary.weeks.map((w) => (
                              <tr key={w.start}>
                                <td className="is-title">{weekLabel(w)}</td>
                                {CATEGORIES.map((c) => (
                                  <td key={c.value} data-label={c.short} className={w.byCategory[c.value] ? undefined : 'm-hide'}>
                                    {w.byCategory[c.value] ? wholeMoney(w.byCategory[c.value]) : '—'}
                                  </td>
                                ))}
                                <td data-label="Total"><strong>{wholeMoney(w.total)}</strong></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : <p className="portal-muted">Adding up…</p>}
                </article>

                <article className="portal-card">
                  <div className="portal-card-header-row"><h2 style={{ margin: 0 }}>Entries</h2></div>
                  <div className="list-toolbar">
                    <ServerListSearch pager={pager} placeholder="Search note or who entered it…" />
                    <FilterFold count={filterCount}>
                      <select aria-label="Category" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value as ExpenseCategory | '')}>
                        <option value="">All categories</option>
                        {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.short}</option>)}
                      </select>
                      <ListExport
                        rows={exportRows}
                        config={{
                          fileName: 'expenses',
                          columns: [
                            { header: 'Date', value: (row) => row.spentOn },
                            { header: 'Category', value: (row) => fullLabel(row.category) },
                            { header: 'Amount (KES)', value: (row) => row.amountKes },
                            { header: 'Note', value: (row) => row.note || '' },
                            { header: 'Paid from', value: (row) => row.paidFrom || '' },
                            { header: 'Shop', value: (row) => row.storeName || '' },
                            { header: 'Ledger entry', value: (row) => row.entryNumber || '' },
                            { header: 'Entered by', value: (row) => row.enteredBy },
                          ],
                        }}
                      />
                    </FilterFold>
                  </div>

                  <div className="portal-list-stack">
                    {!pager.loading && pager.items.length === 0 ? (
                      <div className="portal-empty-state">{pager.search || filterCount ? 'No expenses match.' : 'No expenses in this period.'}</div>
                    ) : (
                      pager.items.map((row) => (
                        <div key={row.id} className="portal-record">
                          <div className="portal-list-row">
                            <div>
                              <strong>{wholeMoney(row.amountKes)} · {fullLabel(row.category)}</strong>
                              {row.note ? <p>{row.note}</p> : null}
                              <p className="portal-muted">{dayLabel(row.spentOn)} · from {row.paidFrom}{row.storeName ? ` · ${row.storeName}` : ''} · entered by {row.enteredBy}{row.entryNumber ? ` · ${row.entryNumber}` : ''}</p>
                            </div>
                            <div className="portal-action-row">
                              {canUpdate ? <button type="button" className="portal-inline-btn" onClick={() => onEdit(row)}>Edit</button> : null}
                              {canDelete ? <button type="button" className="portal-inline-btn" onClick={() => void onDelete(row)}>Delete</button> : null}
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                  <ServerListPager pager={pager} noun="expenses" />
                </article>
              </>
            ) : null}
          </PortalShell>
        </section>
      </main>
    </EliteLayout>
  );
}
