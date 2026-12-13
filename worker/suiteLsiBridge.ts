/**
 * Signed Suite <-> LSI bridge. Off unless SUITE_LSI_BRIDGE_ENABLED is on.
 * Outbound URL and the shared HMAC secret come from env, never from code.
 * HMAC canonical string matches worker/crmBridgeCrypto.ts (timestamp.METHOD.path.body).
 */
import type { D1Database } from '@cloudflare/workers-types';
import { signSuiteHmac, verifySuiteHmac } from './crmBridgeCrypto';
import { flagEnabled } from './preprodFlags';
import { readBody, safePublicUrl } from './security';
import { cleanProposal } from '../services/visibilityWatch/changeCheck';
import { parseSuiteLsiEvent, type LsiListingCreated, type SuiteLsiEvent } from '../services/suiteLsi/events';
import { json } from './workerUtils';

export type SuiteLsiEnv = {
  DB?: D1Database;
  SUITE_LSI_BRIDGE_ENABLED?: string;
  SUITE_LSI_WEBHOOK_URL?: string;
  SUITE_LSI_WEBHOOK_SECRET?: string;
};

const INBOUND_BODY_BYTES = 8_192;
const MIN_SECRET_CHARS = 16;

export function suiteLsiBridgeEnabled(env: { SUITE_LSI_BRIDGE_ENABLED?: string }): boolean {
  return flagEnabled(env.SUITE_LSI_BRIDGE_ENABLED);
}

export async function signLsiRequest(input: {
  secret: string;
  method: string;
  path: string;
  body: string;
  timestampSec: number;
}): Promise<{ timestamp: string; signature: string }> {
  return signSuiteHmac(input.secret, input.method, input.path, input.body, input.timestampSec);
}

export async function verifyLsiRequest(input: {
  secret: string;
  method: string;
  path: string;
  body: string;
  signature: string | null;
  timestamp: string | null;
  nowSec: number;
}): Promise<boolean> {
  return verifySuiteHmac(
    input.secret,
    input.method,
    input.path,
    input.body,
    input.signature,
    input.timestamp,
    input.nowSec,
  );
}

export type SendResult = { sent: true } | { sent: false; reason: 'disabled' | 'not_configured' | 'bad_url' | 'rejected' };

export async function sendSuiteEvent(
  env: SuiteLsiEnv,
  event: SuiteLsiEvent,
  fetcher: typeof fetch = fetch,
): Promise<SendResult> {
  if (!suiteLsiBridgeEnabled(env)) return { sent: false, reason: 'disabled' };
  const secret = String(env.SUITE_LSI_WEBHOOK_SECRET || '').trim();
  const urlText = String(env.SUITE_LSI_WEBHOOK_URL || '').trim();
  if (secret.length < MIN_SECRET_CHARS || !urlText) return { sent: false, reason: 'not_configured' };
  const url = safePublicUrl(urlText);
  if (!url || url.protocol !== 'https:' || url.search) return { sent: false, reason: 'bad_url' };
  const body = JSON.stringify(event);
  const signed = await signLsiRequest({
    secret,
    method: 'POST',
    path: url.pathname || '/',
    body,
    timestampSec: Math.floor(Date.now() / 1000),
  });
  try {
    const res = await fetcher(url.toString(), {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'content-type': 'application/json',
        'X-Luminara-Suite-Timestamp': signed.timestamp,
        'X-Luminara-Suite-Signature': signed.signature,
      },
      body,
      signal: AbortSignal.timeout(8000),
    });
    if (res.status < 200 || res.status >= 300) return { sent: false, reason: 'rejected' };
    return { sent: true };
  } catch {
    return { sent: false, reason: 'rejected' };
  }
}

function bridgeSecret(env: SuiteLsiEnv): string {
  return String(env.SUITE_LSI_WEBHOOK_SECRET || '').trim();
}

/** POST /api/lsi/events. HMAC, not a user session. Flag off answers 404. */
export async function handleLsiInbound(request: Request, env: SuiteLsiEnv): Promise<Response> {
  if (!suiteLsiBridgeEnabled(env)) return json({ ok: false, error: 'Not found' }, 404);
  if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);
  if (!env.DB) return json({ ok: false, error: 'Database is not configured.', code: 'NO_DATABASE' }, 503);
  const secret = bridgeSecret(env);
  if (secret.length < MIN_SECRET_CHARS) {
    return json({ ok: false, error: 'LSI bridge is not configured.', code: 'NOT_CONFIGURED' }, 503);
  }
  const body = await readBody(request, INBOUND_BODY_BYTES);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  const url = new URL(request.url);
  const ok = await verifyLsiRequest({
    secret,
    method: 'POST',
    path: url.pathname,
    body: body.text,
    signature: request.headers.get('X-Luminara-Suite-Signature'),
    timestamp: request.headers.get('X-Luminara-Suite-Timestamp'),
    nowSec: Math.floor(Date.now() / 1000),
  });
  if (!ok) return json({ ok: false, error: 'Signature was rejected.', code: 'BAD_SIGNATURE' }, 401);
  const event = parseSuiteLsiEvent(body.value);
  if (!event || event.type !== 'lsi.listing_created') {
    return json({ ok: false, error: 'This endpoint accepts lsi.listing_created.', code: 'BAD_EVENT' }, 400);
  }
  const known = await env.DB.prepare(`SELECT id FROM users WHERE account_id = ? LIMIT 1`).bind(event.accountId).first();
  if (!known) return json({ ok: false, error: 'Unknown account.', code: 'UNKNOWN_ACCOUNT' }, 422);
  const stored = await acceptListingCreated(env.DB, event, Date.now());
  return json({ ok: true, duplicate: stored === 'duplicate' });
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

function isUnique(err: unknown): boolean {
  return /unique/i.test(err instanceof Error ? err.message : String(err));
}

async function acceptListingCreated(db: D1Database, event: LsiListingCreated, now: number): Promise<'stored' | 'duplicate'> {
  const payload = JSON.stringify(event);
  const summary = cleanProposal(`New listing ${event.address}. Nothing is published until you approve.`);
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO lsi_inbound_events (id, account_id, event_type, payload_json, received_at) VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(event.id, event.accountId, event.type, payload, now),
      db
        .prepare(
          `INSERT INTO visibility_approvals (id, account_id, finding_id, kind, status, summary, payload_json, created_at) VALUES (?, ?, NULL, 'listing_review', 'pending', ?, ?, ?)`,
        )
        .bind(newId('va'), event.accountId, summary, payload, now),
    ]);
    return 'stored';
  } catch (err) {
    if (isUnique(err)) return 'duplicate';
    throw err;
  }
}
