/**
 * RFC 8628 Device Authorization Grant for CLI / headless / desktop clients.
 * Exchanges short-lived device & user verification codes for a scoped lm_live_* API key.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { billingId, identify, json, sha256Hex } from './workerUtils';
import { identifiedForRequest } from './authMiddleware';
import { readBody, MAX_SMALL_BODY_BYTES } from './security';
import { getActiveSubscription } from './quotaMiddleware';
import { createApiKey, DEFAULT_API_KEY_SCOPES } from './apiKeyService';
import { API_KEY_SCOPES, entitlementsFor, normalizePlanId, type ApiKeyScope } from '../services/plans/planEntitlements';
import { isErasedSubject } from './accountMirror';

export const DEVICE_CODE_TTL_SEC = 600;
export const DEVICE_POLL_INTERVAL_SEC = 5;
const DEVICE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code';
const USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const VALID_SCOPE_SET = new Set<string>(API_KEY_SCOPES);

type StoredDeviceRecord = {
  status: 'pending' | 'approved' | 'denied';
  scopes: ApiKeyScope[];
  clientName: string;
  userCodeNormalized: string;
  createdAt: number;
  expiresAt: number;
  intervalSec: number;
  lastPollAt: number;
  approvedBy?: HostedIdentity;
  approvedScopes?: ApiKeyScope[];
  approvedPlan?: string;
};

function randomBytesHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function generateUserCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < 8; i += 1) {
    if (i === 4) out += '-';
    out += USER_CODE_ALPHABET[bytes[i] % USER_CODE_ALPHABET.length];
  }
  return out;
}

export function normalizeUserCode(raw: string): string {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

export function formatUserCode(raw: string): string {
  const clean = normalizeUserCode(raw);
  if (clean.length <= 4) return clean;
  return `${clean.slice(0, 4)}-${clean.slice(4, 8)}`;
}

function parseScopeList(raw: unknown): { ok: true; scopes: ApiKeyScope[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, scopes: [...DEFAULT_API_KEY_SCOPES] };
  }
  const parts = Array.isArray(raw)
    ? raw.map((s) => String(s).trim()).filter(Boolean)
    : String(raw)
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
  if (parts.length === 0) return { ok: true, scopes: [...DEFAULT_API_KEY_SCOPES] };
  const unique: ApiKeyScope[] = [];
  for (const s of parts) {
    if (!VALID_SCOPE_SET.has(s)) {
      return { ok: false, error: `Unknown scope "${s.slice(0, 40)}".` };
    }
    const typed = s as ApiKeyScope;
    if (!unique.includes(typed)) unique.push(typed);
  }
  return { ok: true, scopes: unique };
}

function verificationOrigin(env: Env, request: Request): string {
  const configured = String(env.WEBAPP_URL || '').trim().replace(/\/+$/, '');
  if (configured.startsWith('https://') || configured.startsWith('http://')) {
    try {
      return new URL(configured).origin;
    } catch {
      /* fallback below */
    }
  }
  return new URL(request.url).origin;
}

function codeKvKey(deviceHash: string): string {
  return `devcode:${deviceHash}`;
}

function userKvKey(normalizedCode: string): string {
  return `devuser:${normalizedCode}`;
}

function redeemedKvKey(deviceHash: string): string {
  return `devredeemed:${deviceHash}`;
}

function remainingTtlSec(expiresAt: number, now: number): number {
  return Math.max(60, Math.ceil((expiresAt - now) / 1000));
}

async function resolveActivePlanEntitlements(env: Env, user: HostedIdentity, now: number) {
  const sub = await getActiveSubscription(env, user);
  const activePlan = normalizePlanId(sub && sub.expiresAt && sub.expiresAt > now ? sub.plan : 'free');
  return { activePlan, ent: entitlementsFor(activePlan) };
}

async function loadByUserCode(
  env: Env,
  rawCode: string,
  now: number,
): Promise<
  | { ok: true; normalizedCode: string; deviceHash: string; rec: StoredDeviceRecord }
  | { ok: false; response: Response }
