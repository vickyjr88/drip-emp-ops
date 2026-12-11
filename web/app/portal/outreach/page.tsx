"use client";

/**
 * WhatsApp outreach: pick an approved message (download the app, join the group, rate us, an offer...) and who gets it,
 * either customers or the subscribed WhatsApp contacts (people who messaged the shop), and send it through the WhatsApp
 * Business number. Each customer is shown with the messages
 * they have already received, and a message already sent to someone is skipped unless "send again" is ticked.
 */

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { EliteLayout } from '../../components/elite-layout';
import { PortalShell } from '../components/portal-shell';
import { CollapseCard } from '../components/collapse-card';
import { usePortalDialog } from '../components/portal-dialog';
import { ServerListPager, ServerListSearch, ServerPage, useServerPager } from '../components/server-pager';
import { useErrorState, useFeedbackState } from '../components/notifications';
import {
  AuthProfile, TOKEN_KEY, apiRequest, canReadRbacFor, formatDateTime, hasPermission, loadProfile, roleLabelFor,
} from '../accounting/lib';

type Kind = 'APP' | 'GROUP' | 'REVIEW' | 'GOOGLE_REVIEW' | 'SHOE_RANGE' | 'LOCATION' | 'JAMHURI';
type KindStatus = { kind: Kind; label: string; template: string; link: string | null; linkReady: boolean; fixedText?: boolean; nameOnly?: boolean };
type Offer = { code: string; endsAt: string | null; live: boolean };
type Status = { configured: boolean; kinds: KindStatus[]; offers?: Partial<Record<Kind, Offer>>; sendWindowOpen?: boolean; dailyCap?: number; sentToday?: number };
type Audience = 'customers' | 'contacts';
type ContactRecipient = { id: string; phone: string; name: string | null; subscribedAt: string; lastMessageAt: string; sent: Partial<Record<Kind, string>> };
type Row = { id: string; title: string; sub: string; sent: Partial<Record<Kind, string>> };
type Recipient = {
  id: string; firstName: string; lastName: string; email: string; phone: string;
  createdAt: string; sent: Partial<Record<Kind, string>>;
};
type SendResult = { customerId?: string; contactId?: string; name: string; phone: string | null; outcome: 'SENT' | 'FAILED' | 'SKIPPED'; detail?: string };
type Totals = { sent: number; failed: number; skipped: number; problems: SendResult[] };
type HistoryRow = {
  id: string; kind: Kind; template: string; phone: string; status: 'SENT' | 'FAILED'; error?: string | null;
  delivery?: string | null; deliveryError?: string | null;
  triggeredBy: string; createdAt: string; customer?: { firstName: string; lastName: string } | null;
};

type ContactStats = { subscribed: number; stopped: number; trade: number; inSequence: number; finished: number; inMautic: number; mauticFailing: number; autoSubscribe: boolean };
type Contact = {
  id: string; phone: string; name: string | null; adHeadline: string | null; subscribed: boolean; unsubscribedReason: string | null;
  nextStep: number; nextStepAt: string | null; lastMessageAt: string; noticeSentAt: string | null;
};
type FacebookStatus = {
  enabled: boolean; configured: boolean; webhookSecretSet: boolean; pageId: string | null; subscribed: boolean; subscriptionError: string | null;
  sent: number; skipped: number; failed: number; waiting: number; sentToday: number; dailyCap: number;
};
type FacebookRow = { id: string; fromName: string | null; message: string | null; status: string; detail: string | null; createdAt: string };
const STEP_LABEL = ['the app', 'the group', 'the rating request'];
const DELIVERY_LABEL: Record<string, string> = { sent: 'Reached WhatsApp', delivered: 'Delivered', read: 'Read', failed: 'Not delivered' };

const SHORT: Record<Kind, string> = { APP: 'App', GROUP: 'Group', REVIEW: 'Rating', GOOGLE_REVIEW: 'Review', SHOE_RANGE: 'Range', LOCATION: 'Location', JAMHURI: 'Jamhuri offer' };
const NAIROBI = { timeZone: 'Africa/Nairobi' } as const;
const offerEnd = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { ...NAIROBI, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : 'no end date');
const BATCH = 25;

