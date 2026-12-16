/**
 * HMAC for the Suite and LSI contract.
 * Header `X-Luminara-Signature`: `t=<unix seconds>,v1=<lowercase hex>`.
 * Signed string: `<t>.<raw body>`. Any one matching v1 passes. Window is 300 seconds.
 * This matches `signSuiteEvent` and `verifySuiteSignature` in LSI `packages/shared/src/suite-bridge.ts`.
 */

export const SUITE_SIGNATURE_HEADER = 'X-Luminara-Signature';
export const SUITE_SIGNATURE_TOLERANCE_SECONDS = 300;
export const SUITE_BRIDGE_MIN_SECRET_LENGTH = 32;

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function sameHex(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (i < a.length ? a.charCodeAt(i) : 0) ^ (i < b.length ? b.charCodeAt(i) : 0);
  }
  return diff === 0;
}

export async function signSuiteEvent(payload: string, secret: string, unixSeconds: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${unixSeconds}.${payload}`)));
  return `t=${unixSeconds},v1=${mac}`;
}

/** Verifies a header LSI would accept. Pass every secret that may still be in rotation. */
export async function verifySuiteSignature(
  header: string | null,
  payload: string,
  secrets: readonly string[],
  now: Date,
): Promise<boolean> {
  const usable = secrets.map((secret) => secret.trim()).filter((secret) => secret.length >= SUITE_BRIDGE_MIN_SECRET_LENGTH);
  if (!header || usable.length === 0) return false;
  const parts = header.split(',').map((part) => {
    const splitAt = part.indexOf('=');
    return splitAt > 0 ? [part.slice(0, splitAt).trim(), part.slice(splitAt + 1).trim()] : ['', ''];
  });
  const stamped = parts.find(([key]) => key === 't')?.[1];
  const signatures = parts.filter(([key, value]) => key === 'v1' && /^[0-9a-f]{64}$/.test(value)).map(([, value]) => value);
  if (!stamped || !/^\d{1,12}$/.test(stamped) || signatures.length === 0) return false;
  if (Math.abs(now.getTime() / 1000 - Number(stamped)) > SUITE_SIGNATURE_TOLERANCE_SECONDS) return false;
  for (const secret of usable) {
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const expected = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${stamped}.${payload}`)));
    if (signatures.some((signature) => sameHex(signature, expected))) return true;
  }
  return false;
}
