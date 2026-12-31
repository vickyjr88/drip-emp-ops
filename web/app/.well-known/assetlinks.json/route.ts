/**
 * Android App Links: tells Android that the Drip Emporium app (com.dripemporium.app) may open dripemporium.store links, so a tap on
 * /shop/... opens the app straight away instead of asking. Served on www too (middleware.ts lets this one path through instead of
 * redirecting it), because Android checks each host in the app's intent filter and does not follow redirects.
 *
 * Fingerprints are the SHA-256 of the certificates the installed app is signed with:
 * - the upload key, for builds installed directly (testing);
 * - Google Play's app signing key, for installs from Play. Add it in ANDROID_APP_SHA256 (comma-separated) once Play Console shows it,
 *   under Setup, App signing. No code change is needed.
 */
import { ANDROID_PACKAGE, fingerprints } from '../../lib/android-app-links';

export const dynamic = 'force-dynamic';

export function GET() {
  const body = [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: fingerprints() },
    },
  ];
  return new Response(JSON.stringify(body, null, 2), {
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' },
  });
}
