"use client";

/**
 * Analytics, storefront only.
 *
 * GA, PostHog, and the Meta Pixel all measure marketing/customer behaviour --
 * traffic sources, product views, checkout funnel. Staff signing in to ring
 * up a sale or edit a listing is not that, and letting it through would
 * inflate sessions and muddy conversion rate with internal usage. Excluded by
 * path rather than moved into a route group, so this stays a one-line guard
 * instead of restructuring where every existing page file lives.
 */

import Script from 'next/script';
import { Suspense, useEffect } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { GoogleAnalytics } from '@next/third-parties/google';
import { productSlugOfPath, recordEvent } from '../lib/first-party';
import { recordCallTap, telLinkOf } from '../lib/contact-taps';

const GA_MEASUREMENT_ID = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID;
const META_PIXEL_ID = process.env.NEXT_PUBLIC_META_PIXEL_ID;
const X_PIXEL_ID = process.env.NEXT_PUBLIC_X_PIXEL_ID;
const TIKTOK_PIXEL_ID = process.env.NEXT_PUBLIC_TIKTOK_PIXEL_ID;

// Module-scoped rather than a ref on the component: StorefrontAnalytics
// itself unmounts and remounts as a shopper crosses in and out of /portal,
// and init() must run exactly once per page load regardless of how many
// times the component underneath it does.
let posthogInitialized = false;

/**
 * PostHog is loaded when the browser is idle after the page has loaded, as its own chunk, instead of being bundled into every page's
 * JavaScript and started during hydration: on a slow phone it competed with the product photo and with the first tap.
 * Pageviews captured before it arrives wait in `pending`.
 */
type PostHog = typeof import('posthog-js').default;
let posthogClient: PostHog | null = null;
let posthogLoading = false;
const pending: Array<(client: PostHog) => void> = [];

function whenIdle(callback: () => void) {
  const start = () => {
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(callback, { timeout: 4000 });
    else window.setTimeout(callback, 1500);
  };
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
}

function withPostHog(use: (client: PostHog) => void) {
  if (posthogClient) { use(posthogClient); return; }
  pending.push(use);
  if (posthogLoading) return;
  posthogLoading = true;
  whenIdle(() => {
    void import('posthog-js').then(({ default: client }) => {
      if (!posthogInitialized) {
        client.init('phc_mTTWZ55V0kJD3NO7ZeeS1qSyV65VnPEFSC2hF9x0vKI', {
          api_host: 'https://us.i.posthog.com',
          defaults: '2026-05-30',
          // init() itself would otherwise fire a pageview for the URL current
          // at load time, which is redundant with the explicit capture below
          // that runs for every pathname, including the first.
          capture_pageview: false,
        });
        posthogInitialized = true;
      }
      posthogClient = client;
      pending.splice(0).forEach((fn) => fn(client));
    }).catch(() => { posthogLoading = false; });
  });
}

/**
 * Route changes in the App Router are client-side navigations, not full page
 * loads, so PostHog's own autocapture -- which listens for a browser
 * navigation event -- never fires again after the first page. Each pathname
 * change is captured as its own pageview explicitly instead.
 */
function PostHogPageview() {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    const search = searchParams.toString();
    const url = search ? `${pathname}?${search}` : pathname;
    withPostHog((client) => client.capture('$pageview', { $current_url: url }));
  }, [pathname, searchParams]);

  return null;
}

/**
 * Route changes are client-side navigations here too, same reason as
 * PostHogPageview above. The base script's `fbq('init', ...)` call
 * deliberately does not also call `fbq('track', 'PageView')` -- this fires
 * the first PageView (for the URL current at load) as well as every one
 * after, so there is exactly one path that ever sends it.
 */
function MetaPixelPageview() {
  const pathname = usePathname();

  useEffect(() => {
    if (typeof window.fbq !== 'function') return;
    window.fbq('track', 'PageView');
  }, [pathname]);

  return null;
}

/**
 * Same reasoning as MetaPixelPageview: the base script's `twq('config', ...)`
 * call fires one PageView for the URL at load time but does not re-fire on a
 * client-side route change, so each pathname change tracks its own.
 */
function XPixelPageview() {
  const pathname = usePathname();

  useEffect(() => {
    if (typeof window.twq !== 'function') return;
    window.twq('event', 'PageView');
  }, [pathname]);

  return null;
}

/**
 * Same reasoning as XPixelPageview: the base script's `ttq.page()` call
 * fires one PageView for the URL at load time but does not re-fire on a
 * client-side route change, so each pathname change tracks its own.
 */
function TikTokPixelPageview() {
  const pathname = usePathname();

  useEffect(() => {
    if (typeof window.ttq?.page !== 'function') return;
    window.ttq.page();
  }, [pathname]);

  return null;
}

/**
 * The shop's own record of visits: where each came from, which product pages were opened. Product pages are recognised by
 * their address, so every page that shows a product (shoes, watches, kits) is covered without each one reporting itself.
 */
