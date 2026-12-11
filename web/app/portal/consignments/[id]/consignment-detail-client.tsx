"use client";

/**
 * One pickup, in full: who has what, until when, and how it ended. While pairs are out the two things to do are at the top: "Sold",
 * which makes the order, and "Not sold", which puts them back.
 */

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { EliteLayout } from '../../../components/elite-layout';
import { PortalShell } from '../../components/portal-shell';
import { CollapseCard } from '../../components/collapse-card';
import { ItemThumb } from '../../components/item-thumb';
import { FollowUpPreview } from '../../components/follow-up-button';
import { usePortalDialog } from '../../components/portal-dialog';
import { useErrorState, useFeedbackState } from '../../components/notifications';
import {
  AuthProfile, TOKEN_KEY, apiRequest, canReadRbacFor, formatDateTime, formatMoney, hasPermission, loadProfile, roleLabelFor,
} from '../../accounting/lib';
import { Consignment, STATUS, cancelPickup, dayOf, held, imageOf, pairs, sizeOf, wholeMoney } from '../lib';
import '../../components/items.css';
import '../consignments.css';

const ORDER_STATUS: Record<string, string> = { PENDING: 'Unpaid', PAID: 'Paid', PACKED: 'Packed', SHIPPED: 'Shipped', DELIVERED: 'Paid', CANCELLED: 'Cancelled', REFUNDED: 'Refunded' };

