"use client";

/**
 * Specialized SVG charts for the Business Intelligence workspace.
 * Built with the exact same zero-dependency SVG philosophy and --chart-* tokens
 * as ../analytics/charts.tsx.
 */

import { useId } from 'react';
import { formatCompact } from '../analytics/charts';

export type WaterfallStep = {
  key: string;
  label: string;
  amount: number;
  kind: 'total' | 'subtotal' | 'deduction';
};

export function WaterfallChart({
  steps,
  formatValue = (n) => `KES ${Math.round(n).toLocaleString('en-KE')}`,
}: {
  steps: WaterfallStep[];
  formatValue?: (n: number) => string;
}) {
  if (!steps.length) return <p className="chart-empty">No financial steps for this period.</p>;

  const scaleMax = Math.max(
    ...steps.map((s) => Math.abs(s.amount)),
    1,
  );

  // Track running balance so deductions step down visually from gross revenue.
  let running = 0;
  const bars = steps.map((s) => {
    if (s.kind === 'total' || s.kind === 'subtotal') {
      running = s.amount;
      const start = Math.min(0, s.amount);
      const width = Math.abs(s.amount);
      return { ...s, start, width };
    }
    const prev = running;
    running = running + s.amount;
    const start = Math.max(0, Math.min(prev, running));
    const width = Math.abs(s.amount);
    return { ...s, start, width };
  });

  return (
    <div className="bi-waterfall">
      {bars.map((b) => {
        const leftPct = Math.max(0, Math.min(100, (b.start / scaleMax) * 100));
        const widthPct = Math.max(b.width > 0 ? 1.5 : 0, Math.min(100 - leftPct, (b.width / scaleMax) * 100));
        const color =
          b.kind === 'deduction'
            ? 'var(--chart-warn)'
            : b.amount < 0
              ? 'var(--chart-bad)'
              : b.kind === 'total'
                ? 'var(--chart-cat-1)'
                : 'var(--chart-cat-4)';
        return (
          <div
            key={b.key}
            className={`bi-wf-row is-${b.kind}`}
            title={`${b.label}: ${formatValue(b.amount)}`}
          >
            <span className="bi-wf-label">{b.label}</span>
            <div className="bi-wf-track">
              <div
                className="bi-wf-bar"
                style={{ left: `${leftPct}%`, width: `${widthPct}%`, background: color }}
              />
            </div>
            <span
              className="bi-wf-val"
              style={{ color: b.kind === 'deduction' ? '#92400e' : b.amount < 0 ? '#a4161a' : '#1a1c1c' }}
            >
              {formatValue(b.amount)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function ForecastTrendChart({
  history,
  forecast,
  height = 220,
}: {
  history: Array<{ date: string; revenue: number }>;
  forecast: Array<{ date: string; projected: number; low: number; high: number }>;
  height?: number;
}) {
  const gradId = useId().replace(/:/g, '');
  const totalPoints = history.length + forecast.length;
  if (totalPoints < 2) return <p className="chart-empty">Not enough history to forecast.</p>;

  const allValues = [
    ...history.map((h) => h.revenue),
    ...forecast.map((f) => f.high),
  ];
  const max = Math.max(...allValues, 1);
  const W = 100;
  const H = 100;
  const step = W / (totalPoints - 1);
  const yOf = (v: number) => H - (v / max) * (H - 12);

  const histPts = history.map((h, i) => ({ x: i * step, y: yOf(h.revenue), label: h.date, value: h.revenue }));
  const lastHist = histPts[histPts.length - 1];
  const fcPts = forecast.map((f, idx) => {
    const i = history.length + idx;
    return {
      x: i * step,
      y: yOf(f.projected),
      yLow: yOf(f.low),
      yHigh: yOf(f.high),
      label: f.date,
      value: f.projected,
    };
  });

  const histLine = histPts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
  const fcLine = [lastHist, ...fcPts].map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
  const bandPoly =
    fcPts.length > 0
      ? [
          ...fcPts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.yHigh}`),
          ...[...fcPts].reverse().map((p) => `L ${p.x} ${p.yLow}`),
          'Z',
        ].join(' ')
      : '';

  const splitX = lastHist ? lastHist.x : 0;
  const combinedLabels = [...history.map((h) => h.date), ...forecast.map((f) => f.date)];
  const stride = Math.max(1, Math.ceil(combinedLabels.length / 8));

  return (
    <div className="chart-trend" style={{ height }}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-hidden>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--chart-cat-1)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--chart-cat-1)" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((g) => (
          <line key={g} x1="0" y1={H * g} x2={W} y2={H * g} className="chart-grid-line" />
        ))}
        <line
          x1={splitX}
          y1="0"
          x2={splitX}
          y2={H}
          stroke="var(--chart-ink-soft)"
          strokeWidth="1"
          strokeDasharray="3 3"
          vectorEffect="non-scaling-stroke"
        />
        {histPts.length > 1 ? (
          <path
            d={`${histLine} L ${histPts[histPts.length - 1].x} ${H} L ${histPts[0].x} ${H} Z`}
            fill={`url(#${gradId})`}
          />
        ) : null}
        {bandPoly ? <path d={bandPoly} fill="var(--chart-cat-2)" fillOpacity="0.18" /> : null}
        <path
          d={histLine}
          fill="none"
          stroke="var(--chart-cat-1)"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
        <path
          d={fcLine}
          fill="none"
          stroke="var(--chart-cat-2)"
          strokeWidth="2"
          strokeDasharray="5 3"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="chart-trend-points">
        {histPts.map((p) => (
          <div
            key={`h-${p.label}`}
            className="chart-trend-point"
            style={{ left: `${p.x}%`, top: `${p.y}%`, background: 'var(--chart-cat-1)' }}
            title={`Actual ${p.label}: KES ${formatCompact(p.value)}`}
          />
        ))}
        {fcPts.map((p) => (
          <div
            key={`f-${p.label}`}
            className="chart-trend-point"
            style={{ left: `${p.x}%`, top: `${p.y}%`, background: 'var(--chart-cat-2)' }}
            title={`Projected ${p.label}: KES ${formatCompact(p.value)}`}
          />
        ))}
      </div>
      <div className="chart-trend-axis">
        {combinedLabels.map((d, i) => (
          <span key={d}>{i % stride === 0 || i === combinedLabels.length - 1 ? d.slice(5) : ''}</span>
        ))}
      </div>
    </div>
  );
}

export function CohortHeatmap({
  cohorts,
}: {
  cohorts: Array<{
    cohortMonth: string;
    cohortSize: number;
    avgLtv: number;
    periods: Array<{ monthOffset: number; activeBuyers: number; retentionPct: number }>;
  }>;
}) {
  if (!cohorts.length) return <p className="chart-empty">No repeat-buyer cohort data yet.</p>;
  const maxCols = Math.max(...cohorts.map((c) => c.periods.length), 1);

  const cellStyle = (pct: number, offset: number) => {
    if (offset === 0) return { background: '#eef0f0', color: '#1a1c1c' };
    if (pct >= 30) return { background: 'var(--chart-seq-4)', color: '#fff' };
    if (pct >= 18) return { background: 'var(--chart-seq-3)', color: '#fff' };
    if (pct >= 8) return { background: 'var(--chart-seq-2)', color: '#1a1c1c' };
    if (pct > 0) return { background: 'var(--chart-seq-1)', color: '#1a1c1c' };
    return { background: '#f8f9fa', color: '#8b8f8f' };
  };

  return (
    <div className="bi-table-scroll">
      <table className="bi-cohort-table">
        <thead>
          <tr>
            <th>Cohort</th>
            <th>Buyers</th>
            <th>Avg LTV</th>
            {Array.from({ length: maxCols }, (_, i) => (
              <th key={i}>{i === 0 ? 'M0' : `M+${i}`}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cohorts.map((c) => (
            <tr key={c.cohortMonth}>
              <td>{c.cohortMonth}</td>
              <td>{c.cohortSize}</td>
              <td>KES {Math.round(c.avgLtv).toLocaleString('en-KE')}</td>
              {Array.from({ length: maxCols }, (_, i) => {
                const cell = c.periods.find((p) => p.monthOffset === i);
                if (!cell) return <td key={i} className="portal-muted">—</td>;
                return (
                  <td key={i}>
                    <div
                      className="bi-cohort-cell"
                      style={{ ...cellStyle(cell.retentionPct, i), padding: '4px 6px' }}
                      title={`${cell.activeBuyers} of ${c.cohortSize} active (${cell.retentionPct}%)`}
                    >
                      {cell.retentionPct}%
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
