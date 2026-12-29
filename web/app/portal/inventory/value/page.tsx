"use client";

/**
 * What the stock in each shop is worth, today or at the end of any earlier day.
 *
 * Valued at each variant's current cost, the only basis the data allows for stock received before Dec 2026 (see the
 * basis note the API returns). Stock with no cost is counted apart and listed, never valued at zero.
 */

import { useEffect, useState } from 'react';
import { apiRequest, formatMoney } from '../../accounting/lib';
import { useErrorState } from '../../components/notifications';
import { StockShell, useStockAuth } from '../stock-shell';

type StoreValue = {
  id: string; code: string; name: string; units: number; valueAtCost: number; valueAtRetail: number;
  unitsWithoutCost: number; variantsWithoutCost: number; retailWithoutCost: number;
  onConsignmentUnits: number; onConsignmentAtCost: number;
};
type ValueReport = {
  asOf: string;
  basis: { method: string; label: string; explanation: string; unitCostRecordedFrom: string | null };
  stores: StoreValue[];
  totals: Omit<StoreValue, 'id' | 'code' | 'name'>;
  byCategory: { category: string; units: number; valueAtCost: number; valueAtRetail: number }[];
  withoutCost: { inStock: number; activeVariants: number; items: { variantId: string; sku: string; product: string; size: string; quantity: number; priceKes: number }[] };
};

const kes = (n: number) => formatMoney(Math.round(n)).replace(/\.00$/, '');

export default function StockValuePage() {
  const auth = useStockAuth();
  const { token } = auth;
  const [asOf, setAsOf] = useState('');
  const [report, setReport] = useState<ValueReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useErrorState();

  useEffect(() => {
    if (!token || auth.state !== 'ready') return;
    setLoading(true);
    apiRequest<ValueReport>(`/inventory/value${asOf ? `?asOf=${asOf}` : ''}`, { method: 'GET' }, token)
      .then(setReport)
      .catch(setErrorMessage)
      .finally(() => setLoading(false));
  }, [token, auth.state, auth.refreshKey, asOf, setErrorMessage]);

  const t = report?.totals;
  return (
    <StockShell auth={auth} title="Stock value" subtitle="What the stock in each shop is worth.">
      {errorMessage ? <article className="portal-card portal-error">{errorMessage}</article> : null}
      <article className="portal-card stk-form">
        <div className="stk-seg" role="group" aria-label="When">
          <button type="button" className={!asOf ? 'is-on' : ''} onClick={() => setAsOf('')}>Now</button>
          <label className={asOf ? 'is-on' : ''}>
            <span>At end of</span>
            <input type="date" value={asOf} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setAsOf(e.target.value)} />
          </label>
        </div>
        {loading && !report ? <p className="portal-muted">Working it out…</p> : null}
        {t ? (
          <div className="stk-kpis" aria-busy={loading}>
            <div><small>At cost</small><strong>{kes(t.valueAtCost)}</strong><span>{t.units.toLocaleString()} pairs on the shelf</span></div>
            <div><small>At retail</small><strong>{kes(t.valueAtRetail)}</strong><span>marked prices</span></div>
            <div><small>With resellers</small><strong>{kes(t.onConsignmentAtCost)}</strong><span>{t.onConsignmentUnits} pairs on consignment, at cost</span></div>
            <div className={t.unitsWithoutCost ? 'is-warn' : ''}>
              <small>No cost recorded</small>
              <strong>{t.variantsWithoutCost} {t.variantsWithoutCost === 1 ? "variant" : "variants"}</strong>
              <span>{t.unitsWithoutCost} pairs, {kes(t.retailWithoutCost)} at retail, left out of the cost total</span>
            </div>
          </div>
        ) : null}
      </article>

      {report ? (
        <>
          <article className="portal-card">
            <h3 style={{ marginTop: 0 }}>By shop</h3>
            <ul className="stk-log">
              {report.stores.map((s) => (
                <li key={s.id}>
                  <div><strong>{s.name}</strong><small>{s.units} pairs · {kes(s.valueAtRetail)} at retail</small></div>
                  <span>{kes(s.valueAtCost)}<small>at cost</small></span>
                </li>
              ))}
            </ul>
          </article>

          <article className="portal-card">
            <h3 style={{ marginTop: 0 }}>Cost basis: {report.basis.label}</h3>
            <p className="portal-muted" style={{ margin: 0 }}>{report.basis.explanation}</p>
            <p className="portal-muted">
              {report.withoutCost.activeVariants} active variants have no cost at all; {report.withoutCost.inStock} of them are in stock.
            </p>
          </article>

          {report.byCategory.length ? (
            <article className="portal-card">
              <h3 style={{ marginTop: 0 }}>By category</h3>
              <ul className="stk-log">
                {report.byCategory.map((c) => (
                  <li key={c.category}>
                    <div><strong>{c.category}</strong><small>{c.units} pairs · {kes(c.valueAtRetail)} at retail</small></div>
                    <span>{kes(c.valueAtCost)}<small>at cost</small></span>
                  </li>
                ))}
              </ul>
            </article>
          ) : null}

          {report.withoutCost.items.length ? (
            <article className="portal-card">
              <h3 style={{ marginTop: 0 }}>In stock with no cost</h3>
              <ul className="stk-log">
                {report.withoutCost.items.map((i) => (
                  <li key={i.variantId}>
                    <div><strong>{i.product} · {i.size}</strong><small>{i.sku}</small></div>
                    <span>{i.quantity}<small>pairs</small></span>
                  </li>
                ))}
              </ul>
            </article>
          ) : null}
        </>
      ) : null}
    </StockShell>
  );
}
