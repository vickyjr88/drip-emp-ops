/**
 * One-hop permanent redirects (see app/lib/legacy-redirects.ts):
 * - www.dripemporium.store and old.dripemporium.store reach this app only to be redirected. nginx proxies them here with an
 *   `x-legacy-host` header instead of redirecting by itself, because only the app knows the final address: an old OpenCart URL's new page,
 *   or a watch's move from /shop/<slug> to /watches/<slug>. So www/shop/<watch> is one 301, not www → /shop/<watch> → /watches/<watch>.
 * - On the main host, old OpenCart paths and /shop?category=x get the same single 301.
 */

import { NextResponse, type NextRequest } from 'next/server';
import { CANONICAL_ORIGIN, LEGACY_HOST_HEADER, legacyHostTarget, legacyPath, shopProductSlug } from './app/lib/legacy-redirects';

const API = (process.env.INTERNAL_API_BASE_URL || process.env.NEXT_PUBLIC_API_BASE_URL || '').replace(/\/$/, '');

/** Whether /shop/<slug> is now a watch's address. A slow or failed lookup answers no: the shop page then redirects by itself. */
async function isWatch(slug: string): Promise<boolean> {
  if (!API) return false;
  try {
    const response = await fetch(`${API}/watches/products/${encodeURIComponent(slug)}`, {
      signal: AbortSignal.timeout(1500),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return false;
    const body = await response.json().catch(() => null);
    return Boolean(body && typeof body === 'object' && (body as { slug?: string }).slug);
  } catch {
    return false;
  }
}

function moved(target: string) {
  return NextResponse.redirect(`${CANONICAL_ORIGIN}${target}`, 301);
}

export async function middleware(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;
  const legacyHost = request.headers.get(LEGACY_HOST_HEADER);

  // Android fetches this on www too, to verify App Links for that host, and does not follow redirects.
  if (pathname === '/.well-known/assetlinks.json') return NextResponse.next();

  if (legacyHost) {
    let target = legacyHostTarget(legacyHost.toLowerCase(), pathname, searchParams);
    const slug = shopProductSlug(target.split('?')[0]);
    if (slug && (await isWatch(slug))) target = `/watches/${slug}`;
    return moved(target);
  }

  const target = legacyPath(pathname, searchParams);
  return target ? moved(target) : NextResponse.next();
}

export const config = {
  matcher: [
    '/en-gb',
    '/en-gb/:path*',
    '/index.php',
    '/shop',
    // Every request for another host, whatever its path.
    { source: '/:path*', has: [{ type: 'header', key: 'x-legacy-host' }] },
  ],
};