> {
  if (!env.LUMINARA_KV) {
    return { ok: false, response: json({ ok: false, error: 'Device store unavailable', code: 'UNAVAILABLE' }, 503) };
  }
  const normalizedCode = normalizeUserCode(rawCode);
  if (normalizedCode.length !== 8) {
    return {
      ok: false,
      response: json({ ok: false, error: 'Enter the 8-character device code.', code: 'INVALID_USER_CODE' }, 400),
    };
  }
  const deviceHash = await env.LUMINARA_KV.get(userKvKey(normalizedCode));
  if (!deviceHash) {
    return {
      ok: false,
      response: json({ ok: false, error: 'Device code not found or already resolved.', code: 'NOT_FOUND' }, 404),
    };
  }
  const rec = (await env.LUMINARA_KV.get(codeKvKey(deviceHash), 'json')) as StoredDeviceRecord | null;
  if (!rec || rec.expiresAt <= now) {
    await env.LUMINARA_KV.delete(userKvKey(normalizedCode));
    return { ok: false, response: json({ ok: false, error: 'Device code expired.', code: 'EXPIRED_TOKEN' }, 404) };
  }
  return { ok: true, normalizedCode, deviceHash, rec };
}

async function handleDeviceCodeStart(request: Request, env: Env): Promise<Response> {
  if (!env.LUMINARA_KV) {
    return json({ error: 'temporarily_unavailable', error_description: 'Device store unavailable' }, 503);
  }
  const body = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!body.ok) return json({ error: 'invalid_request', error_description: body.error }, body.status);
  const raw = (body.value || {}) as { scope?: unknown; client_name?: unknown };

  const parsedScopes = parseScopeList(raw.scope);
  if (!parsedScopes.ok) {
    return json({ error: 'invalid_scope', error_description: parsedScopes.error }, 400);
  }
  const clientName =
    String(raw.client_name || 'Luminara CLI')
      .replace(/[^\w .:-]/g, '')
      .trim()
      .slice(0, 48) || 'Luminara CLI';

  const now = Date.now();
  const expiresAt = now + DEVICE_CODE_TTL_SEC * 1000;
  const deviceCode = `lm_dev_${randomBytesHex(24)}`;
  const deviceHash = await sha256Hex(`luminara-device:${deviceCode}`);
  const userCode = generateUserCode();
  const normalizedCode = normalizeUserCode(userCode);

  const record: StoredDeviceRecord = {
    status: 'pending',
    scopes: parsedScopes.scopes,
    clientName,
    userCodeNormalized: normalizedCode,
    createdAt: now,
    expiresAt,
    intervalSec: DEVICE_POLL_INTERVAL_SEC,
    lastPollAt: 0,
  };

  await Promise.all([
    env.LUMINARA_KV.put(codeKvKey(deviceHash), JSON.stringify(record), { expirationTtl: DEVICE_CODE_TTL_SEC }),
    env.LUMINARA_KV.put(userKvKey(normalizedCode), deviceHash, { expirationTtl: DEVICE_CODE_TTL_SEC }),
  ]);

  const origin = verificationOrigin(env, request);
  const verificationUri = `${origin}/device`;
  return json({
    device_code: deviceCode,
    user_code: userCode,
    verification_uri: verificationUri,
    verification_uri_complete: `${verificationUri}?user_code=${encodeURIComponent(userCode)}`,
    expires_in: DEVICE_CODE_TTL_SEC,
    interval: DEVICE_POLL_INTERVAL_SEC,
    scope: parsedScopes.scopes.join(' '),
  });
}

async function handleDeviceLookup(request: Request, env: Env): Promise<Response> {
  const who = identifiedForRequest(request) ?? (await identify(request, env));
  if (who.error || !who.user) {
    return json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401);
  }
  const url = new URL(request.url);
  const now = Date.now();
  const loaded = await loadByUserCode(env, url.searchParams.get('user_code') || '', now);
  if (!loaded.ok) return loaded.response;

  const { activePlan, ent } = await resolveActivePlanEntitlements(env, who.user, now);
  return json({
    ok: true,
    userCode: formatUserCode(loaded.normalizedCode),
    clientName: loaded.rec.clientName,
    requestedScopes: loaded.rec.scopes,
    plan: activePlan,
    allowedScopes: ent.allowedKeyScopes,
    status: loaded.rec.status,
  });
}

