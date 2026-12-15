import type { Env } from './env';

/**
 * Digital Asset Links for the Android app.
 * UPLOAD_KEY_SHA256 is the release upload certificate. Play App Signing uses a
 * different key. Add that fingerprint in ANDROID_APP_CERT_SHA256 (comma-separated)
 * once Play Console > App integrity shows it. Until then the upload key is served
 * on its own, which does not verify install links signed by Play.
 */
const ANDROID_PACKAGE = 'com.luminarasuite.app';
const UPLOAD_KEY_SHA256 = '10:78:F3:BE:95:BD:3A:AE:AB:55:6C:C6:62:AB:6E:83:63:29:CE:AC:B5:AA:20:A2:73:C7:9D:A4:A2:2E:76:43';
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

export function handleAssetLinks(request: Request, env: Env): Response | null {
  if (new URL(request.url).pathname !== '/.well-known/assetlinks.json') return null;
  const fromEnv = String(env.ANDROID_APP_CERT_SHA256 || '')
    .split(',')
    .map((value) => value.trim().toUpperCase())
    .filter((value) => FINGERPRINT.test(value));
  const fingerprints = [...new Set([UPLOAD_KEY_SHA256, ...fromEnv])];
  return new Response(
    JSON.stringify([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: ANDROID_PACKAGE,
          sha256_cert_fingerprints: fingerprints,
        },
      },
    ]),
    { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' } },
  );
}
