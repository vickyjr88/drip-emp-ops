"use client";

/**
 * Business Intelligence workspace (/portal/bi).
 *
 * Unifies sales, COGS, expenses, payroll, ad spend, inventory velocity,
 * customer cohorts/RFM, reseller performance, self-serve slicing, and 30-day
 * forecasting in one screen. Sensitive cost/profit panels respect
 * `journal-entry.read` and tab access mirrors existing portal RBAC.
 */

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { EliteLayout } from '../../components/elite-layout';
import { PortalShell } from '../components/portal-shell';
import { useErrorState } from '../components/notifications';
import {
  AuthProfile,
  TOKEN_KEY,
  apiRequest,
  canReadRbacFor,
  formatMoney,
  hasPermission,
  loadProfile,
  roleLabelFor,
} from '../accounting/lib';
import {
  BarChart,
  CHART_CATEGORICAL,
  ChartFrame,
  RankedBars,
  StackedBar,
  TrendChart,
  formatCompact,
} from '../analytics/charts';
import { CohortHeatmap, ForecastTrendChart, WaterfallChart, type WaterfallStep } from './bi-charts';
import './bi.css';

type BiTab = 'executive' | 'customers' | 'merchandising' | 'operations' | 'explorer';
type Preset = '7d' | '30d' | '90d' | 'month' | 'ytd' | 'custom';

type OptionsResp = {
  today: string;
  stores: Array<{ id: string; code: string; name: string }>;
  channels: string[];
};

type KpiMetric = { value: number; prev: number; changePct: number | null };

type ExecutiveResp = {
  period: { from: string; to: string; prevFrom: string; prevTo: string; grouping: string; totalDays: number; elapsedDays: number };
  withFinancials: boolean;
  kpis: {
    revenue: KpiMetric;
    salesCount: KpiMetric;
    aov: KpiMetric;
    unitsSold: KpiMetric;
    collectedOnSales: KpiMetric;
    outstandingOnSales: KpiMetric;
    cancellationRate: { value: number | null; prev: number | null };
    grossProfit: (KpiMetric & { marginPct: number | null }) | null;
    netContribution: (KpiMetric & { marginPct: number | null }) | null;
    totalOpex: KpiMetric | null;
    blendedRoas: number | null;
    costCoveragePct: number | null;
  };
  pacing: { dailyRunRate: number; projectedPeriodRevenue: number; elapsedDays: number; totalDays: number };
  waterfall: WaterfallStep[];
  expenseBreakdown: Array<{ category: string; amount: number }>;
  trend: Array<{
    key: string;
    label: string;
    revenue: number;
    movingAvgRevenue: number | null;
    orders: number;
    grossProfit: number | null;
    netContribution: number | null;
  }>;
  anomalies: Array<{ id: string; severity: 'warn' | 'bad' | 'info'; title: string; detail: string; metric?: string }>;
};

type CustomersResp = {
  period: { from: string; to: string; historyFrom: string; asOf: string };
  summary: {
    periodBuyers: number;
    periodNewBuyers: number;
    periodReturningBuyers: number;
    trackedBuyers: number;
    repeatBuyers: number;
    overallRepeatRatePct: number;
    avgLtv: number;
    medianSpend: number;
    medianDaysToSecondOrder: number | null;
  };
  rfmSegments: Array<{
    segment: string;
    customers: number;
    customerSharePct: number;
    revenue: number;
    revenueSharePct: number;
    avgLtv: number;
    avgOrders: number;
    avgRecencyDays: number;
    topMembers: Array<{ key: string; name: string; phone: string | null; orders: number; spend: number; recencyDays: number; lastOrder: string }>;
  }>;
  cohorts: Array<{
    cohortMonth: string;
    cohortSize: number;
    avgLtv: number;
    periods: Array<{ monthOffset: number; activeBuyers: number; retentionPct: number }>;
  }>;
  timeToSecondOrder: Array<{ label: string; count: number; sharePct: number }>;
  acquisition: Array<{
    source: string;
    buyers: number;
    repeatRatePct: number;
    totalLtv: number;
    avgLtv: number;
    adSpend: number;
    blendedCac: number | null;
    ltvToCac: number | null;
  }>;
};

type MerchandisingResp = {
  period: { from: string; to: string };
  withFinancials: boolean;
  summary: {
    totalInventoryUnits: number;
    totalInventoryRetail: number;
    totalInventoryCost: number | null;
    uncostedInventoryUnits: number;
    uncostedInventoryRetail: number;
    overallGmroi: number | null;
    brokenSizeCount: number;
    abcAProfitSharePct: number;
  };
  abcSummary: { A: { count: number; revenue: number }; B: { count: number; revenue: number }; C: { count: number; revenue: number } };
  abcProducts: Array<{
    productId: string; name: string; slug: string; line: string; categoryName: string; brand: string;
    tier: 'A' | 'B' | 'C'; units: number; revenue: number; revenueSharePct: number;
    grossProfit: number | null; marginPct: number | null; onHandUnits: number; gmroi: number | null;
  }>;
  brokenSizes: Array<{
    productId: string; name: string; slug: string; line: string;
    totalVariants: number; outVariants: number; inStockVariants: number; unitsRemaining: number;
    outSizes: string[]; inStockSizes: string[]; views: number; whatsappTaps: number; periodUnitsSold: number;
  }>;
  agingBuckets: Array<{ bucket: string; skuCount: number; units: number; retailValue: number; costValue: number | null }>;
  categories: Array<{ category: string; units: number; revenue: number; marginPct: number | null; stockRetail: number; stockCost: number | null }>;
  brands: Array<{ brand: string; units: number; revenue: number; marginPct: number | null }>;
  basketPairs: Array<{ aName: string; bName: string; orders: number; combinedRevenue: number }>;
};

type OperationsResp = {
  period: { from: string; to: string };
  withFinancials: boolean;
  withConsignments: boolean;
  channels: Array<{
    channel: string; placed: number; sales: number; cancellationRatePct: number;
    revenue: number; aov: number; discountRatePct: number; grossMarginPct: number | null;
    collectionPct: number; medianLagHours: number | null;
  }>;
  unpaidAging: Array<{ bucket: string; count: number; value: number }>;
  paymentSpeed: Array<{ label: string; count: number; sharePct: number }>;
  resellers: Array<{
    resellerId: string; resellerName: string; resellerPhone: string | null;
    pickups: number; openPickups: number; overduePickups: number;
    unitsOut: number; unitsSold: number; sellThroughPct: number;
    soldValue: number; amountPaid: number; balanceOwed: number;
    commissionEarned: number; avgSettleDays: number | null; score: number;
  }>;
};

type ExplorerResp = {
  metric: string;
  dimension: string;
  totalValue: number;
  rows: Array<{ key: string; label: string; value: number; prevValue: number; changePct: number | null; orders: number; units: number; revenue: number; sharePct: number }>;
};