export default function ConsignmentDetailClient({ consignmentId }: { consignmentId: string }) {
  const dialog = usePortalDialog();
  const [initialized, setInitialized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<AuthProfile | null>(null);
  const [pickup, setPickup] = useState<Consignment | null>(null);
  const [errorMessage, setErrorMessage] = useErrorState();
  const [, setFeedback] = useFeedbackState();

  useEffect(() => { setToken(window.localStorage.getItem(TOKEN_KEY)); setInitialized(true); }, []);

  const load = useCallback(async (authToken: string) => {
    setLoading(true);
    try {
      setProfile(await loadProfile(authToken));
      setPickup(await apiRequest<Consignment>(`/consignments/${consignmentId}`, { method: 'GET' }, authToken));
    } catch (error) {
      setErrorMessage(error);
    } finally {
      setLoading(false);
    }
  }, [consignmentId, setErrorMessage]);

  useEffect(() => {
    if (!initialized) return;
    if (!token) { setLoading(false); return; }
    void load(token);
  }, [initialized, token, load]);

  async function onNotSold() {
    if (!token || !pickup) return;
    try {
      if (!(await cancelPickup(dialog, token, pickup))) return;
      setFeedback(`${pickup.reference}: back on the shelf.`);
      await load(token);
    } catch (error) {
      setErrorMessage(error);
    }
  }

  async function onWriteOff() {
    if (!token || !pickup) return;
    const answer = await dialog.prompt({
      title: `Write off ${pickup.reference}?`,
      message: `For pairs that are neither coming back nor going to be paid for. ${pairs(pickup.unitsStillOut)} leave stock and are recorded as a loss. This cannot be undone.`,
      fields: [{ name: 'reason', label: 'What happened?', required: true, placeholder: 'e.g. lost, damaged, reseller gone' }],
      confirmLabel: 'Write off',
      cancelLabel: 'Keep it',
    });
    if (!answer) return;
    try {
      await apiRequest(`/consignments/${pickup.id}/write-off`, { method: 'PATCH', body: JSON.stringify({ reason: answer.reason }) }, token);
      setFeedback(`${pickup.reference} written off.`);
      await load(token);
    } catch (error) {
      setErrorMessage(error);
    }
  }

  if (!initialized || loading) {
    return (
      <EliteLayout active="portal"><main className="lp-main-content portal-main"><section className="lp-container" style={{ paddingTop: 72 }}><article className="portal-card portal-loading">Loading pickup…</article></section></main></EliteLayout>
    );
  }
  if (!token || !profile) {
    return (
      <EliteLayout active="portal"><main className="lp-main-content portal-main"><section className="lp-container" style={{ paddingTop: 72 }}>
        <article className="portal-card"><h2>Authentication required</h2><Link href="/portal" className="portal-primary-btn" style={{ display: 'inline-flex', width: 'fit-content' }}>Go to Portal Login</Link></article>
      </section></main></EliteLayout>
    );
  }

  const canUpdate = hasPermission(profile, 'consignment.update');
  const canSell = canUpdate && hasPermission(profile, 'order.create');
  const open = pickup?.status === 'OPEN';

  return (
    <EliteLayout active="portal">
      <main className="lp-main-content portal-main is-authenticated">
        <section className="lp-container portal-auth-section">
          <PortalShell
            active="consignments"
            pageTitle={pickup?.reference ?? 'Pickup not found'}
            pageSubtitle={pickup ? `${pickup.customer.name} · ${pickup.store.name} · ${formatDateTime(pickup.issuedAt)}` : undefined}
            email={profile.email}
            roleLabel={roleLabelFor(profile)}
            permissionCount={profile.permissions?.length || 0}
            canReadRbac={canReadRbacFor(profile)}
            canReadUsers={hasPermission(profile, 'user.read')}
            onLogout={() => { window.localStorage.removeItem(TOKEN_KEY); window.location.href = '/portal'; }}
            onRefresh={() => token && void load(token)}
          >
            {errorMessage ? <article className="portal-card portal-error">{errorMessage}</article> : null}
            {!pickup ? <Link href="/portal/consignments" className="portal-ghost-btn" style={{ display: 'inline-flex', width: 'fit-content' }}>All pickups</Link> : (
              <>
                <div className="portal-action-row" style={{ marginBottom: 12, justifyContent: 'space-between' }}>
                  <Link href="/portal/consignments" className="portal-ghost-btn m-desktop-only">Back to pickups</Link>
                  <div className="con-chips">
                    <span className={STATUS[pickup.status].chip}>{STATUS[pickup.status].label}</span>
                    {pickup.isOverdue ? <span className="portal-chip is-danger">Overdue</span> : null}
                  </div>
                </div>

                {open && (canSell || canUpdate) ? (
                  <article className="portal-card" style={{ marginBottom: 16 }}>
                    <p style={{ marginTop: 0 }}><strong>{pairs(pickup.unitsStillOut)}</strong> still with {pickup.customer.name}{pickup.dueDate ? `, due ${dayOf(pickup.dueDate)}` : ''}. What happened?</p>
                    <div className="con-actions">
                      {canSell ? <Link href={`/portal/consignments/${pickup.id}/sell`} className="portal-primary-btn">Sold: make the order</Link> : null}
                      {canUpdate ? <button type="button" className="portal-ghost-btn" onClick={() => void onNotSold()}>Not sold: put back</button> : null}
                    </div>
                  </article>
                ) : null}

                <div className="portal-stats-grid order-stats">
                  <article className="portal-card portal-stat-card"><span>{open ? 'Out now' : 'Value taken'}</span><strong>{wholeMoney(open ? pickup.valueOut : pickup.totalValue)}</strong></article>
                  <article className="portal-card portal-stat-card"><span>Sold</span><strong>{wholeMoney(pickup.soldTotal)}</strong></article>
                  <article className="portal-card portal-stat-card"><span>Paid</span><strong>{wholeMoney(pickup.paidTotal)}</strong></article>
                  <article className="portal-card portal-stat-card"><span>Owing</span><strong>{pickup.balance > 0 ? wholeMoney(pickup.balance) : 'Nothing'}</strong></article>
                </div>

                <CollapseCard title="Items" summary={pairs(pickup.unitsOut)} defaultOpen>
                  <ul className="items">
                    {pickup.lines.map((line) => (
                      <li key={line.id} className="item">
                        <ItemThumb src={imageOf(line)} name={line.variant.product.name} />
                        <div className="item-main">
                          <strong className="item-name">{line.variant.product.name}</strong>
                          <span className="item-sub">{[sizeOf(line), line.variant.product.brand].filter(Boolean).join(' · ')}</span>
                          <span className="item-sub">{line.variant.sku}</span>
                          <span className="item-tags">
                            {open && held(line) > 0 ? <span className="portal-chip">{held(line)} with them</span> : null}
                            {line.quantitySold > 0 ? <span className="portal-chip is-success">{line.quantitySold} sold</span> : null}
                            {line.quantityReturned > 0 ? <span className="portal-chip is-muted">{line.quantityReturned} came back</span> : null}
                            {pickup.status === 'WRITTEN_OFF' && held(line) > 0 ? <span className="portal-chip is-danger">{held(line)} written off</span> : null}
                          </span>
                        </div>
                        <div className="item-money">
                          <span className="item-sub">{line.quantityOut} × {wholeMoney(line.unitPrice)}</span>
                          <strong>{wholeMoney(line.quantityOut * Number(line.unitPrice))}</strong>
                        </div>
                      </li>
                    ))}
                  </ul>
                </CollapseCard>

                {pickup.orders.length || pickup.payments.length ? (
                  <CollapseCard title="Orders and payments" summary={`${pickup.orders.length}`} defaultOpen style={{ marginTop: 16 }}>
                    <div className="portal-list-stack">
                      {pickup.orders.map((o) => (
                        <div key={o.id} className="portal-record">
                          <div className="portal-list-row">
                            <div>
                              <div className="con-row-title"><strong>{o.orderNumber}</strong><span className={`portal-chip${['CANCELLED', 'REFUNDED'].includes(o.status) ? ' is-danger' : o.status === 'PENDING' ? '' : ' is-success'}`}>{ORDER_STATUS[o.status] ?? o.status}</span></div>
                              <p className="portal-muted">{formatDateTime(o.placedAt)} · {formatMoney(o.total)}{Number(o.total) > Number(o.amountPaid) && !['CANCELLED', 'REFUNDED'].includes(o.status) ? ` · ${formatMoney(Number(o.total) - Number(o.amountPaid))} owing` : ''}</p>
                            </div>
                            <div className="portal-action-row"><Link href={`/portal/orders/${o.id}`} className="portal-inline-btn">Open order</Link></div>
                          </div>
                        </div>
                      ))}
                      {pickup.payments.map((p) => (
                        <div key={p.id} className="portal-record"><div className="portal-list-row"><div><strong>Paid on the pickup</strong><p className="portal-muted">{p.method}{p.reference ? ` (${p.reference})` : ''} · {formatMoney(p.amount)}</p></div></div></div>
                      ))}
                    </div>
                  </CollapseCard>
                ) : null}

                <CollapseCard title="Details" summary={pickup.customer.name} defaultOpen style={{ marginTop: 16 }}>
                  <dl className="con-facts">
                    <div><dt>Taken by</dt><dd><Link href={`/portal/resellers/${pickup.customer.id}`}>{pickup.customer.name}</Link></dd></div>
                    <div><dt>Phone</dt><dd>{pickup.customer.phone ? <a href={`tel:${pickup.customer.phone}`}>{pickup.customer.phone}</a> : '—'}</dd></div>
                    <div><dt>Price list</dt><dd>{pickup.priceTier === 'WHOLESALE' ? 'Wholesale' : 'Reseller'}</dd></div>
                    <div><dt>Due back</dt><dd>{dayOf(pickup.dueDate)}</dd></div>
                    {pickup.closedAt ? <div><dt>Closed</dt><dd>{dayOf(pickup.closedAt)}</dd></div> : null}
                    <div><dt>Recorded by</dt><dd>{pickup.createdBy}</dd></div>
                    {pickup.notes ? <div><dt>Notes</dt><dd style={{ whiteSpace: 'pre-line' }}>{pickup.notes}</dd></div> : null}
                    {pickup.closeReason ? <div><dt>{pickup.status === 'WRITTEN_OFF' ? 'Written off because' : 'Why it came back'}</dt><dd>{pickup.closeReason}</dd></div> : null}
                  </dl>
                  <div className="con-actions" style={{ marginTop: 16 }}>
                    {pickup.slip ? <a className="portal-ghost-btn" href={pickup.slip.url} target="_blank" rel="noopener noreferrer" title="Opens WhatsApp with the slip written. You press send.">Send slip on WhatsApp</a> : null}
                    <Link href={`/portal/consignments/${pickup.id}/slip`} target="_blank" className="portal-ghost-btn">Print slip</Link>
                    {hasPermission(profile, 'consignment.create') ? <Link href={`/portal/consignments/new?customer=${pickup.customer.id}`} className="portal-ghost-btn">New pickup for them</Link> : null}
                    {open && canUpdate ? <button type="button" className="portal-inline-btn is-danger" onClick={() => void onWriteOff()}>Write off</button> : null}
                  </div>
                  <FollowUpPreview followUp={pickup.slip} />
                </CollapseCard>
              </>
            )}
          </PortalShell>
        </section>
      </main>
    </EliteLayout>
  );
}
