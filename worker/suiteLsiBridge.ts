/**
 * Signed Suite <-> LSI bridge. Off unless SUITE_LSI_BRIDGE_ENABLED is on.
 * Signature matches LSI: header X-Luminara-Signature, value t=<unix>,v1=<hex>,
 * over `<t>.<raw body>`.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { flagEnabled } from './preprodFlags';
import { readBody, safePublicUrl } from './security';
import { cleanProposal } from '../services/visibilityWatch/changeCheck';
import { parseSuiteLsiEvent, type ListingCreatedEvent, type SuiteLsiEvent } from '../services/suiteLsi/events';
import type { SuiteEventV2 } from '../services/suiteLsi/eventsV2';
import { acceptV2Event } from './suiteLsiLink';
import { signSuiteEvent, SUITE_SIGNATURE_HEADER, verifySuiteSignature } from '../services/suiteLsi/signature';
import { queueListingDraft } from './visibilityGrowth';
import { json } from './workerUtils';

export type SuiteLsiEnv = {
  DB?: D1Database;
  SUITE_LSI_BRIDGE_ENABLED?: string;
  SUITE_LSI_LINK_ENABLED?: string;
  SUITE_LSI_WEBHOOK_URL?: string;
  /** Signs posts to LSI. Same value as LSI SUITE_BRIDGE_INBOUND_SECRET. Falls back to SUITE_LSI_WEBHOOK_SECRET. */
  SUITE_LSI_OUTBOUND_SECRET?: string;
  /** Verifies posts from LSI. Same value as LSI SUITE_BRIDGE_OUTBOUND_SECRET. Falls back to SUITE_LSI_WEBHOOK_SECRET. */
  SUITE_LSI_INBOUND_SECRET?: string;
  SUITE_LSI_INBOUND_SECRET_PREVIOUS?: string;
  /** Older single-secret name. Used when the direction-specific secret is unset. */
  SUITE_LSI_WEBHOOK_SECRET?: string;
  VISIBILITY_GROWTH_ENABLED?: string;
};

const INBOUND_BODY_BYTES = 8_192;
const MIN_SECRET_CHARS = 32;

export function suiteLsiBridgeEnabled(env: { SUITE_LSI_BRIDGE_ENABLED?: string }): boolean {
  return flagEnabled(env.SUITE_LSI_BRIDGE_ENABLED);
}

export async function signLsiRequest(input: { secret: string; body: string; timestampSec: number }): Promise<string> {
  return signSuiteEvent(input.body, input.secret, input.timestampSec);
}

export async function verifyLsiRequest(input: {
  secrets: readonly string[];
  body: string;
  signature: string | null;
  now: Date;
}): Promise<boolean> {
  return verifySuiteSignature(input.signature, input.body, input.secrets, input.now);
}

export type SendResult = { sent: true } | { sent: false; reason: 'disabled' | 'not_configured' | 'bad_url' | 'rejected' };

export async function sendSuiteEvent(
  env: SuiteLsiEnv,
  event: SuiteLsiEvent | SuiteEventV2,
  fetcher: typeof fetch = fetch,
): Promise<SendResult> {
  if (!suiteLsiBridgeEnabled(env)) return { sent: false, reason: 'disabled' };
  const secret = outboundSecret(env);
  const urlText = String(env.SUITE_LSI_WEBHOOK_URL || '').trim();
  if (secret.length < MIN_SECRET_CHARS || !urlText) return { sent: false, reason: 'not_configured' };
  const url = safePublicUrl(urlText);
  if (!url || url.protocol !== 'https:' || url.search) return { sent: false, reason: 'bad_url' };
  const body = JSON.stringify(event);
  const signature = await signLsiRequest({ secret, body, timestampSec: Math.floor(Date.now() / 1000) });
  try {
    const res = await fetcher(url.toString(), {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'content-type': 'application/json',
        [SUITE_SIGNATURE_HEADER]: signature,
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

function outboundSecret(env: SuiteLsiEnv): string {
  return String(env.SUITE_LSI_OUTBOUND_SECRET || env.SUITE_LSI_WEBHOOK_SECRET || '').trim();
}

function inboundSecrets(env: SuiteLsiEnv): string[] {
  return [env.SUITE_LSI_INBOUND_SECRET, env.SUITE_LSI_WEBHOOK_SECRET, env.SUITE_LSI_INBOUND_SECRET_PREVIOUS]
    .map((value) => String(value || '').trim())
    .filter((value, index, all) => value.length >= MIN_SECRET_CHARS && all.indexOf(value) === index);
}

/** POST /api/lsi/events. HMAC, not a user session. Flag off answers 404. */
export async function handleLsiInbound(request: Request, env: SuiteLsiEnv): Promise<Response> {
  if (!suiteLsiBridgeEnabled(env)) return json({ ok: false, error: 'Not found' }, 404);
  if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);
  if (!env.DB) return json({ ok: false, error: 'Database is not configured.', code: 'NO_DATABASE' }, 503);
  const secrets = inboundSecrets(env);
  if (secrets.length === 0) {
    return json({ ok: false, error: 'LSI bridge is not configured.', code: 'NOT_CONFIGURED' }, 503);
  }
  const body = await readBody(request, INBOUND_BODY_BYTES);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  const ok = await verifyLsiRequest({
    secrets,
    body: body.text,
    signature: request.headers.get(SUITE_SIGNATURE_HEADER),
    now: new Date(),
  });
  if (!ok) return json({ ok: false, error: 'Signature was rejected.', code: 'BAD_SIGNATURE' }, 401);
  const event = parseSuiteLsiEvent(body.value);
  if (!event || event.type !== 'lsi.listing_created') {
    return acceptV2Event(env, body.text, body.value);
  }
  const accountId = event.org.suiteWorkspaceId ?? event.org.lsiOrgId;
  const known = await env.DB.prepare(`SELECT id FROM users WHERE account_id = ? LIMIT 1`).bind(accountId).first();
  const stored = await acceptListingCreated(env.DB, event, accountId, Date.now(), Boolean(known));
  if (stored === 'stored') await queueListingDraft(env, event).catch(() => undefined);
  return json({ ok: true, duplicate: stored === 'duplicate', queued: stored === 'queued' });
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

function isUnique(err: unknown): boolean {
  return /unique/i.test(err instanceof Error ? err.message : String(err));
}

async function acceptListingCreated(
  db: D1Database,
  event: ListingCreatedEvent,
  accountId: string,
  now: number,
  createInbox: boolean,
): Promise<'stored' | 'queued' | 'duplicate'> {
  const payload = JSON.stringify(event);
  const summary = cleanProposal(`New listing ${event.data.address}. Nothing is published until you approve.`);
  const statements = [
    db
      .prepare(
        `INSERT INTO lsi_inbound_events (id, account_id, event_type, payload_json, received_at) VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(event.id, accountId, event.type, payload, now),
  ];
  if (createInbox) {
    statements.push(
      db
        .prepare(
          `INSERT INTO visibility_approvals (id, account_id, finding_id, kind, status, summary, payload_json, created_at) VALUES (?, ?, NULL, 'listing_review', 'pending', ?, ?, ?)`,
        )
        .bind(newId('va'), accountId, summary, payload, now),
    );
  }
  try {
    await db.batch(statements);
    return createInbox ? 'stored' : 'queued';
  } catch (err) {
    if (isUnique(err)) return 'duplicate';
    throw err;
  }
}