function FirstPartyTracker() {
  const pathname = usePathname();

  useEffect(() => {
    recordEvent('SESSION_START');
  }, []);

  useEffect(() => {
    const slug = productSlugOfPath(pathname || '');
    if (slug) recordEvent('VIEW_PRODUCT', { productSlug: slug });
  }, [pathname]);

  // A tap on any phone number, wherever it sits: calls are a conversion the shop could not see before. Capturing, so a link that stops the
  // event (or navigates in its own handler) is still counted.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const tap = telLinkOf(event.target);
      if (tap) recordCallTap(tap.source);
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  return null;
}

/**
 * Loading order, slowest-to-matter last:
 * - GA and the Meta Pixel load after hydration (afterInteractive). They are how sessions and paid-social landings are counted, and most
 *   visits come from Meta ads; loading them only after the page's load event would drop the visitors who leave before it.
 * - The X and TikTok pixels load once the page has loaded (lazyOnload). Their events wait for them (pixel-ready.ts).
 * - PostHog loads when the browser is idle after load, as its own chunk (withPostHog).
 */
export function StorefrontAnalytics() {
  const pathname = usePathname();
  if (pathname?.startsWith('/portal')) return null;

  return (
    <>
      <FirstPartyTracker />
      {GA_MEASUREMENT_ID ? <GoogleAnalytics gaId={GA_MEASUREMENT_ID} /> : null}
      {META_PIXEL_ID ? (
        <>
          <Script id="meta-pixel-base" strategy="afterInteractive">
            {`
              !function(f,b,e,v,n,t,s)
              {if(f.fbq)return;n=f.fbq=function(){n.callMethod?
              n.callMethod.apply(n,arguments):n.queue.push(arguments)};
              if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
              n.queue=[];t=b.createElement(e);t.async=!0;
              t.src=v;s=b.getElementsByTagName(e)[0];
              s.parentNode.insertBefore(t,s)}(window, document,'script',
              'https://connect.facebook.net/en_US/fbevents.js');
              fbq('init', '${META_PIXEL_ID}');
            `}
          </Script>
          <noscript>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              height="1"
              width="1"
              alt=""
              style={{ display: 'none' }}
              src={`https://www.facebook.com/tr?id=${META_PIXEL_ID}&ev=PageView&noscript=1`}
            />
          </noscript>
          <Suspense fallback={null}>
            <MetaPixelPageview />
          </Suspense>
        </>
      ) : null}
      {X_PIXEL_ID ? (
        <>
          <Script id="x-pixel-base" strategy="lazyOnload">
            {`
              !function(e,t,n,s,u,a){e.twq||(s=e.twq=function(){s.exe?s.exe.apply(s,arguments):s.queue.push(arguments);
              },s.version='1.1',s.queue=[],u=t.createElement(n),u.async=!0,u.src='https://static.ads-twitter.com/uwt.js',
              a=t.getElementsByTagName(n)[0],a.parentNode.insertBefore(u,a))}(window,document,'script');
              twq('config','${X_PIXEL_ID}');
            `}
          </Script>
          <Suspense fallback={null}>
            <XPixelPageview />
          </Suspense>
        </>
      ) : null}
      {TIKTOK_PIXEL_ID ? (
        <>
          <Script id="tiktok-pixel-base" strategy="lazyOnload">
            {`
              !function (w, d, t) {
                w.TiktokAnalyticsObject=t;var ttq=w[t]=w[t]||[];ttq.methods=["page","track","identify","instances","debug","on","off","once","ready","alias","group","enableCookie","disableCookie","holdConsent","revokeConsent","grantConsent"],ttq.setAndDefer=function(t,e){t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}};for(var i=0;i<ttq.methods.length;i++)ttq.setAndDefer(ttq,ttq.methods[i]);ttq.instance=function(t){for(
                var e=ttq._i[t]||[],n=0;n<ttq.methods.length;n++)ttq.setAndDefer(e,ttq.methods[n]);return e},ttq.load=function(e,n){var r="https://analytics.tiktok.com/i18n/pixel/events.js",o=n&&n.partner;ttq._i=ttq._i||{},ttq._i[e]=[],ttq._i[e]._u=r,ttq._t=ttq._t||{},ttq._t[e]=+new Date,ttq._o=ttq._o||{},ttq._o[e]=n||{};n=document.createElement("script")
                ;n.type="text/javascript",n.async=!0,n.src=r+"?sdkid="+e+"&lib="+t;e=document.getElementsByTagName("script")[0];e.parentNode.insertBefore(n,e)};

                ttq.load('${TIKTOK_PIXEL_ID}');
                ttq.page();
              }(window, document, 'ttq');
            `}
          </Script>
          <Suspense fallback={null}>
            <TikTokPixelPageview />
          </Suspense>
        </>
      ) : null}
      {/* useSearchParams() opts a component out of static rendering unless
          it sits under its own Suspense boundary -- scoped here rather than
          in the root layout, so it does not force every page in the app
          into client-side rendering just to track its own pageviews. */}
      <Suspense fallback={null}>
        <PostHogPageview />
      </Suspense>
    </>
  );
}