async function handleDeviceApprove(request: Request, env: Env): Promise<Response> {
  if (!env.LUMINARA_KV) {
    return json({ ok: false, error: 'Device store unavailable', code: 'UNAVAILABLE' }, 503);
  }
  const who = identifiedForRequest(request) ?? (await identify(request, env));
  if (who.error || !who.user) {
    return json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401);
  }
  if (env.DB && (await isErasedSubject(env.DB, billingId(who.user), who.user.id))) {
    return json({ ok: false, error: 'Account erased.', code: 'ACCOUNT_ERASED' }, 403);
  }

  const body = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  const raw = (body.value || {}) as { user_code?: unknown; decision?: unknown; scopes?: unknown };

  const now = Date.now();
  const loaded = await loadByUserCode(env, String(raw.user_code || ''), now);
  if (!loaded.ok) return loaded.response;
  const { normalizedCode, deviceHash, rec } = loaded;

  if (rec.status !== 'pending') {
    return json({ ok: false, error: 'Device code already handled.', code: 'ALREADY_RESOLVED' }, 409);
  }

  const decision = String(raw.decision || 'approve').toLowerCase();
  if (decision === 'deny') {
    const next: StoredDeviceRecord = { ...rec, status: 'denied' };
    await Promise.all([
      env.LUMINARA_KV.put(codeKvKey(deviceHash), JSON.stringify(next), {
        expirationTtl: remainingTtlSec(rec.expiresAt, now),
      }),
      env.LUMINARA_KV.delete(userKvKey(normalizedCode)),
    ]);
    return json({ ok: true, status: 'denied' });
  }
  if (decision !== 'approve') {
    return json({ ok: false, error: 'decision must be "approve" or "deny".', code: 'INVALID_DECISION' }, 400);
  }

  const { activePlan, ent } = await resolveActivePlanEntitlements(env, who.user, now);

  const requested = parseScopeList(raw.scopes !== undefined ? raw.scopes : rec.scopes);
  if (!requested.ok) {
    return json({ ok: false, error: requested.error, code: 'INVALID_SCOPES' }, 400);
  }
  const disallowed = requested.scopes.find((s) => !ent.allowedKeyScopes.includes(s));
  if (disallowed) {
    return json(
      {
        ok: false,
        error: `Your current plan (${ent.title}) does not include scope "${disallowed}". Upgrade to approve it.`,
        code: 'SCOPE_UPGRADE_REQUIRED',
        requiredScope: disallowed,
        allowedScopes: ent.allowedKeyScopes,
      },
      403,
    );
  }

  const next: StoredDeviceRecord = {
    ...rec,
    status: 'approved',
    approvedBy: who.user,
    approvedScopes: requested.scopes,
    approvedPlan: activePlan,
  };
  await Promise.all([
    env.LUMINARA_KV.put(codeKvKey(deviceHash), JSON.stringify(next), {
      expirationTtl: remainingTtlSec(rec.expiresAt, now),
    }),
    env.LUMINARA_KV.delete(userKvKey(normalizedCode)),
  ]);

  return json({
    ok: true,
    status: 'approved',
    scopes: requested.scopes,
    plan: activePlan,
  });
}