export default function OutreachPage() {
  const dialog = usePortalDialog();
  const [initialized, setInitialized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<AuthProfile | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [kind, setKind] = useState<Kind>('APP');
  const [audience, setAudience] = useState<Audience>('customers');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [force, setForce] = useState(false);
  const [sending, setSending] = useState<{ done: number; total: number } | null>(null);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [contactStats, setContactStats] = useState<ContactStats | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [facebook, setFacebook] = useState<FacebookStatus | null>(null);
  const [facebookRows, setFacebookRows] = useState<FacebookRow[]>([]);
  const [errorMessage, setErrorMessage] = useErrorState();
  const [, setFeedback] = useFeedbackState();

  useEffect(() => {
    setToken(window.localStorage.getItem(TOKEN_KEY));
    setInitialized(true);
  }, []);

  const loadContacts = useCallback(async (authToken: string) => {
    const [stats, page] = await Promise.all([
      apiRequest<ContactStats>('/whatsapp-contacts/stats', { method: 'GET' }, authToken).catch(() => null),
      apiRequest<ServerPage<Contact>>('/whatsapp-contacts?take=15', { method: 'GET' }, authToken).catch(() => null),
    ]);
    setContactStats(stats);
    setContacts(page?.items ?? []);
    const [fb, fbPage] = await Promise.all([
      apiRequest<FacebookStatus>('/facebook-comments/status', { method: 'GET' }, authToken).catch(() => null),
      apiRequest<ServerPage<FacebookRow>>('/facebook-comments?take=15', { method: 'GET' }, authToken).catch(() => null),
    ]);
    setFacebook(fb);
    setFacebookRows(fbPage?.items ?? []);
  }, []);

  const loadHistory = useCallback(async (authToken: string) => {
    const page = await apiRequest<ServerPage<HistoryRow>>('/whatsapp-outreach/history?take=15', { method: 'GET' }, authToken);
    setHistory(page.items);
  }, []);

  const load = useCallback(async (authToken: string) => {
    setLoading(true);
    try {
      const [me, st] = await Promise.all([
        loadProfile(authToken),
        apiRequest<Status>('/whatsapp-outreach/status', { method: 'GET' }, authToken),
      ]);
      setProfile(me);
      setStatus(st);
      await loadHistory(authToken);
      await loadContacts(authToken);
    } catch (error) {
      setErrorMessage(error);
    } finally {
      setLoading(false);
    }
  }, [loadHistory, loadContacts, setErrorMessage]);

  useEffect(() => {
    if (!initialized) return;
    if (!token) { setLoading(false); return; }
    void load(token);
  }, [initialized, token, load]);

  const fetchPage = useCallback(
    async (params: { skip: number; take: number; search: string }): Promise<ServerPage<Recipient>> => {
      if (!token) return { items: [], total: 0, skip: params.skip, take: params.take };
      const query = new URLSearchParams({ skip: String(params.skip), take: String(params.take) });
      if (params.search) query.set('search', params.search);
      return apiRequest<ServerPage<Recipient>>(`/whatsapp-outreach/recipients?${query}`, { method: 'GET' }, token);
    },
    [token],
  );
  const pager = useServerPager<Recipient, Record<string, never>>({ fetchPage: (params) => fetchPage(params), filters: {}, enabled: Boolean(token) && audience === 'customers' });

  const fetchContactPage = useCallback(
    async (params: { skip: number; take: number; search: string }): Promise<ServerPage<ContactRecipient>> => {
      if (!token) return { items: [], total: 0, skip: params.skip, take: params.take };
      const query = new URLSearchParams({ skip: String(params.skip), take: String(params.take) });
      if (params.search) query.set('search', params.search);
      return apiRequest<ServerPage<ContactRecipient>>(`/whatsapp-outreach/contacts?${query}`, { method: 'GET' }, token);
    },
    [token],
  );
  const contactPager = useServerPager<ContactRecipient, Record<string, never>>({ fetchPage: (params) => fetchContactPage(params), filters: {}, enabled: Boolean(token) && audience === 'contacts' });

  const activePager = audience === 'customers' ? pager : contactPager;
  const rows: Row[] = useMemo(
    () =>
      audience === 'customers'
        ? pager.items.map((r) => ({ id: r.id, title: `${r.firstName} ${r.lastName}`.trim() || r.email, sub: `${r.phone} · ${r.email}`, sent: r.sent }))
        : contactPager.items.map((c) => ({ id: c.id, title: c.name || c.phone, sub: `${c.phone} · subscribed ${formatDateTime(c.subscribedAt)}`, sent: c.sent })),
    [audience, pager.items, contactPager.items],
  );
  const noun = audience === 'customers' ? 'customer' : 'contact';

  const current = status?.kinds.find((k) => k.kind === kind);
  const offer = status?.offers?.[kind];
  const offerBlocked = Boolean(offer && !offer.live);
  const canSend = hasPermission(profile, 'customer.update');
  const names = useMemo(() => new Map(rows.map((r) => [r.id, r.title])), [rows]);

  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const selectPage = () => setSelected((prev) => new Set(Array.from(prev).concat(rows.filter((r) => !r.sent[kind] || force).map((r) => r.id))));

  const selectUnsent = async () => {
    if (!token) return;
    try {
      const query = new URLSearchParams({ kind });
      if (activePager.search) query.set('search', activePager.search);
      const path = audience === 'customers' ? '/whatsapp-outreach/unsent' : '/whatsapp-outreach/contacts/unsent';
      const out = await apiRequest<{ ids: string[]; capped: boolean }>(`${path}?${query}`, { method: 'GET' }, token);
      setSelected(new Set(out.ids));
      setFeedback(`${out.ids.length} ${noun}s have not received "${current?.label}" yet${out.capped ? ' (first 1000 shown)' : ''}.`);
    } catch (error) {
      setErrorMessage(error);
    }
  };

  const send = async () => {
    if (!token || !current || selected.size === 0) return;
    const ok = await dialog.confirm({
      title: `Send "${current.label}" to ${selected.size} ${noun}${selected.size === 1 ? '' : 's'}?`,
      message: (
        <>
          This sends a real WhatsApp message from the Drip Emporium number using the <strong>{current.template}</strong> template.
          {force ? ` ${noun[0].toUpperCase()}${noun.slice(1)}s who already received it will get it again.` : ` ${noun[0].toUpperCase()}${noun.slice(1)}s who already received it are skipped.`}
          {status?.dailyCap ? ` At most ${Math.max(0, status.dailyCap - (status.sentToday ?? 0))} more can go today; the rest are skipped for tomorrow.` : ''}
        </>
      ),
      confirmLabel: 'Send now',
    });
    if (!ok) return;

    const ids = Array.from(selected);
    const run: Totals = { sent: 0, failed: 0, skipped: 0, problems: [] };
    setTotals(null);
    setSending({ done: 0, total: ids.length });
    try {
      for (let i = 0; i < ids.length; i += BATCH) {
        const batch = ids.slice(i, i + BATCH);
        const out = await apiRequest<{ sent: number; failed: number; skipped: number; results: SendResult[] }>(
          audience === 'customers' ? '/whatsapp-outreach/send' : '/whatsapp-outreach/send-contacts',
          { method: 'POST', body: JSON.stringify(audience === 'customers' ? { kind, customerIds: batch, force } : { kind, contactIds: batch, force }) },
          token,
        );
        run.sent += out.sent; run.failed += out.failed; run.skipped += out.skipped;
        run.problems.push(...out.results.filter((r) => r.outcome !== 'SENT'));
        setSending({ done: Math.min(i + BATCH, ids.length), total: ids.length });
      }
    } catch (error) {
      setErrorMessage(error);
    } finally {
      setSending(null);
      setTotals(run);
      setSelected(new Set());
      void loadHistory(token);
      activePager.reload();
      void apiRequest<Status>('/whatsapp-outreach/status', { method: 'GET' }, token).then(setStatus).catch(() => undefined);
    }
  };

  if (!initialized || loading) {
    return (
      <EliteLayout active="portal">
        <main className="lp-main-content portal-main">
          <section className="lp-container" style={{ paddingTop: 72 }}>
            <article className="portal-card portal-loading">Loading WhatsApp outreach...</article>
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

  return (
    <EliteLayout active="portal">
      <main className="lp-main-content portal-main is-authenticated">
        <section className="lp-container portal-auth-section">
          <PortalShell
            active="outreach"
            pageSubtitle="Send customers a WhatsApp message to download the app, join the group or rate us on Google."
            email={profile.email}
            roleLabel={roleLabelFor(profile)}
            permissionCount={profile.permissions?.length || 0}
            canReadRbac={canReadRbacFor(profile)}
            canReadUsers={hasPermission(profile, 'user.read')}
            onLogout={() => { window.localStorage.removeItem(TOKEN_KEY); window.location.href = '/portal'; }}
            onRefresh={() => token && void load(token)}
          >
            {errorMessage ? <article className="portal-card portal-error">{errorMessage}</article> : null}

            {status && !status.configured ? (
              <article className="portal-card portal-error">
                WhatsApp is not connected on this server, so nothing can be sent. Set WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN.
              </article>
            ) : null}

            <article className="portal-card">
              <h2 style={{ margin: 0 }}>1. Choose the message</h2>
              <div className="portal-list-stack" style={{ marginTop: 12 }}>
                {status?.kinds.map((k) => (
                  <label key={k.kind} className="portal-record" style={{ cursor: 'pointer', display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                    <input type="radio" name="kind" checked={kind === k.kind} onChange={() => { setKind(k.kind); setSelected(new Set()); }} />
                    <div>
                      <strong>{k.label}</strong>
                      <p className="portal-muted" style={{ margin: '2px 0 0' }}>
                        Template <code>{k.template}</code> ·{' '}
                        {status?.offers?.[k.kind] ? (
                          status.offers[k.kind]!.live
                            ? <>first name only · code {status.offers[k.kind]!.code} is live until {offerEnd(status.offers[k.kind]!.endsAt)}</>
                            : <span style={{ color: 'var(--danger, #b42318)' }}>code {status.offers[k.kind]!.code} is not live, so this cannot be sent</span>
                        ) : k.fixedText ? <>fixed message, the same for everyone</> : k.linkReady ? <>sends <a href={k.link ?? '#'} target="_blank" rel="noreferrer">{k.link}</a></> : (
                          <span style={{ color: 'var(--danger, #b42318)' }}>
                            no link yet — add it under <Link href="/portal/content">Site content</Link> &gt; Footer
                          </span>
                        )}
                      </p>
                    </div>
                  </label>
                ))}
              </div>
            </article>

            <article className="portal-card">
              <div className="portal-card-header-row">
                <div>
                  <h2 style={{ margin: 0 }}>2. Choose who gets it</h2>
                  <div className="portal-action-row" role="tablist" aria-label="Who to message" style={{ marginTop: 8, flexWrap: 'wrap', overflowX: 'visible' }}>
                    {(['customers', 'contacts'] as Audience[]).map((a) => (
                      <button key={a} type="button" role="tab" aria-selected={audience === a}
                        className={audience === a ? 'portal-primary-btn' : 'portal-ghost-btn'}
                        onClick={() => { setAudience(a); setSelected(new Set()); }}>
                        {a === 'customers' ? 'Customers' : `People who messaged us${contactStats ? ` (${contactStats.subscribed} subscribed)` : ''}`}
                      </button>
                    ))}
                  </div>
                  <p className="portal-muted" style={{ margin: '8px 0 0' }}>
                    {selected.size} selected. {audience === 'customers'
                      ? 'Each name shows which messages that customer has already received.'
                      : 'Only people still subscribed are listed: anyone who replied STOP and every reseller, wholesaler or supplier is left out.'}
                  </p>
                </div>
                <div className="portal-action-row">
                  <button type="button" className="portal-ghost-btn" onClick={selectPage}>Select this page</button>
                  <button type="button" className="portal-ghost-btn" onClick={() => void selectUnsent()}>Select everyone who has not received it</button>
                  <button type="button" className="portal-ghost-btn" onClick={() => setSelected(new Set())} disabled={selected.size === 0}>Clear</button>
                </div>
              </div>

              <div className="list-toolbar">
                {audience === 'customers'
                  ? <ServerListSearch pager={pager} placeholder="Search name, phone or email…" />
                  : <ServerListSearch pager={contactPager} placeholder="Search name or phone…" />}
                <label className="portal-check" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input type="checkbox" checked={force} onChange={(event) => setForce(event.target.checked)} />
                  <span>Send again to {noun}s who already have it</span>
                </label>
              </div>

              <div className="portal-list-stack">
                {!activePager.loading && rows.length === 0 ? (
                  <div className="portal-empty-state">{activePager.search ? `No ${noun}s match.` : audience === 'customers' ? 'No customers with a phone number.' : 'Nobody is subscribed yet.'}</div>
                ) : (
                  rows.map((r) => {
                    const had = Boolean(r.sent[kind]);
                    return (
                      <label key={r.id} className="portal-record" style={{ cursor: 'pointer', opacity: had && !force ? 0.6 : 1 }}>
                        <div className="portal-list-row" style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                          <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
                          <div>
                            <strong>{r.title}</strong>
                            {(Object.keys(SHORT) as Kind[]).filter((k) => r.sent[k]).map((k) => (
                              <span key={k} className="portal-chip is-success" style={{ marginLeft: 8 }} title={`Sent ${formatDateTime(r.sent[k])}`}>
                                {SHORT[k]} sent
                              </span>
                            ))}
                            <p className="portal-muted">{r.sub}</p>
                          </div>
                        </div>
                      </label>
                    );
                  })
                )}
              </div>
              {audience === 'customers' ? <ServerListPager pager={pager} noun="customers" /> : <ServerListPager pager={contactPager} noun="contacts" />}
            </article>

            <article className="portal-card">
              <h2 style={{ margin: 0 }}>3. Send</h2>
              <div className="portal-action-row" style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="portal-primary-btn"
                  onClick={() => void send()}
                  disabled={!canSend || !status?.configured || !current?.linkReady || offerBlocked || selected.size === 0 || sending !== null}
                >
                  {sending ? `Sending ${sending.done} of ${sending.total}…` : `Send "${current?.label ?? ''}" to ${selected.size} ${noun}${selected.size === 1 ? '' : 's'}`}
                </button>
              </div>
              {status?.dailyCap ? (
                <p className="portal-muted" style={{ marginTop: 8 }}>
                  {status.sentToday ?? 0} of {status.dailyCap} WhatsApp messages sent today.{' '}
                  {audience === 'contacts' || offer
                    ? status.sendWindowOpen
                      ? 'Marketing messages can go out now (08:00 to 20:00 Nairobi).'
                      : 'Marketing messages go out between 08:00 and 20:00 Nairobi, so sending is refused right now.'
                    : ''}
                </p>
              ) : null}
              {!canSend ? <p className="portal-muted">You need permission to edit customers to send messages.</p> : null}
              {totals ? (
                <div style={{ marginTop: 12 }}>
                  <p>
                    <strong>{totals.sent} sent</strong>
                    {totals.failed ? `, ${totals.failed} failed` : ''}
                    {totals.skipped ? `, ${totals.skipped} skipped` : ''}.
                  </p>
                  {totals.problems.length ? (
                    <ul className="portal-muted">
                      {totals.problems.slice(0, 30).map((p) => (
                        <li key={p.customerId ?? p.contactId}>{(names.get(p.customerId ?? p.contactId ?? '') || p.name)} ({p.phone ?? 'no number'}): {p.outcome.toLowerCase()}{p.detail ? ` — ${p.detail}` : ''}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
              <p className="portal-muted" style={{ marginTop: 12 }}>
                "Sent" means WhatsApp accepted the message. A failure usually means the template is not approved yet or the number is not on WhatsApp.
              </p>
            </article>

            {contactStats ? (
              <CollapseCard title="People who messaged us">
                <p className="portal-muted" style={{ margin: '4px 0 12px' }}>
                  Anyone who writes to the shop&apos;s WhatsApp number is told they will receive updates and can reply STOP to opt out, then gets the
                  app, group and rating messages a day or more apart, between 08:00 and 20:00. Resellers, wholesalers and suppliers are recorded but never messaged.
                  {contactStats.autoSubscribe ? '' : ' Automatic subscription is switched off on this server.'}
                </p>
                <div className="portal-stat-grid" style={{ marginBottom: 12 }}>
                  <div className="portal-stat"><span>Subscribed</span><h3>{contactStats.subscribed}</h3><span className="portal-stat-note">{contactStats.inSequence} still getting messages, {contactStats.finished} finished</span></div>
                  <div className="portal-stat"><span>Replied STOP</span><h3>{contactStats.stopped}</h3></div>
                  <div className="portal-stat"><span>Trade contacts</span><h3>{contactStats.trade}</h3><span className="portal-stat-note">Never messaged</span></div>
                  <div className="portal-stat"><span>In Mautic</span><h3>{contactStats.inMautic}</h3><span className="portal-stat-note">{contactStats.mauticFailing ? `${contactStats.mauticFailing} could not be sent yet, retrying` : 'Tagged whatsapp-subscriber or whatsapp-unsubscribed'}</span></div>
                </div>
                {contacts.length === 0 ? <div className="portal-empty-state">Nobody has messaged yet.</div> : (
                  <div className="portal-table-wrap">
                    <table className="portal-data-table">
                      <thead><tr><th>Person</th><th>From ad</th><th>Status</th><th>Next message</th><th>Last wrote</th><th /></tr></thead>
                      <tbody>
                        {contacts.map((c) => (
                          <tr key={c.id}>
                            <td>{c.name || '—'}<div className="portal-muted">{c.phone}</div></td>
                            <td>{c.adHeadline || '—'}</td>
                            <td>
                              {c.subscribed ? <span className="portal-chip is-success">Subscribed</span> : <span className="portal-chip is-muted">{c.unsubscribedReason === 'TRADE' ? 'Trade contact' : 'Replied STOP'}</span>}
                              {c.subscribed && !c.noticeSentAt ? <span className="portal-chip is-danger" style={{ marginLeft: 6 }}>Not told yet</span> : null}
                            </td>
                            <td>{c.subscribed && c.nextStep < STEP_LABEL.length && c.nextStepAt ? `${STEP_LABEL[c.nextStep]}, ${formatDateTime(c.nextStepAt)}` : c.subscribed ? 'Finished' : '—'}</td>
                            <td>{formatDateTime(c.lastMessageAt)}</td>
                            <td>
                              {c.subscribed && canSend ? (
                                <button type="button" className="portal-inline-btn" onClick={async () => {
                                  if (!token || !(await dialog.confirm({ title: 'Unsubscribe this person?', message: `${c.name || c.phone} will not get any more messages. Use this when they ask you another way.`, confirmLabel: 'Unsubscribe' }))) return;
                                  try { await apiRequest(`/whatsapp-contacts/${c.id}/unsubscribe`, { method: 'POST' }, token); await loadContacts(token); } catch (error) { setErrorMessage(error); }
                                }}>Unsubscribe</button>
                              ) : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CollapseCard>
            ) : null}

            {facebook ? (
              <CollapseCard title="Facebook comments">
                <p className="portal-muted" style={{ margin: '4px 0 12px' }}>
                  Everyone who comments on a Page post or ad gets one private message in Messenger (with our WhatsApp link and an invitation to follow the
                  Page) and a short public reply. Facebook only allows this for people who comment, within 7 days; people who only react cannot be messaged.
                  Staff answer their replies from the Page inbox in Meta Business Suite.
                </p>
                {!facebook.configured ? (
                  <div className="portal-empty-state">Not set up yet: the server needs FACEBOOK_PAGE_ID and FACEBOOK_PAGE_ACCESS_TOKEN (see docs/FACEBOOK-COMMENTS.md).</div>
                ) : (
                  <>
                    <p style={{ margin: '0 0 12px' }}>
                      <span className={`portal-chip ${facebook.enabled ? 'is-success' : 'is-muted'}`}>{facebook.enabled ? 'On' : 'Switched off'}</span>
                      <span className={`portal-chip ${facebook.subscribed ? 'is-success' : 'is-danger'}`} style={{ marginLeft: 8 }}>
                        {facebook.subscribed ? 'Page is sending us comments' : 'Page is not sending us comments yet'}
                      </span>
                      {!facebook.webhookSecretSet ? <span className="portal-chip is-danger" style={{ marginLeft: 8 }}>Webhook secret not set</span> : null}
                    </p>
                    {!facebook.subscribed && facebook.subscriptionError ? <p className="portal-muted">{facebook.subscriptionError}</p> : null}
                    <div className="portal-stat-grid" style={{ marginBottom: 12 }}>
                      <div className="portal-stat"><span>Messaged</span><h3>{facebook.sent}</h3><span className="portal-stat-note">{facebook.sentToday} today of {facebook.dailyCap} allowed</span></div>
                      <div className="portal-stat"><span>Skipped</span><h3>{facebook.skipped}</h3><span className="portal-stat-note">Links, replies to comments, repeat commenters</span></div>
                      <div className="portal-stat"><span>Failed</span><h3>{facebook.failed}</h3>{facebook.waiting ? <span className="portal-stat-note">{facebook.waiting} waiting to retry</span> : null}</div>
                    </div>
                  </>
                )}
                {facebookRows.length === 0 ? <div className="portal-empty-state">No comments yet.</div> : (
                  <div className="portal-list-stack">
                    {facebookRows.map((r) => (
                      <div key={r.id} className="portal-record">
                        <strong>{r.fromName || 'Someone'}</strong>
                        <span className={`portal-chip ${r.status === 'SENT' ? 'is-success' : r.status === 'FAILED' ? 'is-danger' : 'is-muted'}`} style={{ marginLeft: 8 }}>
                          {r.status === 'SENT' ? 'Messaged' : r.status === 'FAILED' ? 'Failed' : r.status === 'SKIPPED' ? 'Skipped' : 'Waiting'}
                        </span>
                        <p className="portal-muted">{formatDateTime(r.createdAt)}{r.message ? ` · "${r.message.slice(0, 80)}"` : ''}{r.detail ? ` · ${r.detail}` : ''}</p>
                      </div>
                    ))}
                  </div>
                )}
              </CollapseCard>
            ) : null}

            <CollapseCard title="Recent messages">
              <div className="portal-list-stack" style={{ marginTop: 12 }}>
                {history.length === 0 ? (
                  <div className="portal-empty-state">Nothing sent yet.</div>
                ) : history.map((h) => (
                  <div key={h.id} className="portal-record">
                    <div className="portal-list-row">
                      <div>
                        <strong>{h.customer ? `${h.customer.firstName} ${h.customer.lastName}`.trim() : h.phone}</strong>
                        <span className={`portal-chip ${h.status === 'SENT' ? 'is-success' : 'is-danger'}`} style={{ marginLeft: 8 }}>{h.status === 'SENT' ? 'Sent' : 'Failed'}</span>
                        <span className="portal-chip is-muted" style={{ marginLeft: 8 }}>{(SHORT as Record<string, string>)[h.kind] ?? ((h.kind as string) === 'REVIEW_REQUEST' ? 'Review request' : (h.kind as string) === 'FOLLOWUP_CART' ? 'Cart follow-up' : (h.kind as string) === 'FOLLOWUP_ORDER' ? 'Order follow-up' : h.kind)}</span>
                        {h.delivery ? (
                          <span className={`portal-chip ${h.delivery === 'failed' ? 'is-danger' : h.delivery === 'sent' ? 'is-muted' : 'is-success'}`} style={{ marginLeft: 8 }}>{DELIVERY_LABEL[h.delivery] ?? h.delivery}</span>
                        ) : null}
                        <p className="portal-muted">{h.phone} · {formatDateTime(h.createdAt)} · by {h.triggeredBy}{h.error ? ` · ${h.error}` : ''}{h.deliveryError ? ` · ${h.deliveryError}` : ''}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </CollapseCard>
          </PortalShell>
        </section>
      </main>
    </EliteLayout>
  );
}