type ForecastResp = {
  trailingDays: number;
  horizonDays: number;
  avgDailyRevenue: number;
  projectedTotal: number;
  trendPct: number;
  history: Array<{ date: string; revenue: number }>;
  forecast: Array<{ date: string; projected: number; low: number; high: number }>;
  reorderPlan: Array<{
    productId: string; name: string; slug: string; line: string; sellable: number;
    soldTrailing: number; dailyVelocity: number; daysCover: number;
    estimatedStockoutDate: string; suggestedReorder: number; estimatedCostKes: number | null;
  }>;
};

const kes = (n: number | null | undefined) => (n === null || n === undefined ? '—' : formatMoney(n));

function shiftDay(iso: string, delta: number) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function presetDates(preset: Preset, today: string): { from: string; to: string } {
  if (preset === '7d') return { from: shiftDay(today, -6), to: today };
  if (preset === '30d') return { from: shiftDay(today, -29), to: today };
  if (preset === '90d') return { from: shiftDay(today, -89), to: today };
  if (preset === 'month') return { from: `${today.slice(0, 7)}-01`, to: today };
  if (preset === 'ytd') return { from: `${today.slice(0, 4)}-01-01`, to: today };
  return { from: shiftDay(today, -29), to: today };
}

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) {
  const esc = (v: string | number | null | undefined) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function DeltaBadge({ pct, invert = false }: { pct: number | null | undefined; invert?: boolean }) {
  if (pct === null || pct === undefined) return <span className="bi-delta is-flat">No prior baseline</span>;
  const rounded = Math.round(pct * 10) / 10;
  if (rounded === 0) return <span className="bi-delta is-flat">0% vs prior</span>;
  const positive = rounded > 0;
  const good = invert ? !positive : positive;
  return (
    <span className={`bi-delta ${good ? 'is-good' : 'is-bad'}`}>
      {positive ? '▲' : '▼'} {Math.abs(rounded)}% vs prior
    </span>
  );
}

export function BiView() {
  const [initialized, setInitialized] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<AuthProfile | null>(null);
  const [, setErrorMessage] = useErrorState();

  const [tab, setTab] = useState<BiTab>('executive');
  const [preset, setPreset] = useState<Preset>('30d');
  const [from, setFrom] = useState(() => shiftDay(new Date().toISOString().slice(0, 10), -29));
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [storeId, setStoreId] = useState('');
  const [channel, setChannel] = useState('');

  const [options, setOptions] = useState<OptionsResp | null>(null);
  const [loading, setLoading] = useState(false);

  const [executive, setExecutive] = useState<ExecutiveResp | null>(null);
  const [customers, setCustomers] = useState<CustomersResp | null>(null);
  const [selectedSegment, setSelectedSegment] = useState<string>('Champions');
  const [merchandising, setMerchandising] = useState<MerchandisingResp | null>(null);
  const [operations, setOperations] = useState<OperationsResp | null>(null);

  const [expMetric, setExpMetric] = useState('revenue');
  const [expDimension, setExpDimension] = useState('channel');
  const [explorer, setExplorer] = useState<ExplorerResp | null>(null);
  const [forecast, setForecast] = useState<ForecastResp | null>(null);

  useEffect(() => {
    const saved = window.localStorage.getItem(TOKEN_KEY);
    setToken(saved);
    setInitialized(true);
    if (!saved) return;
    void loadProfile(saved).then(setProfile).catch(() => setProfile(null));
    void apiRequest<OptionsResp>('/bi/options', { method: 'GET' }, saved)
      .then((opts) => {
        setOptions(opts);
        const r = presetDates('30d', opts.today);
        setFrom(r.from);
        setTo(r.to);
      })
      .catch(() => {});
  }, []);

  const canOrders = profile ? hasPermission(profile, 'order.read') : false;
  const canCustomers = profile ? hasPermission(profile, 'customer.read') && canOrders : false;
  const canProducts = profile ? hasPermission(profile, 'product.read') && canOrders : false;
  const canForecast = profile ? hasPermission(profile, 'stock-level.read') && canOrders : false;
  const canFinancials = profile ? hasPermission(profile, 'journal-entry.read') : false;

  const baseQuery = useMemo(() => {
    const p = new URLSearchParams();
    p.set('from', from);
    p.set('to', to);
    if (storeId) p.set('storeId', storeId);
    if (channel) p.set('channel', channel);
    return p.toString();
  }, [from, to, storeId, channel]);

  const loadActiveTab = useCallback(async () => {
    if (!token || !profile || !canOrders) return;
    setLoading(true);
    try {
      if (tab === 'executive') {
        const res = await apiRequest<ExecutiveResp>(`/bi/executive?${baseQuery}`, { method: 'GET' }, token);
        setExecutive(res);
      } else if (tab === 'customers' && canCustomers) {
        const res = await apiRequest<CustomersResp>(`/bi/customers?${baseQuery}`, { method: 'GET' }, token);
        setCustomers(res);
      } else if (tab === 'merchandising' && canProducts) {
        const res = await apiRequest<MerchandisingResp>(`/bi/merchandising?${baseQuery}`, { method: 'GET' }, token);
        setMerchandising(res);
      } else if (tab === 'operations') {
        const res = await apiRequest<OperationsResp>(`/bi/operations?${baseQuery}`, { method: 'GET' }, token);
        setOperations(res);
      } else if (tab === 'explorer') {
        const expReq = apiRequest<ExplorerResp>(
          `/bi/explorer?${baseQuery}&metric=${expMetric}&dimension=${expDimension}`,
          { method: 'GET' },
          token,
        );
        const fcReq = canForecast
          ? apiRequest<ForecastResp>(`/bi/forecast?${baseQuery}`, { method: 'GET' }, token).catch(() => null)
          : Promise.resolve(null);
        const [expRes, fcRes] = await Promise.all([expReq, fcReq]);
        setExplorer(expRes);
        setForecast(fcRes);
      }
    } catch (err) {
      setErrorMessage(err);
    } finally {
      setLoading(false);
    }
  }, [token, profile, canOrders, canCustomers, canProducts, canForecast, tab, baseQuery, expMetric, expDimension, setErrorMessage]);

  useEffect(() => {
    void loadActiveTab();
  }, [loadActiveTab]);

  function onPreset(next: Preset) {
    setPreset(next);
    if (next === 'custom') return;
    const today = options?.today ?? new Date().toISOString().slice(0, 10);
    const range = presetDates(next, today);
    setFrom(range.from);
    setTo(range.to);
  }

  function onLogout() {
    window.localStorage.removeItem(TOKEN_KEY);
    window.location.href = '/portal';
  }

  if (!initialized || (token && !profile)) {
    return (
      <EliteLayout active="portal">
        <main className="lp-main-content portal-main">
          <section className="lp-container" style={{ paddingTop: 72 }}>
            <article className="portal-card portal-loading">Loading business intelligence...</article>
          </section>
        </main>
      </EliteLayout>
    );
  }

  if (!token || !profile) {
    return (
      <EliteLayout active="portal">
        <main className="lp-main-content portal-main">
          <section className="lp-container" style={{ paddingTop: 72 }}>
            <article className="portal-card">
              <h2>Authentication required</h2>
              <Link href="/portal" className="portal-primary-btn" style={{ display: 'inline-flex', width: 'fit-content' }}>
                Go to Portal Login
              </Link>
            </article>
          </section>
        </main>
      </EliteLayout>
    );
  }

  const activeSeg = customers?.rfmSegments.find((s) => s.segment === selectedSegment) ?? customers?.rfmSegments[0];

  return (
    <EliteLayout active="portal">
      <main className="lp-main-content portal-main is-authenticated">
        <section className="lp-container portal-auth-section">
          <PortalShell
            tourUserId={profile.id}
            tourPermissions={profile.permissions || []}
            tourIsAdmin={profile.role === 'ADMIN' || (profile.roles || []).some((r: { name: string }) => r.name === 'ADMIN')}
            active="bi"
            pageTitle="Business Intelligence"
            pageSubtitle="Net unit economics, customer cohorts & RFM, inventory capital efficiency, reseller scoring, and 30-day forecasting."
            email={profile.email}
            roleLabel={roleLabelFor(profile)}
            permissionCount={profile.permissions?.length || 0}
            canReadRbac={canReadRbacFor(profile)}
            onLogout={onLogout}
            onRefresh={() => void loadActiveTab()}
          >
            {!canOrders ? (
              <article className="portal-card">
                <h2 style={{ marginTop: 0 }}>Permission required</h2>
                <p className="portal-muted">Your role needs <code>order.read</code> to view Business Intelligence.</p>
              </article>
            ) : (
              <>
                {/* Global Period & Filter Bar */}
                <article className="portal-card" style={{ marginBottom: 16 }}>
                  <div className="bi-controls">
                    <div className="bi-presets" role="group" aria-label="Date presets">
                      {(
                        [
                          ['7d', 'Last 7 days'],
                          ['30d', 'Last 30 days'],
                          ['90d', 'Last 90 days'],
                          ['month', 'This month'],
                          ['ytd', 'Year to date'],
                          ['custom', 'Custom'],
                        ] as Array<[Preset, string]>
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          className={preset === key ? 'is-on' : ''}
                          onClick={() => onPreset(key)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div className="bi-filters">
                      <input
                        type="date"
                        value={from}
                        aria-label="From date"
                        onChange={(e) => {
                          setPreset('custom');
                          setFrom(e.target.value);
                        }}
                      />
                      <span>–</span>
                      <input
                        type="date"
                        value={to}
                        aria-label="To date"
                        onChange={(e) => {
                          setPreset('custom');
                          setTo(e.target.value);
                        }}
                      />
                      <select value={storeId} aria-label="Filter by store" onChange={(e) => setStoreId(e.target.value)}>
                        <option value="">All stores</option>
                        {(options?.stores ?? []).map((s) => (
                          <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                      </select>
                      <select value={channel} aria-label="Filter by channel" onChange={(e) => setChannel(e.target.value)}>
                        <option value="">All channels</option>
                        {(options?.channels ?? []).map((c) => (
                          <option key={c} value={c}>{c.replace('_', ' ')}</option>
                        ))}
                      </select>
                      <button type="button" className="portal-inline-btn" onClick={() => window.print()}>
                        Print / PDF
                      </button>
                    </div>
                  </div>
                </article>

                {/* Module Tabs */}
                <div className="bi-tabs" role="tablist">
                  <button type="button" role="tab" aria-selected={tab === 'executive'} className={tab === 'executive' ? 'is-on' : ''} onClick={() => setTab('executive')}>
                    Executive &amp; Net P&amp;L
                  </button>
                  {canCustomers ? (
                    <button type="button" role="tab" aria-selected={tab === 'customers'} className={tab === 'customers' ? 'is-on' : ''} onClick={() => setTab('customers')}>
                      Customers &amp; Cohorts
                    </button>
                  ) : null}
                  {canProducts ? (
                    <button type="button" role="tab" aria-selected={tab === 'merchandising'} className={tab === 'merchandising' ? 'is-on' : ''} onClick={() => setTab('merchandising')}>
                      Merchandising &amp; Stock
                    </button>
                  ) : null}
                  <button type="button" role="tab" aria-selected={tab === 'operations'} className={tab === 'operations' ? 'is-on' : ''} onClick={() => setTab('operations')}>
                    Channels &amp; Resellers
                  </button>
                  <button type="button" role="tab" aria-selected={tab === 'explorer'} className={tab === 'explorer' ? 'is-on' : ''} onClick={() => setTab('explorer')}>
                    Explorer &amp; Forecast
                  </button>
                </div>

                {loading ? <p className="portal-muted" style={{ marginBottom: 12 }}>Refreshing BI metrics…</p> : null}

                {/* ================================================================= */}
                {/* TAB 1: EXECUTIVE & NET P&L                                        */}
                {/* ================================================================= */}
                {tab === 'executive' && executive ? (
                  <>
                    {executive.anomalies.length > 0 ? (
                      <div className="bi-alerts">
                        {executive.anomalies.map((a) => (
                          <div key={a.id} className={`bi-alert is-${a.severity}`}>
                            <div>
                              <strong>{a.title}</strong>
                              <div className="portal-muted" style={{ marginTop: 2 }}>{a.detail}</div>
                            </div>
                            {a.metric ? <span className="bi-alert-badge">{a.metric}</span> : null}
                          </div>
                        ))}
                      </div>
                    ) : null}

                    <div className="bi-tiles">
                      <div className="bi-tile">
                        <span className="bi-tile-label">Confirmed Revenue</span>
                        <span className="bi-tile-value">{kes(executive.kpis.revenue.value)}</span>
                        <DeltaBadge pct={executive.kpis.revenue.changePct} />
                        <span className="bi-tile-sub">{executive.kpis.salesCount.value} sales · {executive.kpis.unitsSold.value} units</span>
                      </div>

                      <div className="bi-tile">
                        <span className="bi-tile-label">Average Order Value</span>
                        <span className="bi-tile-value">{kes(executive.kpis.aov.value)}</span>
                        <DeltaBadge pct={executive.kpis.aov.changePct} />
                        <span className="bi-tile-sub">Run rate: {kes(executive.pacing.dailyRunRate)}/day</span>
                      </div>

                      {executive.withFinancials && executive.kpis.grossProfit ? (
                        <div className="bi-tile">
                          <span className="bi-tile-label">Gross Profit</span>
                          <span className="bi-tile-value">{kes(executive.kpis.grossProfit.value)}</span>
                          <DeltaBadge pct={executive.kpis.grossProfit.changePct} />
                          <span className="bi-tile-sub">
                            {executive.kpis.grossProfit.marginPct !== null ? `${executive.kpis.grossProfit.marginPct}% margin` : '—'} · {executive.kpis.costCoveragePct}% costed
                          </span>
                        </div>
                      ) : (
                        <div className="bi-tile">
                          <span className="bi-tile-label">Collected on Sales</span>
                          <span className="bi-tile-value">{kes(executive.kpis.collectedOnSales.value)}</span>
                          <DeltaBadge pct={executive.kpis.collectedOnSales.changePct} />
                          <span className="bi-tile-sub">{kes(executive.kpis.outstandingOnSales.value)} outstanding</span>
                        </div>
                      )}

                      {executive.withFinancials && executive.kpis.netContribution ? (
                        <div className="bi-tile">
                          <span className="bi-tile-label">Net Contribution</span>
                          <span className="bi-tile-value">{kes(executive.kpis.netContribution.value)}</span>
                          <DeltaBadge pct={executive.kpis.netContribution.changePct} />
                          <span className="bi-tile-sub">
                            {executive.kpis.netContribution.marginPct !== null ? `${executive.kpis.netContribution.marginPct}% net` : '—'}
                            {executive.kpis.blendedRoas ? ` · ${executive.kpis.blendedRoas}x ROAS` : ''}
                          </span>
                        </div>
                      ) : (
                        <div className="bi-tile">
                          <span className="bi-tile-label">Cancellation Rate</span>
                          <span className="bi-tile-value">
                            {executive.kpis.cancellationRate.value !== null ? `${executive.kpis.cancellationRate.value}%` : '—'}
                          </span>
                          <span className="bi-tile-sub">
                            {executive.kpis.cancellationRate.prev !== null ? `Prior: ${executive.kpis.cancellationRate.prev}%` : 'No prior orders'}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="bi-grid-2">
                      <ChartFrame
                        title="Revenue Trend"
                        subtitle={`${executive.period.from} to ${executive.period.to} (${executive.period.grouping}ly). Pacing: ${kes(executive.pacing.projectedPeriodRevenue)} full-period projection.`}
                        table={{
                          headers: ['Period', 'Orders', 'Revenue', '7-pt Avg', ...(executive.withFinancials ? ['Gross Profit', 'Net'] : [])],
                          rows: executive.trend.map((t) => [
                            t.label,
                            t.orders,
                            kes(t.revenue),
                            kes(t.movingAvgRevenue),
                            ...(executive.withFinancials ? [kes(t.grossProfit), kes(t.netContribution)] : []),
                          ]),
                        }}
                      >
                        <TrendChart
                          data={executive.trend.map((t) => ({ label: t.label, value: t.revenue }))}
                          valueFormat={formatCompact}
                        />
                      </ChartFrame>

                      {executive.withFinancials ? (
                        <ChartFrame
                          title="Net Contribution Waterfall"
                          subtitle="From gross list value down to true net contribution after COGS, commissions, ads, opex, payroll & refunds."
                          table={{
                            headers: ['Step', 'Amount'],
                            rows: executive.waterfall.map((w) => [w.label, kes(w.amount)]),
                          }}
                        >
                          <WaterfallChart steps={executive.waterfall} />
                        </ChartFrame>
                      ) : (
                        <article className="portal-card">
                          <h3 style={{ marginTop: 0 }}>Financial Waterfall Restricted</h3>
                          <p className="portal-muted">
                            Cost of goods, expenses, payroll, and net contribution require <code>journal-entry.read</code> permission.
                          </p>
                        </article>
                      )}
                    </div>

                    {executive.withFinancials && executive.expenseBreakdown.length > 0 ? (
                      <div className="bi-grid-2">
                        <ChartFrame
                          title="Operating Expenses by Category"
                          subtitle="Recorded non-voided expenses in period."
                          table={{
                            headers: ['Category', 'Amount'],
                            rows: executive.expenseBreakdown.map((e) => [e.category.replace('_', ' '), kes(e.amount)]),
                          }}
                        >
                          <RankedBars
                            data={executive.expenseBreakdown.map((e) => ({
                              label: e.category.replace('_', ' '),
                              value: e.amount,
                            }))}
                            color="var(--chart-cat-3)"
                            valueFormat={formatCompact}
                          />
                        </ChartFrame>
                        <article className="portal-card">
                          <h3 style={{ marginTop: 0 }}>Cash &amp; Collections Snapshot</h3>
                          <p className="portal-muted">Money collected vs. still owed on confirmed sales in this window.</p>
                          <StackedBar
                            segments={[
                              { label: 'Collected', value: executive.kpis.collectedOnSales.value, color: 'var(--chart-good)' },
                              { label: 'Outstanding', value: executive.kpis.outstandingOnSales.value, color: 'var(--chart-warn)' },
                            ]}
                            valueFormat={formatCompact}
                          />
                        </article>
                      </div>
                    ) : null}
                  </>
                ) : null}

                {/* ================================================================= */}
                {/* TAB 2: CUSTOMERS & COHORTS                                        */}
                {/* ================================================================= */}
                {tab === 'customers' && customers ? (
                  <>
                    <div className="bi-tiles">
                      <div className="bi-tile">
                        <span className="bi-tile-label">Buyers In This Period</span>
                        <span className="bi-tile-value">{customers.summary.periodBuyers}</span>
                        <span className="bi-tile-sub">
                          {customers.summary.periodNewBuyers} new · {customers.summary.periodReturningBuyers} returning
                        </span>
                      </div>
                      <div className="bi-tile">
                        <span className="bi-tile-label">Recognised Retail Buyers</span>
                        <span className="bi-tile-value">{customers.summary.trackedBuyers}</span>
                        <span className="bi-tile-sub">{customers.summary.repeatBuyers} repeat buyers</span>
                      </div>
                      <div className="bi-tile">
                        <span className="bi-tile-label">Repeat Purchase Rate</span>
                        <span className="bi-tile-value">{customers.summary.overallRepeatRatePct}%</span>
                        <span className="bi-tile-sub">Buyers with 2+ orders, {customers.period.historyFrom} to {customers.period.asOf}</span>
                      </div>
                      <div className="bi-tile">
                        <span className="bi-tile-label">Average Lifetime Value</span>
                        <span className="bi-tile-value">{kes(customers.summary.avgLtv)}</span>
                        <span className="bi-tile-sub">Median spend: {kes(customers.summary.medianSpend)}</span>
                      </div>
                      <div className="bi-tile">
                        <span className="bi-tile-label">Median Days to 2nd Order</span>
                        <span className="bi-tile-value">
                          {customers.summary.medianDaysToSecondOrder !== null ? `${customers.summary.medianDaysToSecondOrder}d` : '—'}
                        </span>
                        <span className="bi-tile-sub">Best window for win-back reminders</span>
                      </div>
                    </div>

                    <article className="portal-card" style={{ marginBottom: 18 }}>
                      <div className="bi-card-head">
                        <div>
                          <h3>Monthly Acquisition Cohort Retention</h3>
                          <p className="portal-muted" style={{ margin: '4px 0 0' }}>
                            Percentage of buyers from each first-order month who came back in subsequent months.
                          </p>
                        </div>
                      </div>
                      <CohortHeatmap cohorts={customers.cohorts} />
                    </article>

                    <div className="bi-grid-2">
                      <ChartFrame
                        title="RFM Customer Segments"
                        subtitle="Revenue share across Champions, Loyal, Promising, At-Risk, Hibernating & One-Time buyers."
                        table={{
                          headers: ['Segment', 'Customers', 'Share', 'Revenue', 'Avg LTV', 'Avg Recency'],
                          rows: customers.rfmSegments.map((s) => [
                            s.segment,
                            s.customers,
                            `${s.customerSharePct}%`,
                            kes(s.revenue),
                            kes(s.avgLtv),
                            `${s.avgRecencyDays}d`,
                          ]),
                        }}
                      >
                        <StackedBar
                          segments={customers.rfmSegments.map((s, idx) => ({
                            label: `${s.segment} (${s.customers})`,
                            value: s.revenue,
                            color: CHART_CATEGORICAL[idx % CHART_CATEGORICAL.length],
                          }))}
                          valueFormat={formatCompact}
                        />
                      </ChartFrame>

                      <ChartFrame
                        title="Time to Second Order"
                        subtitle="How quickly repeat buyers place their second purchase."
                        table={{
                          headers: ['Window', 'Buyers', 'Share'],
                          rows: customers.timeToSecondOrder.map((t) => [t.label, t.count, `${t.sharePct}%`]),
                        }}
                      >
                        <BarChart
                          data={customers.timeToSecondOrder.map((t) => ({ label: t.label.replace(' days', 'd'), value: t.count }))}
                          valueFormat={(v) => String(Math.round(v))}
                        />
                      </ChartFrame>
                    </div>

                    <article className="portal-card" style={{ marginBottom: 18 }}>
                      <div className="bi-card-head">
                        <div>
                          <h3>RFM Segment Action List</h3>
                          <p className="portal-muted" style={{ margin: '4px 0 0' }}>
                            Inspect top buyers in any segment and message them directly on WhatsApp or export for campaigns.
                          </p>
                        </div>
                        <div className="bi-card-actions">
                          <select value={selectedSegment} onChange={(e) => setSelectedSegment(e.target.value)}>
                            {customers.rfmSegments.map((s) => (
                              <option key={s.segment} value={s.segment}>{s.segment} ({s.customers})</option>
                            ))}
                          </select>
                          {activeSeg ? (
                            <button
                              type="button"
                              className="portal-inline-btn"
                              onClick={() =>
                                downloadCsv(
                                  `rfm-${activeSeg.segment.toLowerCase()}.csv`,
                                  ['Name', 'Phone', 'Orders', 'Lifetime Spend', 'Last Order', 'Days Ago'],
                                  activeSeg.topMembers.map((m) => [m.name, m.phone, m.orders, m.spend, m.lastOrder, m.recencyDays]),
                                )
                              }
                            >
                              Export CSV
                            </button>
                          ) : null}
                        </div>
                      </div>
                      <div className="bi-table-scroll">
                        <table className="bi-table">
                          <thead>
                            <tr>
                              <th>Customer</th>
                              <th>Phone</th>
                              <th className="num">Orders</th>
                              <th className="num">Lifetime Spend</th>
                              <th>Last Order</th>
                              <th className="num">Days Ago</th>
                              <th>Action</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(activeSeg?.topMembers ?? []).map((m) => (
                              <tr key={m.key}>
                                <td>{m.name}</td>
                                <td>{m.phone ?? '—'}</td>
                                <td className="num">{m.orders}</td>
                                <td className="num">{kes(m.spend)}</td>
                                <td>{m.lastOrder}</td>
                                <td className="num">{m.recencyDays}d</td>
                                <td>
                                  {m.phone ? (
                                    <a
                                      href={`https://wa.me/${m.phone}?text=${encodeURIComponent(`Hi ${m.name.split(' ')[0]}, thanks for shopping with Drip Emporium! New arrivals are in — want to take a look?`)}`}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="portal-inline-btn"
                                    >
                                      WhatsApp
                                    </a>
                                  ) : '—'}
                                </td>
                              </tr>
                            ))}
                            {!activeSeg?.topMembers.length ? (
                              <tr><td colSpan={7} className="portal-muted">No buyers in this segment yet.</td></tr>
                            ) : null}
                          </tbody>
                        </table>
                      </div>
                    </article>

                    <article className="portal-card">
                      <div className="bi-card-head">
                        <div>
                          <h3>Acquisition Source LTV &amp; Blended CAC</h3>
                          <p className="portal-muted" style={{ margin: '4px 0 0' }}>
                            First-order traffic source connected to lifetime spend and recorded ad spend.
                          </p>
                        </div>
                      </div>
                      <div className="bi-table-scroll">
                        <table className="bi-table">
                          <thead>
                            <tr>
                              <th>First-Order Source</th>
                              <th className="num">Buyers</th>
                              <th className="num">Repeat %</th>
                              <th className="num">Total LTV</th>
                              <th className="num">Avg LTV</th>
                              <th className="num">Ad Spend</th>
                              <th className="num">Blended CAC</th>
                              <th className="num">LTV : CAC</th>
                            </tr>
                          </thead>
                          <tbody>
                            {customers.acquisition.map((a) => (
                              <tr key={a.source}>
                                <td>{a.source}</td>
                                <td className="num">{a.buyers}</td>
                                <td className="num">{a.repeatRatePct}%</td>
                                <td className="num">{kes(a.totalLtv)}</td>
                                <td className="num">{kes(a.avgLtv)}</td>
                                <td className="num">{a.adSpend > 0 ? kes(a.adSpend) : '—'}</td>
                                <td className="num">{kes(a.blendedCac)}</td>
                                <td className="num">{a.ltvToCac !== null ? `${a.ltvToCac}x` : '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </article>
                  </>
                ) : null}

                {/* ================================================================= */}
                {/* TAB 3: MERCHANDISING & STOCK                                      */}
                {/* ================================================================= */}
                {tab === 'merchandising' && merchandising ? (
                  <>
                    <div className="bi-tiles">
                      <div className="bi-tile">
                        <span className="bi-tile-label">Owned Inventory Units</span>
                        <span className="bi-tile-value">{merchandising.summary.totalInventoryUnits.toLocaleString('en-KE')}</span>
                        <span className="bi-tile-sub">Retail value: {kes(merchandising.summary.totalInventoryRetail)}</span>
                      </div>
                      <div className="bi-tile">
                        <span className="bi-tile-label">Inventory Capital (Cost)</span>
                        <span className="bi-tile-value">{kes(merchandising.summary.totalInventoryCost)}</span>
                        <span className="bi-tile-sub">
                          {merchandising.summary.overallGmroi !== null ? `GMROI: ${merchandising.summary.overallGmroi}x` : 'Cost restricted'}
                        </span>
                        {merchandising.summary.totalInventoryCost !== null && merchandising.summary.uncostedInventoryUnits > 0 ? (
                          <span className="bi-tile-sub">
                            Excludes {merchandising.summary.uncostedInventoryUnits.toLocaleString('en-KE')} units with no cost price
                            (retail {kes(merchandising.summary.uncostedInventoryRetail)})
                          </span>
                        ) : null}
                      </div>
                      <div className="bi-tile">
                        <span className="bi-tile-label">Broken-Size Products</span>
                        <span className="bi-tile-value">{merchandising.summary.brokenSizeCount}</span>
                        <span className="bi-tile-sub">In stock overall, ≥40% variants sold out</span>
                      </div>
                      <div className="bi-tile">
                        <span className="bi-tile-label">Tier A Pareto Share</span>
                        <span className="bi-tile-value">{merchandising.summary.abcAProfitSharePct}%</span>
                        <span className="bi-tile-sub">{merchandising.abcSummary.A.count} top SKUs drive Tier A revenue</span>
                      </div>
                    </div>

                    <div className="bi-grid-2">
                      <ChartFrame
                        title="Inventory Aging by Capital Locked"
                        subtitle="Time since last confirmed sale across currently owned units."
                        table={{
                          headers: ['Age Bucket', 'SKUs', 'Units', 'Retail Value', ...(merchandising.withFinancials ? ['Cost Value'] : [])],
                          rows: merchandising.agingBuckets.map((b) => [
                            b.bucket, b.skuCount, b.units, kes(b.retailValue), ...(merchandising.withFinancials ? [kes(b.costValue)] : []),
                          ]),
                        }}
                      >
                        <BarChart
                          data={merchandising.agingBuckets.map((b) => ({ label: b.bucket.replace(' days', 'd'), value: b.retailValue }))}
                          color="var(--chart-cat-2)"
                          valueFormat={formatCompact}
                        />
                      </ChartFrame>

                      <ChartFrame
                        title="Category Performance"
                        subtitle="Revenue and active stock value by product category."
                        table={{
                          headers: ['Category', 'Units', 'Revenue', ...(merchandising.withFinancials ? ['Margin %'] : []), 'Stock Retail'],
                          rows: merchandising.categories.map((c) => [
                            c.category, c.units, kes(c.revenue), ...(merchandising.withFinancials ? [c.marginPct !== null ? `${c.marginPct}%` : '—'] : []), kes(c.stockRetail),
                          ]),
                        }}
                      >
                        <RankedBars
                          data={merchandising.categories.slice(0, 8).map((c) => ({
                            label: c.category,
                            value: c.revenue,
                            sublabel: `${c.units} units · stock ${kes(c.stockRetail)}`,
                          }))}
                          valueFormat={formatCompact}
                        />
                      </ChartFrame>
                    </div>

                    <article className="portal-card" style={{ marginBottom: 18 }}>
                      <div className="bi-card-head">
                        <div>
                          <h3>Broken-Size (&ldquo;Phantom Stock&rdquo;) Detector</h3>
                          <p className="portal-muted" style={{ margin: '4px 0 0' }}>
                            Products with leftover edge sizes but high demand and ≥40% of variants out of stock.
                          </p>
                        </div>
                      </div>
                      <div className="bi-table-scroll">
                        <table className="bi-table">
                          <thead>
                            <tr>
                              <th>Product</th>
                              <th className="num">Out / Total Sizes</th>
                              <th className="num">Units Left</th>
                              <th>Missing Sizes</th>
                              <th className="num">Views</th>
                              <th className="num">WhatsApp Taps</th>
                              <th className="num">Sold in Period</th>
                            </tr>
                          </thead>
                          <tbody>
                            {merchandising.brokenSizes.map((b) => (
                              <tr key={b.productId}>
                                <td>
                                  <Link href={`/portal/catalogue/${b.productId}`}>{b.name}</Link>
                                </td>
                                <td className="num">{b.outVariants} / {b.totalVariants}</td>
                                <td className="num">{b.unitsRemaining}</td>
                                <td>{b.outSizes.join(', ')}</td>
                                <td className="num">{b.views}</td>
                                <td className="num">{b.whatsappTaps}</td>
                                <td className="num">{b.periodUnitsSold}</td>
                              </tr>
                            ))}
                            {!merchandising.brokenSizes.length ? (
                              <tr><td colSpan={7} className="portal-muted">No broken-size bottlenecks detected in this window.</td></tr>
                            ) : null}
                          </tbody>
                        </table>
                      </div>
                    </article>

                    <div className="bi-grid-2">
                      <article className="portal-card">
                        <div className="bi-card-head">
                          <div>
                            <h3>ABC Pareto Ranking &amp; GMROI</h3>
                            <p className="portal-muted" style={{ margin: '4px 0 0' }}>
                              A = top 80% revenue · B = next 15% · C = bottom 5%.
                            </p>
                          </div>
                          <button
                            type="button"
                            className="portal-inline-btn"
                            onClick={() =>
                              downloadCsv(
                                `abc-products-${merchandising.period.from}-${merchandising.period.to}.csv`,
                                ['Tier', 'Product', 'Category', 'Brand', 'Units', 'Revenue', 'Share %', 'On Hand', 'GMROI'],
                                merchandising.abcProducts.map((p) => [
                                  p.tier, p.name, p.categoryName, p.brand, p.units, p.revenue, p.revenueSharePct, p.onHandUnits, p.gmroi,
                                ]),
                              )
                            }
                          >
                            Export CSV
                          </button>
                        </div>
                        <div className="bi-table-scroll">
                          <table className="bi-table">
                            <thead>
                              <tr>
                                <th>Tier</th>
                                <th>Product</th>
                                <th className="num">Units</th>
                                <th className="num">Revenue</th>
                                <th className="num">Share</th>
                                {merchandising.withFinancials ? <th className="num">GMROI</th> : null}
                              </tr>
                            </thead>
                            <tbody>
                              {merchandising.abcProducts.slice(0, 20).map((p) => (
                                <tr key={p.productId}>
                                  <td><span className={`bi-pill is-${p.tier}`}>{p.tier}</span></td>
                                  <td>{p.name}</td>
                                  <td className="num">{p.units}</td>
                                  <td className="num">{kes(p.revenue)}</td>
                                  <td className="num">{p.revenueSharePct}%</td>
                                  {merchandising.withFinancials ? <td className="num">{p.gmroi !== null ? `${p.gmroi}x` : '—'}</td> : null}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </article>

                      <article className="portal-card">
                        <div className="bi-card-head">
                          <div>
                            <h3>Basket Affinity (Bought Together)</h3>
                            <p className="portal-muted" style={{ margin: '4px 0 0' }}>
                              Product pairs appearing together in multi-item orders.
                            </p>
                          </div>
                        </div>
                        <div className="bi-table-scroll">
                          <table className="bi-table">
                            <thead>
                              <tr>
                                <th>Pair</th>
                                <th className="num">Co-Orders</th>
                                <th className="num">Combined Rev</th>
                              </tr>
                            </thead>
                            <tbody>
                              {merchandising.basketPairs.map((pair, idx) => (
                                <tr key={idx}>
                                  <td>{pair.aName} + {pair.bName}</td>
                                  <td className="num">{pair.orders}</td>
                                  <td className="num">{kes(pair.combinedRevenue)}</td>
                                </tr>
                              ))}
                              {!merchandising.basketPairs.length ? (
                                <tr><td colSpan={3} className="portal-muted">No multi-product orders in this window yet.</td></tr>
                              ) : null}
                            </tbody>
                          </table>
                        </div>
                      </article>
                    </div>
                  </>
                ) : null}

                {/* ================================================================= */}
                {/* TAB 4: CHANNELS & RESELLERS                                       */}
                {/* ================================================================= */}
                {tab === 'operations' && operations ? (
                  <>
                    <article className="portal-card" style={{ marginBottom: 18 }}>
                      <div className="bi-card-head">
                        <div>
                          <h3>Channel Unit Economics</h3>
                          <p className="portal-muted" style={{ margin: '4px 0 0' }}>
                            Compare order conversion, cancellation rate, discounting, margin, and payment collection speed across channels.
                          </p>
                        </div>
                      </div>
                      <div className="bi-table-scroll">
                        <table className="bi-table">
                          <thead>
                            <tr>
                              <th>Channel</th>
                              <th className="num">Placed</th>
                              <th className="num">Confirmed</th>
                              <th className="num">Cancel %</th>
                              <th className="num">Revenue</th>
                              <th className="num">AOV</th>
                              <th className="num">Discount %</th>
                              {operations.withFinancials ? <th className="num">Margin %</th> : null}
                              <th className="num">Collected %</th>
                              <th className="num">Median Pay Lag</th>
                            </tr>
                          </thead>
                          <tbody>
                            {operations.channels.map((c) => (
                              <tr key={c.channel}>
                                <td><strong>{c.channel.replace('_', ' ')}</strong></td>
                                <td className="num">{c.placed}</td>
                                <td className="num">{c.sales}</td>
                                <td className="num">{c.cancellationRatePct}%</td>
                                <td className="num">{kes(c.revenue)}</td>
                                <td className="num">{kes(c.aov)}</td>
                                <td className="num">{c.discountRatePct}%</td>
                                {operations.withFinancials ? <td className="num">{c.grossMarginPct !== null ? `${c.grossMarginPct}%` : '—'}</td> : null}
                                <td className="num">{c.collectionPct}%</td>
                                <td className="num">{c.medianLagHours !== null ? `${c.medianLagHours}h` : '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </article>

                    <div className="bi-grid-2">
                      <ChartFrame
                        title="Pending Order Aging"
                        subtitle="Value sitting in unpaid PENDING orders by age."
                        table={{
                          headers: ['Age', 'Orders', 'Value'],
                          rows: operations.unpaidAging.map((u) => [u.bucket, u.count, kes(u.value)]),
                        }}
                      >
                        <BarChart
                          data={operations.unpaidAging.map((u) => ({ label: u.bucket.replace(' hours', 'h').replace(' days', 'd'), value: u.value }))}
                          color="var(--chart-warn)"
                          valueFormat={formatCompact}
                        />
                      </ChartFrame>

                      <ChartFrame
                        title="Payment Collection Speed"
                        subtitle="How quickly confirmed orders received their first payment."
                        table={{
                          headers: ['Window', 'Orders', 'Share'],
                          rows: operations.paymentSpeed.map((p) => [p.label, p.count, `${p.sharePct}%`]),
                        }}
                      >
                        <RankedBars
                          data={operations.paymentSpeed.map((p) => ({
                            label: p.label,
                            value: p.count,
                            sublabel: `${p.sharePct}% of paid orders`,
                          }))}
                          color="var(--chart-cat-4)"
                          valueFormat={(v) => `${Math.round(v)}`}
                        />
                      </ChartFrame>
                    </div>

                    {operations.withConsignments ? (
                      <article className="portal-card">
                        <div className="bi-card-head">
                          <div>
                            <h3>Reseller &amp; Consignment Scorecard</h3>
                            <p className="portal-muted" style={{ margin: '4px 0 0' }}>
                              Reliability score (0–100) weighted by sell-through, payment collection, and overdue pickups.
                            </p>
                          </div>
                          <button
                            type="button"
                            className="portal-inline-btn"
                            onClick={() =>
                              downloadCsv(
                                `reseller-scorecard-${operations.period.from}.csv`,
                                ['Reseller', 'Score', 'Pickups', 'Overdue', 'Units Out', 'Sold', 'Sell-Through %', 'Sold Value', 'Paid', 'Owed', 'Avg Settle Days'],
                                operations.resellers.map((r) => [
                                  r.resellerName, r.score, r.pickups, r.overduePickups, r.unitsOut, r.unitsSold,
                                  r.sellThroughPct, r.soldValue, r.amountPaid, r.balanceOwed, r.avgSettleDays,
                                ]),
                              )
                            }
                          >
                            Export CSV
                          </button>
                        </div>
                        <div className="bi-table-scroll">
                          <table className="bi-table">
                            <thead>
                              <tr>
                                <th>Reseller</th>
                                <th className="num">Score</th>
                                <th className="num">Pickups (Overdue)</th>
                                <th className="num">Sell-Through</th>
                                <th className="num">Sold Value</th>
                                <th className="num">Collected</th>
                                <th className="num">Balance Owed</th>
                                <th className="num">Avg Settle</th>
                              </tr>
                            </thead>
                            <tbody>
                              {operations.resellers.map((r) => (
                                <tr key={r.resellerId}>
                                  <td>
                                    <Link href={`/portal/resellers/${r.resellerId}`}>{r.resellerName}</Link>
                                  </td>
                                  <td className="num">
                                    <span className={`bi-pill ${r.score >= 75 ? 'is-good' : r.score >= 50 ? 'is-warn' : 'is-bad'}`}>
                                      {r.score}
                                    </span>
                                  </td>
                                  <td className="num">{r.pickups} ({r.overduePickups})</td>
                                  <td className="num">{r.sellThroughPct}% ({r.unitsSold}/{r.unitsOut})</td>
                                  <td className="num">{kes(r.soldValue)}</td>
                                  <td className="num">{kes(r.amountPaid)}</td>
                                  <td className="num">{kes(r.balanceOwed)}</td>
                                  <td className="num">{r.avgSettleDays !== null ? `${r.avgSettleDays}d` : '—'}</td>
                                </tr>
                              ))}
                              {!operations.resellers.length ? (
                                <tr><td colSpan={8} className="portal-muted">No consignments issued in this period.</td></tr>
                              ) : null}
                            </tbody>
                          </table>
                        </div>
                      </article>
                    ) : null}
                  </>
                ) : null}

                {/* ================================================================= */}
                {/* TAB 5: EXPLORER & FORECAST                                        */}
                {/* ================================================================= */}
                {tab === 'explorer' ? (
                  <>
                    <article className="portal-card" style={{ marginBottom: 18 }}>
                      <div className="bi-card-head">
                        <div>
                          <h3>Self-Serve Slice &amp; Dice Explorer</h3>
                          <p className="portal-muted" style={{ margin: '4px 0 0' }}>
                            Pivot any metric by any operational dimension and compare against the prior period.
                          </p>
                        </div>
                        <div className="bi-card-actions">
                          <select value={expMetric} aria-label="Metric" onChange={(e) => setExpMetric(e.target.value)}>
                            <option value="revenue">Revenue</option>
                            {canFinancials ? <option value="grossProfit">Gross Profit</option> : null}
                            <option value="orders">Confirmed Orders</option>
                            <option value="units">Units Sold</option>
                            <option value="aov">Average Order Value</option>
                            <option value="discounts">Discounts Given</option>
                            <option value="unpaid">Unpaid Value</option>
                          </select>
                          <span>by</span>
                          <select value={expDimension} aria-label="Dimension" onChange={(e) => setExpDimension(e.target.value)}>
                            <option value="channel">Channel</option>
                            <option value="store">Store</option>
                            <option value="line">Product Line</option>
                            <option value="category">Category</option>
                            <option value="brand">Brand</option>
                            <option value="priceTier">Price Tier</option>
                            <option value="paymentMethod">Payment Method</option>
                            <option value="source">Traffic Source</option>
                            <option value="staff">Staff / Keyed By</option>
                            <option value="day">Day</option>
                            <option value="week">Week</option>
                            <option value="month">Month</option>
                          </select>
                          {explorer ? (
                            <button
                              type="button"
                              className="portal-inline-btn"
                              onClick={() =>
                                downloadCsv(
                                  `bi-explorer-${explorer.metric}-by-${explorer.dimension}.csv`,
                                  ['Segment', 'Value', 'Prior Value', 'Change %', 'Share %', 'Orders', 'Units'],
                                  explorer.rows.map((r) => [r.label, r.value, r.prevValue, r.changePct, r.sharePct, r.orders, r.units]),
                                )
                              }
                            >
                              Export CSV
                            </button>
                          ) : null}
                        </div>
                      </div>

                      {explorer ? (
                        <div className="bi-grid-2">
                          <div>
                            <RankedBars
                              data={explorer.rows.slice(0, 12).map((r) => ({
                                label: r.label,
                                value: r.value,
                                sublabel: `${r.sharePct}% share · ${r.orders} orders`,
                              }))}
                              valueFormat={(v) =>
                                expMetric === 'orders' || expMetric === 'units'
                                  ? String(Math.round(v))
                                  : formatCompact(v)
                              }
                            />
                          </div>
                          <div className="bi-table-scroll">
                            <table className="bi-table">
                              <thead>
                                <tr>
                                  <th>Segment</th>
                                  <th className="num">Value</th>
                                  <th className="num">Prior</th>
                                  <th className="num">Delta</th>
                                  <th className="num">Share</th>
                                </tr>
                              </thead>
                              <tbody>
                                {explorer.rows.map((r) => (
                                  <tr key={r.key}>
                                    <td>{r.label}</td>
                                    <td className="num">
                                      {expMetric === 'orders' || expMetric === 'units' ? r.value : kes(r.value)}
                                    </td>
                                    <td className="num">
                                      {expMetric === 'orders' || expMetric === 'units' ? r.prevValue : kes(r.prevValue)}
                                    </td>
                                    <td className="num">
                                      {r.changePct === null ? '—' : `${r.changePct > 0 ? '+' : ''}${Math.round(r.changePct * 10) / 10}%`}
                                    </td>
                                    <td className="num">{r.sharePct}%</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      ) : null}
                    </article>

                    {forecast ? (
                      <>
                        <div className="bi-grid-2">
                          <ChartFrame
                            title="30-Day Revenue Forecast"
                            subtitle={`Trailing ${forecast.trailingDays}-day seasonality & trend (${forecast.trendPct > 0 ? '+' : ''}${forecast.trendPct}% momentum). Projected next 30 days: ${kes(forecast.projectedTotal)} (${kes(forecast.avgDailyRevenue)}/day base).`}
                            legend={[
                              { label: 'Actual (last 28d)', color: 'var(--chart-cat-1)' },
                              { label: 'Projected (next 30d)', color: 'var(--chart-cat-2)' },
                            ]}
                            table={{
                              headers: ['Date', 'Projected', 'Low', 'High'],
                              rows: forecast.forecast.map((f) => [f.date, kes(f.projected), kes(f.low), kes(f.high)]),
                            }}
                          >
                            <ForecastTrendChart history={forecast.history} forecast={forecast.forecast} />
                          </ChartFrame>

                          <article className="portal-card">
                            <div className="bi-card-head">
                              <div>
                                <h3>30-Day Reorder Planner</h3>
                                <p className="portal-muted" style={{ margin: '4px 0 0' }}>
                                  SKUs with &lt; 35 days of stock cover at current velocity.
                                </p>
                              </div>
                            </div>
                            <div className="bi-table-scroll">
                              <table className="bi-table">
                                <thead>
                                  <tr>
                                    <th>Product</th>
                                    <th className="num">Sellable</th>
                                    <th className="num">Vel/day</th>
                                    <th className="num">Cover</th>
                                    <th className="num">Reorder</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {forecast.reorderPlan.slice(0, 12).map((r) => (
                                    <tr key={r.productId}>
                                      <td><Link href={`/portal/catalogue/${r.productId}`}>{r.name}</Link></td>
                                      <td className="num">{r.sellable}</td>
                                      <td className="num">{r.dailyVelocity}</td>
                                      <td className="num">
                                        <span className={`bi-pill ${r.daysCover <= 7 ? 'is-bad' : 'is-warn'}`}>
                                          {r.daysCover}d
                                        </span>
                                      </td>
                                      <td className="num">+{r.suggestedReorder}</td>
                                    </tr>
                                  ))}
                                  {!forecast.reorderPlan.length ? (
                                    <tr><td colSpan={5} className="portal-muted">No immediate stockout risks in the next 35 days.</td></tr>
                                  ) : null}
                                </tbody>
                              </table>
                            </div>
                          </article>
                        </div>
                      </>
                    ) : null}
                  </>
                ) : null}
              </>
            )}
          </PortalShell>
        </section>
      </main>
    </EliteLayout>
  );
}
