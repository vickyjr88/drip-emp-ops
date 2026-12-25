/** The Android app and the signing certificates allowed to open store links (see app/.well-known/assetlinks.json/route.ts). */
export const ANDROID_PACKAGE = 'com.dripemporium.app';
/** The upload key (CN=Victor Karanja, O=Drip Emporium Store): signs builds installed directly, not those installed from Play. */
export const UPLOAD_KEY_SHA256 = '41:C3:67:D9:23:47:2C:65:9D:1C:6B:88:31:85:9B:42:3A:9E:47:0C:67:F2:25:41:CF:F3:70:E9:71:A4:9B:81';

export function fingerprints(extra = process.env.ANDROID_APP_SHA256 ?? ''): string[] {
  const all = [UPLOAD_KEY_SHA256, ...extra.split(',')].map((f) => f.trim().toUpperCase()).filter((f) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f));
  return Array.from(new Set(all));
}
