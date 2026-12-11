"use client";

/**
 * The paper a reseller signs for what they take. A page of its own, without the portal's menu, so only the slip prints.
 */

import { useEffect, useState } from 'react';
import { TOKEN_KEY, apiRequest, formatMoney } from '../../../accounting/lib';
import { Consignment, apiMessage, dayOf, sizeOf } from '../../lib';

export default function SlipClient({ consignmentId }: { consignmentId: string }) {
  const [pickup, setPickup] = useState<Consignment | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (!token) { setError('Sign in to the portal first.'); return; }
    apiRequest<Consignment>(`/consignments/${consignmentId}`, { method: 'GET' }, token).then(setPickup).catch((e) => setError(apiMessage(e)));
  }, [consignmentId]);

  if (error) return <main className="receipt-page"><p className="receipt-error">{error}</p></main>;
  if (!pickup) return <main className="receipt-page"><p>Loading…</p></main>;

  return (
    <main className="receipt-page">
      <div className="receipt-actions">
        <button type="button" className="portal-primary-btn" onClick={() => window.print()}>Print or save as PDF</button>
        <button type="button" className="portal-ghost-btn" onClick={() => window.history.back()}>Back</button>
      </div>

      <article className="receipt-sheet">
        <header>
          <h1>Drip Emporium</h1>
          <p>{pickup.store.name}</p>
        </header>

        <dl className="receipt-meta">
          <div><dt>Pickup slip</dt><dd>{pickup.reference}</dd></div>
          <div><dt>Taken</dt><dd>{dayOf(pickup.issuedAt)}</dd></div>
          <div><dt>Sell or return by</dt><dd>{dayOf(pickup.dueDate)}</dd></div>
          <div><dt>Taken by</dt><dd>{pickup.customer.name}{pickup.customer.phone ? ` · ${pickup.customer.phone}` : ''}</dd></div>
        </dl>

        <table className="receipt-lines">
          <thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead>
          <tbody>
            {pickup.lines.map((line) => (
              <tr key={line.id}>
                <td>{line.variant.product.name}<small> · {sizeOf(line)}</small></td>
                <td>{line.quantityOut}</td>
                <td>{formatMoney(line.unitPrice)}</td>
                <td>{formatMoney(line.quantityOut * Number(line.unitPrice))}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <dl className="receipt-totals">
          <div className="is-total"><dt>Value taken</dt><dd>{formatMoney(pickup.totalValue)}</dd></div>
        </dl>

        <p style={{ fontSize: 13, marginTop: 24 }}>Not a receipt. These pairs remain the property of Drip Emporium until paid for.</p>
        <p style={{ fontSize: 13, marginTop: 32 }}>Signature: ______________________</p>
      </article>
    </main>
  );
}
