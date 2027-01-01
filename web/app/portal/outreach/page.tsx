"use client";

/**
 * WhatsApp outreach, in three tabs:
 *  - Results: what each message achieved (delivered, read, replies, STOPs, orders), see outreach-results.tsx.
 *  - Send: pick an approved message, pick who gets it (customers, or the subscribed people who messaged the shop), and send it
 *    through the WhatsApp Business number. Someone who already received a message is skipped unless "send again" is ticked.
 *  - Activity: the latest messages with their delivery reports, the people who messaged us, and the Facebook comment replies.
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
import { AUTO_KIND_LABELS, Audience, OutreachResults, countdown } from './outreach-results';
import '../sales-report/sales-report.css';
import './outreach.css';

type Kind = 'APP' | 'GROUP' | 'REVIEW' | 'GOOGLE_REVIEW' | 'SHOE_RANGE' | 'LOCATION' | 'JAMHURI' | 'CHRISTMAS' | 'NEW_YEAR';
type KindStatus = { kind: Kind; label: string; template: string; link: string | null; linkReady: boolean; fixedText?: boolean; nameOnly?: boolean };
type Offer = { code: string; endsAt: string | null; live: boolean };
type Status = { configured: boolean; kinds: KindStatus[]; offers?: Partial<Record<Kind, Offer>>; sendWindowOpen?: boolean; dailyCap?: number | null; sentToday?: number; capLeft?: number | null; capReserve?: number; limitTier?: string | null; limitSource?: 'meta' | 'fallback' };
type Tab = 'results' | 'send' | 'activity';
type ContactRecipient = { id: string; phone: string; name: string | null; subscribedAt: string; lastMessageAt: string; sent: Partial<Record<Kind, string>>; undeliverable?: Partial<Record<Kind, string>> };
/** undeliverable: messages Meta failed with 131026 or 131049, by code. They are not sent again unless forced. */
type Row = { id: string; title: string; sub: string; sent: Partial<Record<Kind, string>>; undeliverable: Partial<Record<Kind, string>> };
type Recipient = {
  id: string; firstName: string; lastName: string; email: string; phone: string;
  createdAt: string; sent: Partial<Record<Kind, string>>; undeliverable?: Partial<Record<Kind, string>>;
};
type SendResult = { customerId?: string; contactId?: string; name: string; phone: string | null; outcome: 'SENT' | 'FAILED' | 'SKIPPED'; detail?: string };
type Totals = { sent: number; failed: number; skipped: number; problems: SendResult[]; label: string; stopped?: boolean };
type HistoryRow = {
  id: string; kind: string; template: string; phone: string; status: 'SENT' | 'FAILED'; error?: string | null;
  delivery?: string | null; deliveryError?: string | null;
  triggeredBy: string; createdAt: string; customer?: { firstName: string; lastName: string } | null;
};

type ContactStats = {
  subscribed: number; stopped: number; trade: number; inSequence: number; finished: number; inMautic: number; mauticFailing: number; autoSubscribe: boolean;
  /** Owed a message with none due: the sequence stopped for them. */
  stuck?: number;
  /** Never sent the "you will get updates" notice: still retried hourly, or waiting for them to write again. */
  notToldRetrying?: number; notToldWaiting?: number;
};
type Contact = {
  id: string; phone: string; name: string | null; adHeadline: string | null; subscribed: boolean; unsubscribedReason: string | null;
  nextStep: number; nextStepAt: string | null; lastMessageAt: string; noticeSentAt: string | null; failures?: number;
};
type FacebookStatus = {
  enabled: boolean; configured: boolean; webhookSecretSet: boolean; pageId: string | null; subscribed: boolean; subscriptionError: string | null;
  sent: number; skipped: number; failed: number; waiting: number; sentToday: number; dailyCap: number;
};
type FacebookRow = { id: string; fromName: string | null; message: string | null; status: string; detail: string | null; createdAt: string };
const STEP_LABEL = ['the app', 'the group', 'the rating request'];
const DELIVERY_LABEL: Record<string, string> = { sent: 'Reached WhatsApp', delivered: 'Delivered', read: 'Read', failed: 'Not delivered' };

