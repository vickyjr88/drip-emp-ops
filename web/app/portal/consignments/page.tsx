"use client";

/**
 * Pickups: pairs a reseller or wholesaler has taken to show a customer.
 *
 * Nothing here is a sale until it sells. A pickup ends one of two ways: "Sold" turns the pairs into an order, "Not sold" puts them back
 * on the shelf. Orders therefore only ever hold real sales.
 */

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { EliteLayout } from '../../components/elite-layout';
import { PortalShell } from '../components/portal-shell';
import { SalesTabs } from '../components/sales-tabs';
import { ServerListPager, ServerListSearch, ServerPage, useServerPager } from '../components/server-pager';
import { ListExport } from '../components/list-export';
import { FilterFold, RowActions } from '../components/mobile-bits';
import { ListThumb } from '../components/list-thumb';
import { usePortalDialog } from '../components/portal-dialog';
import { ConsignmentInsights } from '../components/consignment-insights';
import { useErrorState, useFeedbackState } from '../components/notifications';
import {
  AuthProfile, TOKEN_KEY, apiRequest, canReadRbacFor, formatMoney, hasPermission, loadProfile, roleLabelFor,
} from '../accounting/lib';
import { Consignment, STATUS, cancelPickup, dayOf, imageOf, pairs, sizeOf, wholeMoney } from './lib';
import './consignments.css';

type Stats = { openPickups: number; unitsHeld: number; valueOut: number; owed: number; overdue: number };

const itemsLine = (c: Consignment) => {
  const [first, ...rest] = c.lines;
  if (!first) return '';
  return `${first.variant.product.name}, ${sizeOf(first)}${first.quantityOut > 1 ? ` ×${first.quantityOut}` : ''}${rest.length ? ` + ${rest.length} more` : ''}`;
};

