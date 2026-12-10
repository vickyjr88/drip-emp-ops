"use client";

/** The voucher codes: what each has been used on, and the switches to stop one or stop announcing it. */

import { useCallback, useEffect, useState } from 'react';
import { useErrorState, useFeedbackState } from '../components/notifications';
import { apiRequest, formatMoney } from '../accounting/lib';
import { voucherEndDay } from '../../lib/voucher';

type Row = {
  id: string; code: string; name: string; amountKes: number; endsAt: string; isActive: boolean; showOnSite: boolean; isLive: boolean;
  orders: number; unpaidOrders: number; given: number;
};

export function VouchersCard({ token, canUpdate }: { token: string; canUpdate: boolean }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [, setErrorMessage] = useErrorState();
  const [, setFeedback] = useFeedbackState();

  const load = useCallback(() => apiRequest<Row[]>('/vouchers', { method: 'GET' }, token).then(setRows).catch(setErrorMessage), [token, setErrorMessage]);
  useEffect(() => { void load(); }, [load]);

  async function change(row: Row, changes: { isActive?: boolean; showOnSite?: boolean }, said: string) {
    setBusy(true);
    try {
      await apiRequest(`/vouchers/${row.id}`, { method: 'PATCH', body: JSON.stringify(changes) }, token);
      setFeedback(said);
      await load();
    } catch (error) {
      setErrorMessage(error);
    } finally {
      setBusy(false);
    }
  }

  if (!rows.length) return null;
  return (
    <article className="portal-card" style={{ marginBottom: 20 }}>
      <h2 style={{ marginTop: 0 }}>Voucher codes</h2>
      <div className="portal-list-stack">
        {rows.map((row) => (
          <div key={row.id} className="portal-list-row">
            <div>
              <strong>{row.code}</strong><span className="portal-muted"> · {row.name}</span>
              <p className="portal-muted" style={{ margin: '2px 0 0' }}>
                {formatMoney(row.amountKes)} off an order · until {voucherEndDay(row.endsAt)}
              </p>
              <p className="portal-muted" style={{ margin: '2px 0 0' }}>
                Used on {row.orders} order{row.orders === 1 ? '' : 's'}
                {row.unpaidOrders ? ` (${row.unpaidOrders} not yet paid)` : ''} · {formatMoney(row.given)} given
              </p>
            </div>
            <div className="portal-list-meta">
              <span>{row.isLive ? 'Live' : row.isActive ? 'Not running' : 'Switched off'}</span>
              {row.showOnSite && row.isLive ? <span className="portal-muted">On the website</span> : null}
            </div>
            {canUpdate ? (
              <span className="portal-inline-actions">
                <button type="button" className="portal-inline-btn" disabled={busy}
                  onClick={() => void change(row, { isActive: !row.isActive }, row.isActive ? `${row.code} is switched off.` : `${row.code} is switched on.`)}>
                  {row.isActive ? 'Switch off' : 'Switch on'}
                </button>
                <button type="button" className="portal-inline-btn" disabled={busy}
                  onClick={() => void change(row, { showOnSite: !row.showOnSite }, row.showOnSite ? 'The website banner is hidden.' : 'The website banner is showing.')}>
                  {row.showOnSite ? 'Hide banner' : 'Show banner'}
                </button>
              </span>
            ) : null}
          </div>
        ))}
      </div>
    </article>
  );
}