async function handleDeviceTokenExchange(request: Request, env: Env): Promise<Response> {
  if (!env.LUMINARA_KV) {
    return json({ error: 'temporarily_unavailable', error_description: 'Device store unavailable' }, 503);
  }
  const body = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!body.ok) return json({ error: 'invalid_request', error_description: body.error }, body.status);
  const raw = (body.value || {}) as { device_code?: unknown; grant_type?: unknown };

  if (raw.grant_type !== undefined && raw.grant_type !== '' && raw.grant_type !== DEVICE_GRANT_TYPE) {
    return json({ error: 'unsupported_grant_type' }, 400);
  }
  const deviceCode = String(raw.device_code || '').trim();
  if (!deviceCode.startsWith('lm_dev_') || deviceCode.length < 24) {
    return json({ error: 'invalid_request', error_description: 'Missing or malformed device_code.' }, 400);
  }

  const deviceHash = await sha256Hex(`luminara-device:${deviceCode}`);
  const kvKey = codeKvKey(deviceHash);
  const rec = (await env.LUMINARA_KV.get(kvKey, 'json')) as StoredDeviceRecord | null;
  const now = Date.now();
  if (!rec || rec.expiresAt <= now) {
    return json({ error: 'expired_token' }, 400);
  }

  if (rec.status === 'denied') {
    await env.LUMINARA_KV.delete(kvKey);
    return json({ error: 'access_denied' }, 400);
  }

  if (rec.status === 'pending') {
    if (rec.lastPollAt > 0 && now - rec.lastPollAt < rec.intervalSec * 1000) {
      const nextInterval = Math.min(30, rec.intervalSec + 5);
      await env.LUMINARA_KV.put(
        kvKey,
        JSON.stringify({ ...rec, lastPollAt: now, intervalSec: nextInterval }),
        { expirationTtl: remainingTtlSec(rec.expiresAt, now) },
      );
      return json({ error: 'slow_down', interval: nextInterval }, 400);
    }
    await env.LUMINARA_KV.put(
      kvKey,
      JSON.stringify({ ...rec, lastPollAt: now }),
      { expirationTtl: remainingTtlSec(rec.expiresAt, now) },
    );
    return json({ error: 'authorization_pending', interval: rec.intervalSec }, 400);
  }

  // Atomic D1 single-use claim + full-lifetime KV replay lock before minting lm_live_*.
  const redemptionTtl = remainingTtlSec(rec.expiresAt, now);
  if (env.DB) {
    try {
      const claim = await env.DB.prepare(
        `INSERT INTO device_oauth_redemptions (device_hash, redeemed_at, expires_at)
         VALUES (?, ?, ?)
         ON CONFLICT(device_hash) DO NOTHING`,
      )
        .bind(deviceHash, now, rec.expiresAt)
        .run();
      if (Number(claim.meta?.changes ?? 0) !== 1) {
        await env.LUMINARA_KV.delete(kvKey);
        return json({ error: 'expired_token' }, 400);
      }
    } catch (err) {
      if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) {
        throw err;
      }
    }
  }
  const redeemedKey = redeemedKvKey(deviceHash);
  if (await env.LUMINARA_KV.get(redeemedKey)) {
    await env.LUMINARA_KV.delete(kvKey);
    return json({ error: 'expired_token' }, 400);
  }
  await Promise.all([
    env.LUMINARA_KV.put(redeemedKey, '1', { expirationTtl: redemptionTtl }),
    env.LUMINARA_KV.delete(kvKey),
  ]);

  if (!rec.approvedBy) {
    return json({ error: 'access_denied' }, 400);
  }
  if (env.DB && (await isErasedSubject(env.DB, billingId(rec.approvedBy), rec.approvedBy.id))) {
    return json({ error: 'access_denied' }, 400);
  }

  const { ent } = await resolveActivePlanEntitlements(env, rec.approvedBy, now);
  const approvedScopes = rec.approvedScopes?.length ? rec.approvedScopes : rec.scopes;

  const created = await createApiKey(env, rec.approvedBy, `CLI (${rec.clientName})`, {
    scopes: approvedScopes,
    allowedScopes: ent.allowedKeyScopes,
    maxRpmLimit: ent.apiKeyRpmLimit,
  });
  if (!created.ok) {
    return json(
      { error: created.code === 'SCOPE_UPGRADE_REQUIRED' ? 'access_denied' : 'server_error', error_description: created.error },
      created.status >= 400 && created.status < 500 ? 400 : 503,
    );
  }

  return json({
    access_token: created.key,
    token_type: 'Bearer',
    scope: created.meta.scopes.join(' '),
    key_meta: created.meta,
  });
}

/**
 * Dispatcher for `/api/oauth/device/*` routes (path arrives with `/api` stripped).
 */
export async function handleDeviceOAuthRoute(
  request: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  if (path === '/oauth/device/code') {
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    return handleDeviceCodeStart(request, env);
  }
  if (path === '/oauth/device/lookup') {
    if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
    return handleDeviceLookup(request, env);
  }
  if (path === '/oauth/device/approve') {
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    return handleDeviceApprove(request, env);
  }
  if (path === '/oauth/device/token') {
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    return handleDeviceTokenExchange(request, env);
  }
  return null;
}
