"use client";

/**
 * The frame shared by the stock screens (adjust, value, sourcing): sign-in check, profile, and the portal shell.
 * Kept small so each screen's first paint is its own content, not a catalogue download.
 */

import Link from 'next/link';
import { ReactNode, useCallback, useEffect, useState } from 'react';
import { EliteLayout } from '../../components/elite-layout';
import { PortalShell } from '../components/portal-shell';
import { AuthProfile, TOKEN_KEY, canReadRbacFor, hasPermission, loadProfile, roleLabelFor } from '../accounting/lib';
import './stock.css';

export type StockStore = { id: string; code: string; name: string };

export function useStockAuth() {
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<AuthProfile | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'signed-out'>('loading');
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const saved = window.localStorage.getItem(TOKEN_KEY);
    setToken(saved);
    if (!saved) { setState('signed-out'); return; }
    loadProfile(saved)
      .then((p) => { setProfile(p); setState('ready'); })
      .catch(() => setState('signed-out'));
  }, []);

  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);
  return { token, profile, state, refreshKey, refresh };
}

export function StockShell(props: {
  auth: ReturnType<typeof useStockAuth>;
  title: string;
  subtitle: string;
  active?: 'inventory' | 'sourcing';
  children: ReactNode;
}) {
  const { auth } = props;
  if (auth.state === 'loading') {
    return (
      <EliteLayout active="portal">
        <main className="lp-main-content portal-main">
          <section className="lp-container" style={{ paddingTop: 72 }}>
            <article className="portal-card portal-loading">Loading…</article>
          </section>
        </main>
      </EliteLayout>
    );
  }
  if (auth.state === 'signed-out' || !auth.profile || !auth.token) {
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
  const profile = auth.profile;
  return (
    <EliteLayout active="portal">
      <main className="lp-main-content portal-main is-authenticated">
        <section className="lp-container portal-auth-section">
          <PortalShell
            active={props.active ?? 'inventory'}
            tourUserId={profile.id}
            tourPermissions={profile.permissions || []}
            tourIsAdmin={profile.role === 'ADMIN' || (profile.roles || []).some((r) => r.name === 'ADMIN')}
            pageTitle={props.title}
            pageSubtitle={props.subtitle}
            email={profile.email}
            roleLabel={roleLabelFor(profile)}
            permissionCount={profile.permissions?.length || 0}
            canReadRbac={canReadRbacFor(profile)}
            canReadUsers={hasPermission(profile, 'user.read')}
            onLogout={() => { window.localStorage.removeItem(TOKEN_KEY); window.location.href = '/portal'; }}
            onRefresh={auth.refresh}
          >
            <nav className="stk-tabs" aria-label="Stock screens">
              <Link href="/portal/inventory">Levels</Link>
              <Link href="/portal/inventory/adjust">Adjust</Link>
              <Link href="/portal/inventory/value">Value</Link>
              {hasPermission(profile, 'line-sourcing.read') ? <Link href="/portal/sourcing">Sourcing</Link> : null}
            </nav>
            {props.children}
          </PortalShell>
        </section>
      </main>
    </EliteLayout>
  );
}
