"use client";

/**
 * Marketing, Push notifications: write a message for the Drip Emporium app, send it to the owner's phone as a test, confirm it arrived,
 * then send the same message to everyone with the app or to a segment. The server refuses a group send of any content that has not had a
 * confirmed test in the last 24 hours (backend/src/push), so this page only mirrors that rule.
 */

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { EliteLayout } from '../../components/elite-layout';
import { PortalShell } from '../components/portal-shell';
import { useErrorState, useFeedbackState } from '../components/notifications';
import {
  AuthProfile, TOKEN_KEY, apiRequest, canReadRbacFor, formatDateTime, hasPermission, loadProfile, roleLabelFor,
} from '../accounting/lib';

type Settings = {
  orderUpdates: boolean; testEmail: string | null; testEmailIsDefault: boolean; testDevices: number; devices: number; signedIn: number;
  configured: boolean; configurationProblem: string | null;
};
type Audience = { key: string; label: string; hint: string; devices: number };
type Campaign = {
  id: string; kind: 'TEST' | 'BROADCAST' | 'ORDER'; title: string; body: string; imageUrl: string | null; link: string | null; audience: string;
  targeted: number; sent: number; failed: number; error: string | null; confirmedAt: string | null; createdBy: string; createdAt: string;
};
type Draft = { title: string; body: string; imageUrl: string; link: string };

const TITLE_MAX = 65;
const BODY_MAX = 240;
const EMPTY: Draft = { title: '', body: '', imageUrl: '', link: '' };
const STORE_LINK = /^https:\/\/(www\.)?dripemporium\.store(\/|$)/i;

const errorText = (e: unknown) => {
  const raw = e instanceof Error ? e.message : String(e);
  try { const m = JSON.parse(raw)?.message; return Array.isArray(m) ? m.join(' ') : m || raw; } catch { return raw; }
};