const SHORT: Record<Kind, string> = { APP: 'App', GROUP: 'Group', REVIEW: 'Rating', GOOGLE_REVIEW: 'Review', SHOE_RANGE: 'Range', LOCATION: 'Location', JAMHURI: 'Jamhuri offer', CHRISTMAS: 'Christmas offer', NEW_YEAR: 'New Year' };
/** The approved template text, as the customer sees it. {name} and {link} are filled per person. Fixed-text templates are not copied here. */
const PREVIEW: Partial<Record<Kind, string>> = {
  APP: 'Hi {name}, thanks for joining Drip Emporium. Order faster and track your pairs in our app: {link} See you in the app!',
  GROUP: 'Hi {name}, join the Drip Emporium WhatsApp group for new arrivals and offers before anyone else: {link} See you there!',
  REVIEW: 'Hi {name}, enjoying your Drip Emporium shoes? A quick rating on Google helps other shoppers find us: {link} Thank you!',
  JAMHURI: 'Hi {name}, happy Jamhuri Day from Drip Emporium! 🇰🇪 Get KES 500 off your order with code JAMHURI500 until midnight on Monday 14 December. Shop at https://dripemporium.store or show the code in our shop. Reply STOP to opt out.',
  CHRISTMAS: 'Hi {name}, merry Christmas from Drip Emporium! 🎄 Get KES 300 off every order with code XMAS300 until the end of 31 December. Shop at https://dripemporium.store or show the code in our shop. Reply STOP to opt out.',
  NEW_YEAR: "Hi {name}, Happy New Year from all of us at Drip Emporium! 🎉 Thank you for shopping with us in 2026. You made our year. We're stocking up on fresh sneakers and streetwear for 2027, and you'll be the first to know when they land. Shop anytime at dripemporium.store or just reply here and we'll help you pick your next pair.",
};
const BATCH = 25;
const TABS: Array<[Tab, string]> = [['results', 'Results'], ['send', 'Send a message'], ['activity', 'Activity']];

function kindState(k: KindStatus, offer?: Offer): { text: string; tone: 'is-good' | 'is-bad' | 'is-offer'; blocked: boolean } {
  if (offer) return offer.live
    ? { text: `Offer live · ${countdown(offer.endsAt) ?? 'no end date'}`, tone: 'is-offer', blocked: false }
    : { text: `${offer.code} not live`, tone: 'is-bad', blocked: true };
  if (!k.linkReady) return { text: 'Needs a link', tone: 'is-bad', blocked: true };
  return { text: k.fixedText ? 'Ready · fixed text' : 'Ready', tone: 'is-good', blocked: false };
}

function Preview({ k, offer }: { k: KindStatus; offer?: Offer }) {
  const text = PREVIEW[k.kind];
  const parts = text ? text.split(/(\{name\}|\{link\})/) : [];
  return (
    <aside className="ow-phone" aria-label="Message preview">
      <div className="ow-phone-head">What they will see</div>
      <div className="ow-bubble">
        {text ? parts.map((p, i) => (p === '{name}' ? <mark key={i}>Wanjiku</mark> : p === '{link}' ? <mark key={i}>{k.link ?? 'link not set'}</mark> : <span key={i}>{p}</span>)) : (
          <em>This message is fixed text approved in WhatsApp Manager. Everyone gets exactly the approved wording, with no name.</em>
        )}
        <time>10:24</time>
      </div>
      <div className="ow-phone-meta">
        <span>Template <code>{k.template}</code></span>
        {k.nameOnly || (!k.fixedText && text) ? <span>Highlighted parts are filled in for each person.</span> : null}
        {offer ? <span>Code {offer.code} {offer.live ? `works until ${formatDateTime(offer.endsAt)}` : 'is not live, so this cannot be sent'}.</span> : null}
        {!k.linkReady ? <span>Add the link under <Link href="/portal/content">Site content</Link> &gt; Footer first.</span> : null}
      </div>
    </aside>
  );
}