export default function ConsignmentsPage() {
  const dialog = usePortalDialog();
  const [initialized, setInitialized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<AuthProfile | null>(null);
  const [stats, setStats] = useState<Stats>({ openPickups: 0, unitsHeld: 0, valueOut: 0, owed: 0, overdue: 0 });
  const [statusFilter, setStatusFilter] = useState('');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [customerId, setCustomerId] = useState('');
  const [errorMessage, setErrorMessage] = useErrorState();
  const [, setFeedback] = useFeedbackState();

  // Links from elsewhere (a reseller, the dashboard's to-do list) arrive with a filter already chosen.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('status')) setStatusFilter(q.get('status') as string);
    if (q.get('overdue')) setOverdueOnly(true);
    setCustomerId(q.get('customer') || q.get('resellerId') || '');
    setToken(window.localStorage.getItem(TOKEN_KEY));
    setInitialized(true);
  }, []);

  const load = useCallback(async (authToken: string) => {
    setLoading(true);
    try {
      setProfile(await loadProfile(authToken));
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

  const refreshStats = useCallback(async () => {
    if (!token) return;
    // Non-fatal: the list itself still loads.
    await apiRequest<Stats>('/consignments/stats', { method: 'GET' }, token).then(setStats).catch(() => undefined);
  }, [token]);
  useEffect(() => { void refreshStats(); }, [refreshStats]);

  const filters = useMemo(
    () => ({ status: statusFilter || undefined, overdueOnly: overdueOnly || undefined, customerId: customerId || undefined }),
    [statusFilter, overdueOnly, customerId],
  );

  const fetchPage = useCallback(
    async (params: { skip: number; take: number; search: string; status?: string; overdueOnly?: boolean; customerId?: string }): Promise<ServerPage<Consignment>> => {
      if (!token) return { items: [], total: 0, skip: params.skip, take: params.take };
      const query = new URLSearchParams({ skip: String(params.skip), take: String(params.take) });
      if (params.search) query.set('search', params.search);
      if (params.status) query.set('status', params.status);
      if (params.overdueOnly) query.set('overdueOnly', 'true');
      if (params.customerId) query.set('customerId', params.customerId);
      return apiRequest<ServerPage<Consignment>>(`/consignments?${query}`, { method: 'GET' }, token);
    },
    [token],
  );

  const pager = useServerPager<Consignment, typeof filters>({ fetchPage, filters, enabled: Boolean(token) && initialized });

  const [exportRows, setExportRows] = useState<Consignment[]>([]);
  useEffect(() => {
    if (!token) return;
    const timer = setTimeout(() => {
      void fetchPage({ skip: 0, take: 500, search: pager.search, ...filters }).then((page) => setExportRows(page.items)).catch(() => undefined);
    }, 350);
    return () => clearTimeout(timer);
  }, [fetchPage, pager.search, filters, token]);

  const canCreate = hasPermission(profile, 'consignment.create');
  const canUpdate = hasPermission(profile, 'consignment.update');
  // A sale makes an order, so it needs the right to do that too.
  const canSell = canUpdate && hasPermission(profile, 'order.create');

  async function onNotSold(consignment: Consignment) {
    if (!token) return;
    try {
      if (!(await cancelPickup(dialog, token, consignment))) return;
      setFeedback(`${consignment.reference}: back on the shelf.`);
      pager.reload();
      void refreshStats();
    } catch (error) {
      setErrorMessage(error);
    }
  }

  if (!initialized || loading) {
    return (
      <EliteLayout active="portal"><main className="lp-main-content portal-main"><section className="lp-container" style={{ paddingTop: 72 }}><article className="portal-card portal-loading">Loading pickups…</article></section></main></EliteLayout>
    );
  }
  if (!token || !profile) {
    return (
      <EliteLayout active="portal"><main className="lp-main-content portal-main"><section className="lp-container" style={{ paddingTop: 72 }}>
        <article className="portal-card"><h2>Authentication required</h2><Link href="/portal" className="portal-primary-btn" style={{ display: 'inline-flex', width: 'fit-content' }}>Go to Portal Login</Link></article>
      </section></main></EliteLayout>
    );
  }

  const filterCount = (statusFilter ? 1 : 0) + (overdueOnly ? 1 : 0) + (customerId ? 1 : 0);

  return (
    <EliteLayout active="portal">
      <main className="lp-main-content portal-main is-authenticated">
        <section className="lp-container portal-auth-section">
          <PortalShell
            active="consignments"
            tourUserId={profile.id}
            tourPermissions={profile.permissions || []}
            tourIsAdmin={profile.role === 'ADMIN' || (profile.roles || []).some((r) => r.name === 'ADMIN')}
            pageTitle="Consignments"
            pageSubtitle="Pairs out with resellers and wholesalers. Not a sale until it sells."
            email={profile.email}
            roleLabel={roleLabelFor(profile)}
            permissionCount={profile.permissions?.length || 0}
            canReadRbac={canReadRbacFor(profile)}
            canReadUsers={hasPermission(profile, 'user.read')}
            onLogout={() => { window.localStorage.removeItem(TOKEN_KEY); window.location.href = '/portal'; }}
            onRefresh={() => { pager.reload(); void refreshStats(); }}
          >
            {errorMessage ? <article className="portal-card portal-error">{errorMessage}</article> : null}

            <SalesTabs active="consignments" canSeeOrders={hasPermission(profile, 'order.read')} />

            <div className="portal-stat-grid">
              <article className="portal-stat-card">
                <p>Pairs out</p><h3>{stats.unitsHeld}</h3>
                <span className="portal-stat-note">{formatMoney(stats.valueOut)} on {stats.openPickups} pickup{stats.openPickups === 1 ? '' : 's'}</span>
              </article>
              <article className="portal-stat-card">
                <p>Owed</p><h3>{formatMoney(stats.owed)}</h3>
                <span className="portal-stat-note">sold, not yet paid</span>
              </article>
              <article className="portal-stat-card">
                <p>Overdue</p><h3>{stats.overdue}</h3>
                <span className="portal-stat-note">past their due date</span>
              </article>
            </div>

            {/* Opened by choice: the list below is what most visits are for. */}
            <ConsignmentInsights token={token} title="Analytics" defaultOpen={false} />

            <article className="portal-card" data-tour="consignments.list">
              <div className="portal-card-header-row">
                <div><h2 style={{ margin: 0 }}>Pickups</h2></div>
                {canCreate ? (
                  <Link href="/portal/consignments/new" className="portal-primary-btn" data-tour="consignments.issue">New pickup</Link>
                ) : null}
              </div>

              <div className="list-toolbar">
                <ServerListSearch pager={pager} placeholder="Search reference, reseller or phone…" />
                <FilterFold count={filterCount}>
                  <select value={overdueOnly ? 'OVERDUE' : statusFilter} aria-label="Status"
                    onChange={(event) => { const v = event.target.value; setOverdueOnly(v === 'OVERDUE'); setStatusFilter(v === 'OVERDUE' ? '' : v); }}>
                    <option value="">All pickups</option>
                    <option value="OPEN">Out</option>
                    <option value="OVERDUE">Overdue</option>
                    <option value="SETTLED">Sold</option>
                    <option value="CANCELLED">Not sold</option>
                    <option value="WRITTEN_OFF">Written off</option>
                  </select>
                  {customerId ? <button type="button" className="portal-inline-btn" onClick={() => setCustomerId('')}>Show every reseller</button> : null}
                  <ListExport
                    rows={exportRows}
                    config={{
                      fileName: 'consignments',
                      columns: [
                        { header: 'Reference', value: (row) => row.reference },
                        { header: 'Reseller', value: (row) => row.customer.name },
                        { header: 'Taken', value: (row) => dayOf(row.issuedAt) },
                        { header: 'Due', value: (row) => dayOf(row.dueDate) },
                        { header: 'Status', value: (row) => STATUS[row.status].label },
                        { header: 'Pairs taken', value: (row) => row.unitsOut },
                        { header: 'Sold', value: (row) => row.unitsSold },
                        { header: 'Came back', value: (row) => row.unitsReturned },
                        { header: 'Still out', value: (row) => row.unitsStillOut },
                        { header: 'Value taken', value: (row) => Number(row.totalValue) },
                        { header: 'Sales', value: (row) => row.soldTotal },
                        { header: 'Paid', value: (row) => row.paidTotal },
                        { header: 'Owing', value: (row) => row.balance },
                      ],
                    }}
                  />
                </FilterFold>
              </div>

              <div className="portal-list-stack">
                {!pager.loading && pager.items.length === 0 ? (
                  <div className="portal-empty-state">{pager.search || filterCount ? 'No pickups match.' : 'No pickups yet.'}</div>
                ) : (
                  pager.items.map((c) => (
                    <div key={c.id} className="portal-record">
                      <div className="portal-list-row has-thumb">
                        <ListThumb sources={c.lines.map(imageOf)} label={c.customer.name} />
                        <div>
                          <div className="con-row-title">
                            <strong>{c.customer.name}</strong>
                            <span className={STATUS[c.status].chip}>{STATUS[c.status].label}</span>
                            {c.isOverdue ? <span className="portal-chip is-danger">Overdue</span> : null}
                          </div>
                          <p>{itemsLine(c)}</p>
                          <p className="portal-muted">
                            {c.reference} · taken {dayOf(c.issuedAt)}
                            {c.status === 'OPEN' && c.dueDate ? ` · due ${dayOf(c.dueDate)}` : ''}
                          </p>
                          <p>
                            {c.status === 'OPEN' ? `${pairs(c.unitsStillOut)} out · ${wholeMoney(c.valueOut)}` : ''}
                            {c.unitsSold > 0 ? `${c.status === 'OPEN' ? ' · ' : ''}${c.unitsSold} sold for ${wholeMoney(c.soldTotal)}` : ''}
                            {c.balance > 0 ? ` · ${wholeMoney(c.balance)} owing` : ''}
                          </p>
                        </div>
                        <RowActions primary={<Link href={`/portal/consignments/${c.id}`} className="portal-inline-btn">Open</Link>}>
                          {c.status === 'OPEN' ? (
                            <>
                              {canSell ? <Link href={`/portal/consignments/${c.id}/sell`} className="portal-inline-btn">Sold</Link> : null}
                              {canUpdate ? <button type="button" className="portal-inline-btn" onClick={() => void onNotSold(c)}>Not sold</button> : null}
                            </>
                          ) : null}
                          {c.orders.map((o) => <Link key={o.id} href={`/portal/orders/${o.id}`} className="portal-inline-btn">{o.orderNumber}</Link>)}
                        </RowActions>
                      </div>
                    </div>
                  ))
                )}
              </div>
              <ServerListPager pager={pager} noun="pickups" />
            </article>
          </PortalShell>
        </section>
      </main>
    </EliteLayout>
  );
}