/** What the server will also say no to, shown before sending. */
function problems(d: Draft): string[] {
  const out: string[] = [];
  if (!d.title.trim()) out.push('Write a title.');
  if (d.title.trim().length > TITLE_MAX) out.push(`Title: ${TITLE_MAX} characters at most.`);
  if (!d.body.trim()) out.push('Write the message.');
  if (d.body.trim().length > BODY_MAX) out.push(`Message: ${BODY_MAX} characters at most.`);
  if (d.imageUrl.trim() && !/^https:\/\//i.test(d.imageUrl.trim())) out.push('The image must be an https:// address.');
  if (d.link.trim() && !STORE_LINK.test(d.link.trim())) out.push('The link must be a page on https://dripemporium.store.');
  return out;
}

const content = (d: Draft) => ({
  title: d.title.trim(), body: d.body.trim(), ...(d.imageUrl.trim() ? { imageUrl: d.imageUrl.trim() } : {}), ...(d.link.trim() ? { link: d.link.trim() } : {}),
});

function audienceLabel(key: string, audiences: Audience[]) {
  if (key === 'test') return 'Test (owner’s phone)';
  return audiences.find((a) => a.key === key)?.label ?? key;
}

export function PushView() {
  const [initialized, setInitialized] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<AuthProfile | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [audiences, setAudiences] = useState<Audience[]>([]);
  const [history, setHistory] = useState<Campaign[]>([]);
  const [orderUpdates, setOrderUpdates] = useState<{ pushes: number; phones: number } | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [audience, setAudience] = useState('all');
  const [lastTest, setLastTest] = useState<Campaign | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [armed, setArmed] = useState(false);
  const [testEmail, setTestEmail] = useState('');
  const [busy, setBusy] = useState<'test' | 'confirm' | 'send' | 'email' | null>(null);
  const [errorMessage, setErrorMessage] = useErrorState();
  const [feedback, setFeedback] = useFeedbackState();

  useEffect(() => {
    const saved = window.localStorage.getItem(TOKEN_KEY);
    setToken(saved);
    setInitialized(true);
    if (saved) void loadProfile(saved).then(setProfile).catch(() => setProfile(null));
  }, []);

  const load = useCallback(async (authToken: string) => {
    try {
      const [s, a, h] = await Promise.all([
        apiRequest<Settings>('/push/settings', { method: 'GET' }, authToken),
        apiRequest<Audience[]>('/push/audiences', { method: 'GET' }, authToken),
        apiRequest<{ items: Campaign[]; orderUpdates: { pushes: number; phones: number } }>('/push/history?limit=60', { method: 'GET' }, authToken),
      ]);
      setSettings(s);
      setTestEmail(s.testEmailIsDefault ? '' : s.testEmail ?? '');
      setAudiences(a);
      setHistory(h.items);
      setOrderUpdates(h.orderUpdates);
    } catch (error) {
      setErrorMessage(error);
    }
  }, [setErrorMessage]);

  useEffect(() => { if (token) void load(token); }, [token, load]);

  const issues = useMemo(() => problems(draft), [draft]);
  const draftKey = JSON.stringify(content(draft));

  // Any edit after a test means the test no longer vouches for what is on screen.
  useEffect(() => {
    setArmed(false);
    if (!token || issues.length) { setUnlocked(false); return; }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      apiRequest<{ unlocked: boolean }>('/push/unlock-status', { method: 'POST', body: draftKey }, token)
        .then((r) => { if (!cancelled) setUnlocked(r.unlocked); })
        .catch(() => { if (!cancelled) setUnlocked(false); });
    }, 300);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [draftKey, token, issues.length]);

  function onLogout() {
    window.localStorage.removeItem(TOKEN_KEY);
    window.location.href = '/portal';
  }

  if (!initialized || (token && !profile)) {
    return (
      <EliteLayout active="portal"><main className="lp-main-content portal-main"><section className="lp-container" style={{ paddingTop: 72 }}>
        <article className="portal-card portal-loading">Loading...</article>
      </section></main></EliteLayout>
    );
  }
  if (!token || !profile) {
    return (
      <EliteLayout active="portal"><main className="lp-main-content portal-main"><section className="lp-container" style={{ paddingTop: 72 }}>
        <article className="portal-card">
          <h2>Authentication required</h2>
          <Link href="/portal" className="portal-primary-btn" style={{ display: 'inline-flex', width: 'fit-content' }}>Go to Portal Login</Link>
        </article>
      </section></main></EliteLayout>
    );
  }

  const canRead = hasPermission(profile, 'push-campaign.read');
  const canSend = hasPermission(profile, 'push-campaign.create');
  const canEditSettings = hasPermission(profile, 'push-setting.update');
  const sameAsTest = lastTest && JSON.stringify(content({ title: lastTest.title, body: lastTest.body, imageUrl: lastTest.imageUrl ?? '', link: lastTest.link ?? '' })) === draftKey;
  const chosen = audiences.find((a) => a.key === audience);

  async function onTest() {
    setBusy('test');
    try {
      const result = await apiRequest<Campaign>('/push/test', { method: 'POST', body: draftKey }, token!);
      setLastTest(result);
      if (result.sent > 0) setFeedback(`Test sent to ${result.sent} phone${result.sent === 1 ? '' : 's'} signed in as ${settings?.testEmail}. Check the phone, then confirm below.`);
      else setErrorMessage(`The test did not reach a phone: ${result.error ?? 'unknown error'}`);
      await load(token!);
    } catch (error) {
      setErrorMessage(errorText(error));
    } finally {
      setBusy(null);
    }
  }

  async function onConfirm() {
    if (!lastTest) return;
    setBusy('confirm');
    try {
      const confirmed = await apiRequest<Campaign>(`/push/test/${lastTest.id}/confirm`, { method: 'POST' }, token!);
      setLastTest(confirmed);
      setUnlocked(true);
      setFeedback('Confirmed. You can now send this exact message to a group for the next 24 hours.');
      await load(token!);
    } catch (error) {
      setErrorMessage(errorText(error));
    } finally {
      setBusy(null);
    }
  }

  async function onSend() {
    if (!armed) { setArmed(true); return; }
    setBusy('send');
    setArmed(false);
    try {
      const result = await apiRequest<Campaign>('/push/send', { method: 'POST', body: JSON.stringify({ ...content(draft), audience }) }, token!);
      if (result.error && !result.sent) setErrorMessage(`Not sent: ${result.error}`);
      else setFeedback(audience === 'all' ? `Sent to everyone with the app (about ${result.targeted} phones).` : `Sent to ${result.sent} of ${result.targeted} phones.`);
      setDraft(EMPTY);
      setLastTest(null);
      await load(token!);
    } catch (error) {
      setErrorMessage(errorText(error));
    } finally {
      setBusy(null);
    }
  }

  async function onSaveTestEmail() {
    setBusy('email');
    try {
      const saved = await apiRequest<Settings>('/push/settings', { method: 'PUT', body: JSON.stringify({ testEmail: testEmail.trim() || null }) }, token!);
      setSettings(saved);
      setFeedback(`Tests now go to phones signed in as ${saved.testEmail ?? 'nobody'}.`);
    } catch (error) {
      setErrorMessage(errorText(error));
    } finally {
      setBusy(null);
    }
  }

  return (
    <EliteLayout active="portal">
      <main className="lp-main-content portal-main is-authenticated">
        <section className="lp-container portal-auth-section">
          <PortalShell
            tourUserId={profile.id}
            tourPermissions={profile.permissions || []}
            tourIsAdmin={profile.role === 'ADMIN' || (profile.roles || []).some((r: { name: string }) => r.name === 'ADMIN')}
            active="push"
            pageTitle="Push notifications"
            pageSubtitle="Messages to the Drip Emporium app. Test on your own phone first, then send to everyone or a group."
            email={profile.email}
            roleLabel={roleLabelFor(profile)}
            permissionCount={profile.permissions?.length || 0}
            canReadRbac={canReadRbacFor(profile)}
            onLogout={onLogout}
          >
            {errorMessage ? <article className="portal-card portal-error">{errorMessage}</article> : null}
            {feedback ? <article className="portal-card portal-success">{feedback}</article> : null}
            {!canRead ? (
              <article className="portal-card"><p className="portal-muted" style={{ margin: 0 }}>Your role cannot see push notifications.</p></article>
            ) : !settings ? (
              <article className="portal-card portal-loading">Loading...</article>
            ) : (
              <>
                {!settings.configured ? (
                  <article className="portal-card portal-error">Push is not connected on this server: {settings.configurationProblem ?? 'no Firebase service account.'}</article>
                ) : null}

                <article className="portal-card" style={{ marginBottom: 20 }}>
                  <div className="portal-card-header-row">
                    <h2 style={{ margin: 0 }}>Write a message</h2>
                    <span className="portal-muted">{settings.devices} phone{settings.devices === 1 ? '' : 's'} with the app, {settings.signedIn} signed in</span>
                  </div>
                  <div className="portal-entity-form" style={{ marginTop: 14 }}>
                    <label>
                      <span>Title ({draft.title.trim().length}/{TITLE_MAX})</span>
                      <input value={draft.title} maxLength={TITLE_MAX + 20} disabled={!canSend} placeholder="New Jordan 4s just landed" onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
                    </label>
                    <label>
                      <span>Message ({draft.body.trim().length}/{BODY_MAX})</span>
                      <textarea rows={3} value={draft.body} disabled={!canSend} placeholder="Sizes 40 to 45, while they last." onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
                    </label>
                    <div className="portal-entity-grid-2 is-pairs">
                      <label>
                        <span>Image (optional, https)</span>
                        <input value={draft.imageUrl} disabled={!canSend} placeholder="https://…/photo.jpg" onChange={(e) => setDraft({ ...draft, imageUrl: e.target.value })} />
                      </label>
                      <label>
                        <span>Opens (optional)</span>
                        <input value={draft.link} disabled={!canSend} placeholder="https://dripemporium.store/shop/…" onChange={(e) => setDraft({ ...draft, link: e.target.value })} />
                      </label>
                    </div>
                    <p className="portal-muted" style={{ margin: 0 }}>
                      A product, category, brand or the shop opens in the app; any other store page opens in the app’s browser. With no link, a tap just opens the app.
                    </p>
                    {draft.title || draft.body ? (
                      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: 12, borderRadius: 12, background: 'rgba(0,0,0,0.04)', maxWidth: 420 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <strong style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{draft.title || 'Title'}</strong>
                          <span style={{ fontSize: 14 }}>{draft.body || 'Message'}</span>
                        </div>
                        {/^https:\/\//i.test(draft.imageUrl.trim()) ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={draft.imageUrl.trim()} alt="" style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 8 }} />
                        ) : null}
                      </div>
                    ) : null}
                    {issues.length && (draft.title || draft.body || draft.imageUrl || draft.link) ? (
                      <p className="portal-error" style={{ margin: 0 }}>{issues.join(' ')}</p>
                    ) : null}
                  </div>
                </article>

                {canSend ? (
                  <article className="portal-card" style={{ marginBottom: 20 }}>
                    <h2 style={{ marginTop: 0 }}>1. Test on your phone</h2>
                    <p className="portal-muted">
                      Goes to every phone signed in to the app as <strong>{settings.testEmail ?? 'nobody (set OWNER_EMAIL or a test email below)'}</strong>
                      {' '}({settings.testDevices} now). Sign in to the app with that email if the count is 0.
                    </p>
                    <div className="portal-action-row">
                      <button type="button" className="portal-primary-btn" disabled={busy !== null || issues.length > 0 || !settings.configured} onClick={() => void onTest()}>
                        {busy === 'test' ? 'Sending…' : 'Send test'}
                      </button>
                      {lastTest && sameAsTest && lastTest.sent > 0 && !lastTest.confirmedAt ? (
                        <button type="button" className="portal-inline-btn" disabled={busy !== null} onClick={() => void onConfirm()}>
                          {busy === 'confirm' ? 'Saving…' : 'It arrived on my phone'}
                        </button>
                      ) : null}
                    </div>

                    <h2 style={{ marginTop: 24 }}>2. Send to a group</h2>
                    {!unlocked ? (
                      <p className="portal-muted">Locked until a test of exactly this message arrives on your phone and you confirm it. Changing a word needs a new test.</p>
                    ) : (
                      <p className="portal-success" style={{ padding: '8px 12px', borderRadius: 8 }}>Unlocked: this exact message was tested and confirmed.</p>
                    )}
                    <div className="portal-entity-form">
                      <label>
                        <span>Who gets it</span>
                        <select value={audience} onChange={(e) => { setAudience(e.target.value); setArmed(false); }} disabled={!unlocked}>
                          {audiences.map((a) => <option key={a.key} value={a.key}>{a.label} ({a.devices})</option>)}
                        </select>
                      </label>
                      {chosen ? <p className="portal-muted" style={{ margin: 0 }}>{chosen.hint}</p> : null}
                    </div>
                    <div className="portal-action-row" style={{ marginTop: 14 }}>
                      <button type="button" className="portal-primary-btn" disabled={!unlocked || busy !== null || issues.length > 0 || !chosen?.devices} onClick={() => void onSend()}>
                        {busy === 'send' ? 'Sending…' : armed ? `Tap again to send to ${chosen?.devices ?? 0} phones` : `Send to ${chosen?.label.toLowerCase() ?? 'group'}`}
                      </button>
                      {armed ? <button type="button" className="portal-inline-btn" onClick={() => setArmed(false)}>Cancel</button> : null}
                    </div>
                  </article>
                ) : null}

                <article className="portal-card" style={{ marginBottom: 20 }}>
                  <h2 style={{ marginTop: 0 }}>Sent</h2>
                  {orderUpdates ? (
                    <p className="portal-muted">
                      Order updates in the last 7 days: {orderUpdates.pushes} to {orderUpdates.phones} phone{orderUpdates.phones === 1 ? '' : 's'}.
                      {' '}They are {settings.orderUpdates ? 'on' : 'off'}; switch them on the <Link href="/portal/notifications">Notifications</Link> page.
                    </p>
                  ) : null}
                  {history.length === 0 ? <p className="portal-muted">Nothing sent yet.</p> : (
                    <div className="portal-list-stack">
                      {history.map((c) => (
                        <div key={c.id} className="portal-record">
                          <div className="portal-list-row">
                            <div>
                              <strong>{c.title}</strong>
                              <p style={{ margin: '2px 0 4px' }}>{c.body}</p>
                              <p className="portal-muted" style={{ margin: 0, fontSize: 13 }}>
                                {formatDateTime(c.createdAt)} · {audienceLabel(c.audience, audiences)} · by {c.createdBy}
                                {c.link ? <> · <a href={c.link} target="_blank" rel="noopener noreferrer">link</a></> : null}
                              </p>
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-end' }}>
                              <span className={c.failed && !c.sent ? 'portal-chip is-danger' : c.failed ? 'portal-chip is-muted' : 'portal-chip is-success'}>
                                {c.audience === 'all' && c.sent ? `sent to topic (~${c.targeted})` : `${c.sent}/${c.targeted} sent`}
                              </span>
                              {c.kind === 'TEST' ? <span className="portal-chip is-dense">{c.confirmedAt ? 'test, confirmed' : 'test'}</span> : null}
                              {c.error ? <span className="portal-muted" style={{ fontSize: 12, maxWidth: 260, textAlign: 'right' }}>{c.error}</span> : null}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </article>

                {canEditSettings ? (
                  <article className="portal-card">
                    <h2 style={{ marginTop: 0 }}>Test phone</h2>
                    <p className="portal-muted">Tests go to phones signed in to the app with this email. Leave empty for the owner’s email{settings.testEmailIsDefault && settings.testEmail ? ` (${settings.testEmail})` : ''}.</p>
                    <div className="portal-action-row">
                      <input type="email" value={testEmail} placeholder={settings.testEmailIsDefault ? settings.testEmail ?? 'owner@example.com' : 'owner@example.com'} onChange={(e) => setTestEmail(e.target.value)} style={{ maxWidth: 320 }} />
                      <button type="button" className="portal-inline-btn" disabled={busy !== null} onClick={() => void onSaveTestEmail()}>{busy === 'email' ? 'Saving…' : 'Save'}</button>
                    </div>
                  </article>
                ) : null}
              </>
            )}
          </PortalShell>
        </section>
      </main>
    </EliteLayout>
  );
}