export default function OutreachPage() {
  const dialog = usePortalDialog();
  const [initialized, setInitialized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<AuthProfile | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [tab, setTabState] = useState<Tab>('results');
  const [kind, setKind] = useState<Kind>('APP');
  const [audience, setAudience] = useState<Audience>('customers');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [force, setForce] = useState(false);
  const [sending, setSending] = useState<{ done: number; total: number } | null>(null);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [resultsKey, setResultsKey] = useState(0);
  const [contactStats, setContactStats] = useState<ContactStats | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [facebook, setFacebook] = useState<FacebookStatus | null>(null);
  const [facebookRows, setFacebookRows] = useState<FacebookRow[]>([]);
  const [requeueing, setRequeueing] = useState(false);
  const [errorMessage, setErrorMessage] = useErrorState();
  const [, setFeedback] = useFeedbackState();

  const setTab = useCallback((next: Tab) => {
    setTabState(next);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', next);
    window.history.replaceState(null, '', url.toString());
  }, []);

  useEffect(() => {
    setToken(window.localStorage.getItem(TOKEN_KEY));
    const fromUrl = new URLSearchParams(window.location.search).get('tab');
    if (fromUrl === 'send' || fromUrl === 'activity' || fromUrl === 'results') setTabState(fromUrl);
    setInitialized(true);
  }, []);

  const loadContacts = useCallback(async (authToken: string) => {
    const [stats, page, fb, fbPage] = await Promise.all([
      apiRequest<ContactStats>('/whatsapp-contacts/stats', { method: 'GET' }, authToken).catch(() => null),
      apiRequest<ServerPage<Contact>>('/whatsapp-contacts?take=15', { method: 'GET' }, authToken).catch(() => null),
      apiRequest<FacebookStatus>('/facebook-comments/status', { method: 'GET' }, authToken).catch(() => null),
      apiRequest<ServerPage<FacebookRow>>('/facebook-comments?take=15', { method: 'GET' }, authToken).catch(() => null),
    ]);
    setContactStats(stats);
    setContacts(page?.items ?? []);
    setFacebook(fb);
    setFacebookRows(fbPage?.items ?? []);
  }, []);

  /** Puts one person, or everyone the onboarding sequence stopped for, back in line for their next message. */
  const requeue = async (id?: string) => {
    if (!token) return;
    setRequeueing(true);
    try {
      const out = await apiRequest<{ requeued: number }>(id ? `/whatsapp-contacts/${id}/requeue` : '/whatsapp-contacts/requeue', { method: 'POST' }, token);
      setFeedback(out.requeued ? `${out.requeued} back in line: the next message goes at the next check (every 10 minutes, 08:00 to 20:00).` : 'Nobody needed putting back.');
      await loadContacts(token);
    } catch (error) {
      setErrorMessage(error);
    } finally {
      setRequeueing(false);
    }
  };

  const loadStatus = useCallback(async (authToken: string) => {
    const st = await apiRequest<Status>('/whatsapp-outreach/status', { method: 'GET' }, authToken);
    setStatus(st);
    return st;
  }, []);

  const load = useCallback(async (authToken: string) => {
    setLoading(true);
    try {
      const [me, st] = await Promise.all([loadProfile(authToken), loadStatus(authToken)]);
      setProfile(me);
      // A live offer is what staff are most likely here for: start the send screen on it.
      const liveOffer = st.kinds.find((k) => st.offers?.[k.kind]?.live);
      if (liveOffer) setKind(liveOffer.kind);
      await loadContacts(authToken);
    } catch (error) {
      setErrorMessage(error);
    } finally {
      setLoading(false);
    }
  }, [loadContacts, loadStatus, setErrorMessage]);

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
  const pager = useServerPager<Recipient, Record<string, never>>({ fetchPage: (params) => fetchPage(params), filters: {}, enabled: Boolean(token) && tab === 'send' && audience === 'customers' });

  const fetchContactPage = useCallback(
    async (params: { skip: number; take: number; search: string }): Promise<ServerPage<ContactRecipient>> => {
      if (!token) return { items: [], total: 0, skip: params.skip, take: params.take };
      const query = new URLSearchParams({ skip: String(params.skip), take: String(params.take) });
      if (params.search) query.set('search', params.search);
      return apiRequest<ServerPage<ContactRecipient>>(`/whatsapp-outreach/contacts?${query}`, { method: 'GET' }, token);
    },
    [token],
  );
  const contactPager = useServerPager<ContactRecipient, Record<string, never>>({ fetchPage: (params) => fetchContactPage(params), filters: {}, enabled: Boolean(token) && tab === 'send' && audience === 'contacts' });

  const fetchHistory = useCallback(
    async (params: { skip: number; take: number }): Promise<ServerPage<HistoryRow>> => {
      if (!token) return { items: [], total: 0, skip: params.skip, take: params.take };
      return apiRequest<ServerPage<HistoryRow>>(`/whatsapp-outreach/history?skip=${params.skip}&take=${params.take}`, { method: 'GET' }, token);
    },
    [token],
  );
  const historyPager = useServerPager<HistoryRow, Record<string, never>>({ fetchPage: (params) => fetchHistory(params), filters: {}, enabled: Boolean(token) && tab === 'activity' });

  const activePager = audience === 'customers' ? pager : contactPager;
  const rows: Row[] = useMemo(
    () =>
      audience === 'customers'
        ? pager.items.map((r) => ({ id: r.id, title: `${r.firstName} ${r.lastName}`.trim() || r.email, sub: [r.phone, r.email].filter(Boolean).join(' · '), sent: r.sent, undeliverable: r.undeliverable ?? {} }))
        : contactPager.items.map((c) => ({ id: c.id, title: c.name || c.phone, sub: `${c.phone} · subscribed ${formatDateTime(c.subscribedAt)}`, sent: c.sent, undeliverable: c.undeliverable ?? {} })),
    [audience, pager.items, contactPager.items],
  );
  const noun = audience === 'customers' ? 'customer' : 'contact';
  const plural = (n: number) => `${n} ${noun}${n === 1 ? '' : 's'}`;

  const current = status?.kinds.find((k) => k.kind === kind);
  const offer = status?.offers?.[kind];
  const offerBlocked = Boolean(offer && !offer.live);
  const canSend = hasPermission(profile, 'customer.update');
  const names = useMemo(() => new Map(rows.map((r) => [r.id, r.title])), [rows]);
  // Offers and anything to the contacts list are marketing: they only go out 08:00 to 20:00 and count against Meta's messaging
  // limit (different people per rolling 24 hours). capLeft comes from the server, which keeps a reserve back for cart follow-ups.
  const marketing = audience === 'contacts' || Boolean(offer);
  const windowClosed = marketing && status?.sendWindowOpen === false;
  const capLeft = status?.capLeft ?? (status?.dailyCap ? Math.max(0, status.dailyCap - (status.sentToday ?? 0)) : null);

  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const selectPage = () => setSelected((prev) => new Set(Array.from(prev).concat(rows.filter((r) => (!r.sent[kind] && !r.undeliverable[kind]) || force).map((r) => r.id))));

  const selectUnsentFor = useCallback(async (forKind: Kind, forAudience: Audience, search?: string) => {
    if (!token) return;
    try {
      const query = new URLSearchParams({ kind: forKind });
      if (search) query.set('search', search);
      const path = forAudience === 'customers' ? '/whatsapp-outreach/unsent' : '/whatsapp-outreach/contacts/unsent';
      const out = await apiRequest<{ ids: string[]; capped: boolean }>(`${path}?${query}`, { method: 'GET' }, token);
      setSelected(new Set(out.ids));
      const label = status?.kinds.find((k) => k.kind === forKind)?.label;
      setFeedback(`${out.ids.length} ${forAudience === 'customers' ? 'customers' : 'contacts'} have not received "${label}" yet${out.capped ? ' (the first 1000 are selected)' : ''}.`);
    } catch (error) {
      setErrorMessage(error);
    }
  }, [token, status, setFeedback, setErrorMessage]);

  const sendRemaining = (forKind: string, forAudience: Audience) => {
    if (!status?.kinds.some((k) => k.kind === forKind)) return;
    setKind(forKind as Kind);
    setAudience(forAudience);
    setForce(false);
    setTotals(null);
    setTab('send');
    void selectUnsentFor(forKind as Kind, forAudience);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const send = async () => {
    if (!token || !current || selected.size === 0) return;
    const ok = await dialog.confirm({
      title: `Send "${current.label}" to ${plural(selected.size)}?`,
      message: (
        <>
          This sends a real WhatsApp message from the Drip Emporium number using the <strong>{current.template}</strong> template.
          {force ? ' People who already received it will get it again.' : ' Anyone who already received it is skipped.'}
          {marketing && capLeft !== null ? ` At most ${capLeft} more can go now under WhatsApp's messaging limit; the rest are skipped, to send later.` : ''}
        </>
      ),
      confirmLabel: 'Send now',
    });
    if (!ok) return;

    const ids = Array.from(selected);
    const run: Totals = { sent: 0, failed: 0, skipped: 0, problems: [], label: current.label };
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
      run.stopped = true;
      setErrorMessage(error);
    } finally {
      setSending(null);
      setTotals(run);
      setSelected(new Set());
      activePager.reload();
      setResultsKey((n) => n + 1);
      void loadStatus(token).catch(() => undefined);
    }
  };

  const problemGroups = useMemo(() => {
    const groups = new Map<string, SendResult[]>();
    for (const p of totals?.problems ?? []) {
      const key = `${p.outcome === 'FAILED' ? 'Failed' : 'Skipped'}: ${p.detail || 'no reason given'}`;
      groups.set(key, [...(groups.get(key) ?? []), p]);
    }
    return Array.from(groups.entries()).sort((a, b) => b[1].length - a[1].length);
  }, [totals]);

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

  const liveOffers = (status?.kinds ?? []).filter((k) => status?.offers?.[k.kind]?.live);
  const sendDisabledReason = !canSend ? 'You need permission to edit customers to send messages.'
    : !status?.configured ? 'WhatsApp is not connected on this server.'
    : !current?.linkReady ? 'This message has no link yet.'
    : offerBlocked ? `${offer?.code} is not live, so this offer cannot be sent.`
    : windowClosed ? 'Marketing messages go out between 08:00 and 20:00 Nairobi. Try again then.'
    : selected.size === 0 ? `Tick the ${noun}s to message, or use "Select everyone who has not had it".`
    : null;

  return (
    <EliteLayout active="portal">
      <main className="lp-main-content portal-main is-authenticated">
        <section className="lp-container portal-auth-section">
          <PortalShell
            active="outreach"
            pageSubtitle="Send WhatsApp messages and offers to customers and to people who messaged the shop, and see what each one achieved."
            email={profile.email}
            roleLabel={roleLabelFor(profile)}
            permissionCount={profile.permissions?.length || 0}
            canReadRbac={canReadRbacFor(profile)}
            canReadUsers={hasPermission(profile, 'user.read')}
            onLogout={() => { window.localStorage.removeItem(TOKEN_KEY); window.location.href = '/portal'; }}
            onRefresh={() => { if (token) { void load(token); setResultsKey((n) => n + 1); } }}
          >
            {errorMessage ? <article className="portal-card portal-error">{errorMessage}</article> : null}

            {status ? (
              <div className="ow-status">
                <div className="ow-status-item">
                  <span className={`ow-dot ${status.configured ? 'is-good' : 'is-bad'}`} aria-hidden />
                  <div><strong>WhatsApp</strong><span>{status.configured ? 'Connected' : 'Not connected: set WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN'}</span></div>
                </div>
                <div className="ow-status-item">
                  <span className={`ow-dot ${status.sendWindowOpen ? 'is-good' : 'is-warn'}`} aria-hidden />
                  <div><strong>Marketing hours</strong><span>{status.sendWindowOpen ? 'Open until 20:00' : 'Closed · opens 08:00 Nairobi'}</span></div>
                </div>
                {status.dailyCap ? (
                  <div className="ow-status-item ow-status-cap">
                    <div style={{ width: '100%' }}>
                      <strong>WhatsApp limit, last 24 hours</strong>
                      <span title={`${status.limitSource === 'meta' ? `Meta's limit (${status.limitTier})` : 'Meta could not be asked: the set fallback'}. People messaged in the last 24 hours, of the limit.${status.capReserve ? ` ${status.capReserve} are kept for cart follow-ups.` : ''}`}>{status.sentToday ?? 0} of {status.dailyCap}{status.limitSource === 'meta' ? '' : ' (fallback)'} · {capLeft} left now</span>
                      <div className="ow-cap-track"><div className={`ow-cap-fill${capLeft === 0 ? ' is-full' : ''}`} style={{ width: `${Math.min(100, ((status.sentToday ?? 0) / status.dailyCap) * 100)}%` }} /></div>
                    </div>
                  </div>
                ) : null}
                {liveOffers.map((k) => {
                  const o = status.offers![k.kind]!;
                  return (
                    <div key={k.kind} className="ow-status-item">
                      <span className="ow-dot is-good" aria-hidden />
                      <div><strong>{o.code} live</strong><span>{countdown(o.endsAt) ?? 'No end date'}</span></div>
                    </div>
                  );
                })}
              </div>
            ) : null}

            <div className="portal-tabs ow-tabs" role="tablist" aria-label="Outreach">
              {TABS.map(([value, label]) => (
                <button key={value} type="button" role="tab" aria-selected={tab === value} className={tab === value ? 'is-active' : ''} onClick={() => setTab(value)}>
                  {label}
                  {value === 'send' && selected.size ? <span className="ow-tab-count">({selected.size})</span> : null}
                </button>
              ))}
            </div>

            {tab === 'results' && status ? (
              <OutreachResults
                token={token}
                kinds={status.kinds.map((k) => ({ kind: k.kind, label: k.label }))}
                defaultKind={liveOffers[0]?.kind ?? 'ALL'}
                refreshKey={resultsKey}
                onSendRemaining={sendRemaining}
              />
            ) : null}

            {tab === 'send' ? (
              <>
                <article className="portal-card">
                  <div className="ow-step-head"><span className="ow-step-num">1</span><h2>Choose the message</h2></div>
                  <div className="ow-compose">
                    <div className="ow-kinds">
                      {status?.kinds.map((k) => {
                        const state = kindState(k, status.offers?.[k.kind]);
                        return (
                          <button key={k.kind} type="button" aria-pressed={kind === k.kind} className={`ow-kind${state.blocked ? ' is-blocked' : ''}`}
                            onClick={() => { setKind(k.kind); setSelected(new Set()); setTotals(null); }}>
                            <strong>{k.label}</strong>
                            <span className={`ow-kind-state ${state.tone}`}>{state.text}</span>
                            <small>{k.nameOnly ? 'Uses their first name' : k.fixedText ? 'Same text for everyone' : 'Uses their first name and a link'}</small>
                          </button>
                        );
                      })}
                    </div>
                    {current ? <Preview k={current} offer={offer} /> : null}
                  </div>
                </article>

                <article className="portal-card ow-listcard">
                  <div className="ow-step-head"><span className="ow-step-num">2</span><h2>Choose who gets it</h2></div>
                  <div className="ow-audience" role="tablist" aria-label="Who to message">
                    {(['customers', 'contacts'] as Audience[]).map((a) => (
                      <button key={a} type="button" role="tab" aria-selected={audience === a} onClick={() => { setAudience(a); setSelected(new Set()); }}>
                        {a === 'customers' ? 'Customers' : 'People who messaged us'}
                        {a === 'customers' && pager.total ? <span>{pager.total}</span> : null}
                        {a === 'contacts' && contactStats ? <span>{contactStats.subscribed}</span> : null}
                      </button>
                    ))}
                  </div>
                  <p className="portal-muted" style={{ margin: '0 0 12px' }}>
                    {audience === 'customers'
                      ? 'Customers with a phone number. The chips show which messages each one already has.'
                      : 'Only people still subscribed: anyone who replied STOP and every reseller, wholesaler or supplier is left out.'}
                  </p>

                  <div className="ow-pick">
                    <div className="ow-pick-actions">
                      <button type="button" className="portal-primary-btn" onClick={() => void selectUnsentFor(kind, audience, activePager.search)}>Select everyone who has not had it</button>
                      <button type="button" className="portal-ghost-btn" onClick={selectPage}>Select this page</button>
                      <button type="button" className="portal-ghost-btn" onClick={() => setSelected(new Set())} disabled={selected.size === 0}>Clear{selected.size ? ` (${selected.size})` : ''}</button>
                    </div>
                    <label className="portal-check" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input type="checkbox" checked={force} onChange={(event) => setForce(event.target.checked)} />
                      <span>Send again to {noun}s who already have it</span>
                    </label>
                  </div>

                  <div className="list-toolbar">
                    {audience === 'customers'
                      ? <ServerListSearch pager={pager} placeholder="Search name, phone or email…" />
                      : <ServerListSearch pager={contactPager} placeholder="Search name or phone…" />}
                  </div>

                  {!activePager.loading && rows.length === 0 ? (
                    <div className="portal-empty-state">{activePager.search ? `No ${noun}s match.` : audience === 'customers' ? 'No customers with a phone number.' : 'Nobody is subscribed yet.'}</div>
                  ) : (
                    <div className="ow-people" style={{ opacity: activePager.loading ? 0.6 : 1 }}>
                      {rows.map((r) => {
                        const had = Boolean(r.sent[kind]);
                        const blockedCode = had ? undefined : r.undeliverable[kind];
                        const on = selected.has(r.id);
                        return (
                          <label key={r.id} className={`ow-person${on ? ' is-on' : ''}${(had || blockedCode) && !force ? ' is-had' : ''}`}>
                            <input type="checkbox" checked={on} onChange={() => toggle(r.id)} />
                            <div style={{ minWidth: 0 }}>
                              <div className="ow-person-name">{r.title}</div>
                              <div className="ow-person-sub">{r.sub}</div>
                            </div>
                            <div className="ow-person-chips">
                              {had ? <span className="portal-chip is-dense is-active" title={`Sent ${formatDateTime(r.sent[kind])}`}>Has it</span> : null}
                              {blockedCode ? (
                                <span className="portal-chip is-dense is-muted" title={blockedCode === '131026' ? "Meta reported this number can't receive it (131026). Not sent again unless you force it." : 'Meta held it back to limit marketing to this number (131049). Not sent again unless you force it.'}>
                                  Can't deliver ({blockedCode})
                                </span>
                              ) : null}
                              {(Object.keys(SHORT) as Kind[]).filter((k) => k !== kind && r.sent[k]).map((k) => (
                                <span key={k} className="portal-chip is-dense is-muted" title={`Sent ${formatDateTime(r.sent[k])}`}>{SHORT[k]}</span>
                              ))}
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                  {audience === 'customers' ? <ServerListPager pager={pager} noun="customers" /> : <ServerListPager pager={contactPager} noun="contacts" />}
                </article>

                {totals ? (
                  <article className="portal-card">
                    <div className="ow-step-head"><h2>{totals.stopped ? 'Sending stopped part-way' : 'Sent'}: {totals.label}</h2></div>
                    <div className="srp-tiles" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
                      <div className="srp-tile"><span className="srp-tile-label">Sent</span><span className="srp-tile-value">{totals.sent}</span><span className="srp-tile-note">Accepted by WhatsApp</span></div>
                      <div className="srp-tile"><span className="srp-tile-label">Failed</span><span className="srp-tile-value">{totals.failed}</span><span className="srp-tile-note">Can be retried</span></div>
                      <div className="srp-tile"><span className="srp-tile-label">Skipped</span><span className="srp-tile-value">{totals.skipped}</span><span className="srp-tile-note">Already had it, STOP, trade or the daily limit</span></div>
                    </div>
                    {problemGroups.length ? (
                      <div className="ow-result-groups">
                        {problemGroups.map(([reason, list]) => (
                          <details key={reason}>
                            <summary>{reason} · {list.length}</summary>
                            <ul>
                              {list.slice(0, 50).map((p) => (
                                <li key={p.customerId ?? p.contactId}>{names.get(p.customerId ?? p.contactId ?? '') || p.name} ({p.phone ?? 'no number'})</li>
                              ))}
                              {list.length > 50 ? <li>and {list.length - 50} more</li> : null}
                            </ul>
                          </details>
                        ))}
                      </div>
                    ) : null}
                    <div className="portal-action-row" style={{ marginTop: 12 }}>
                      <button type="button" className="portal-ghost-btn" onClick={() => setTab('results')}>See delivery and read results</button>
                    </div>
                    <p className="ow-note">&ldquo;Sent&rdquo; means WhatsApp accepted it. Delivered and read reports arrive over the next minutes and show under Results.</p>
                  </article>
                ) : null}

                <div className="ow-sendbar">
                  <div className="ow-sendbar-text">
                    <strong>{selected.size ? plural(selected.size) : `No ${noun}s`} selected</strong> · {current?.label}
                    {sendDisabledReason && selected.size ? <small className="is-bad">{sendDisabledReason}</small>
                      : marketing && capLeft !== null ? <small className={capLeft < selected.size ? 'is-bad' : ''}>{capLeft} more can go now{capLeft < selected.size ? `; ${selected.size - capLeft} will be skipped, to send later` : ''}.</small>
                      : <small>{sendDisabledReason ?? (force ? 'People who already have it get it again.' : 'Anyone who already has it is skipped.')}</small>}
                  </div>
                  <button type="button" className="portal-primary-btn" onClick={() => void send()} disabled={Boolean(sendDisabledReason) || sending !== null}>
                    {sending ? `Sending ${sending.done} of ${sending.total}…` : `Send to ${plural(selected.size)}`}
                  </button>
                  {sending ? <div className="ow-progress" role="progressbar" aria-valuemin={0} aria-valuemax={sending.total} aria-valuenow={sending.done}><div style={{ width: `${(sending.done / Math.max(1, sending.total)) * 100}%` }} /></div> : null}
                </div>
              </>
            ) : null}

            {tab === 'activity' ? (
              <>
                <article className="portal-card ow-listcard">
                  <h2 style={{ marginTop: 0 }}>Latest messages</h2>
                  <p className="portal-muted" style={{ marginTop: 0 }}>Every WhatsApp message the shop sent, newest first, with WhatsApp&apos;s latest report on it.</p>
                  {!historyPager.loading && historyPager.items.length === 0 ? <div className="portal-empty-state">Nothing sent yet.</div> : (
                    <div className="ow-table-wrap">
                      <table className="ow-table">
                        <thead><tr><th>To</th><th>Message</th><th>Result</th><th>When</th><th>By</th></tr></thead>
                        <tbody>
                          {historyPager.items.map((h) => (
                            <tr key={h.id}>
                              <td><strong>{h.customer ? `${h.customer.firstName} ${h.customer.lastName}`.trim() : h.phone}</strong>{h.customer ? <span className="ow-hint">{h.phone}</span> : null}</td>
                              <td>{(SHORT as Record<string, string>)[h.kind] ?? AUTO_KIND_LABELS[h.kind] ?? h.kind}</td>
                              <td>
                                {h.status === 'FAILED' ? <span className="portal-chip is-dense is-danger">Refused</span> : h.delivery ? (
                                  <span className={`portal-chip is-dense ${h.delivery === 'failed' ? 'is-danger' : h.delivery === 'sent' ? 'is-muted' : 'is-success'}`}>{DELIVERY_LABEL[h.delivery] ?? h.delivery}</span>
                                ) : <span className="portal-chip is-dense is-muted">Accepted</span>}
                                {h.error || h.deliveryError ? <span className="ow-hint">{h.error || h.deliveryError}</span> : null}
                              </td>
                              <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(h.createdAt)}</td>
                              <td>{h.triggeredBy}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <ServerListPager pager={historyPager} noun="messages" />
                </article>

                {contactStats ? (
                  <CollapseCard title="People who messaged us" summary={`${contactStats.subscribed} subscribed`} defaultOpen>
                    <p className="portal-muted" style={{ margin: '4px 0 12px' }}>
                      Anyone who writes to the shop&apos;s WhatsApp number is told they will receive updates and can reply STOP to opt out, then gets the
                      app, group and rating messages a day or more apart, between 08:00 and 20:00. Resellers, wholesalers and suppliers are recorded but never messaged.
                      {contactStats.autoSubscribe ? '' : ' Automatic subscription is switched off on this server.'}
                    </p>
                    {contactStats.stuck ? (
                      <div className="srp-alert" style={{ marginBottom: 10 }}>
                        <span>
                          <strong>{contactStats.stuck} {contactStats.stuck === 1 ? 'person has' : 'people have'} stopped getting the onboarding messages</strong> after
                          repeated failures. Put them back in line once the cause is fixed (billing, a template, the links); each gets their next message at the next check.
                        </span>
                        {canSend ? (
                          <button type="button" className="portal-ghost-btn" disabled={requeueing} onClick={() => void requeue()}>
                            {requeueing ? 'Putting back…' : `Put ${contactStats.stuck} back in line`}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                    {contactStats.notToldRetrying || contactStats.notToldWaiting ? (
                      <div className="srp-alert" style={{ marginBottom: 10 }}>
                        <span>
                          <strong>{(contactStats.notToldRetrying ?? 0) + (contactStats.notToldWaiting ?? 0)} never received the &ldquo;you will get updates&rdquo; message</strong>, so
                          they get no onboarding messages yet.
                          {contactStats.notToldRetrying ? ` ${contactStats.notToldRetrying} wrote in the last day and are retried every hour.` : ''}
                          {contactStats.notToldWaiting ? ` ${contactStats.notToldWaiting} wrote more than a day ago: WhatsApp only allows that message within 24 hours of theirs, so they are told when they next write.` : ''}
                        </span>
                      </div>
                    ) : null}
                    <div className="portal-stat-grid" style={{ marginBottom: 12 }}>
                      <div className="portal-stat"><span>Subscribed</span><h3>{contactStats.subscribed}</h3><span className="portal-stat-note">{contactStats.inSequence} still getting messages, {contactStats.finished} finished{contactStats.stuck ? `, ${contactStats.stuck} stopped` : ''}</span></div>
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
                                <td>
                                  {!c.subscribed ? '—'
                                    : c.nextStep >= STEP_LABEL.length ? 'Finished'
                                    : !c.noticeSentAt ? 'Waits for the notice'
                                    : c.nextStepAt ? `${STEP_LABEL[c.nextStep]}, ${formatDateTime(c.nextStepAt)}`
                                    : <span className="portal-chip is-dense is-danger" title={c.failures ? `${c.failures} failed attempts` : undefined}>Stopped before {STEP_LABEL[c.nextStep]}</span>}
                                </td>
                                <td>{formatDateTime(c.lastMessageAt)}</td>
                                <td>
                                  {c.subscribed && canSend && c.noticeSentAt && c.nextStep < STEP_LABEL.length && !c.nextStepAt ? (
                                    <button type="button" className="portal-inline-btn" style={{ marginRight: 6 }} disabled={requeueing} onClick={() => void requeue(c.id)}>Try again</button>
                                  ) : null}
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
                  <CollapseCard title="Facebook comments" summary={facebook.configured ? `${facebook.sent} messaged` : 'Not set up'}>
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
              </>
            ) : null}
          </PortalShell>
        </section>
      </main>
    </EliteLayout>
  );
}
