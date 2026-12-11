/**
 * Scoped API keys for MCP, inference, and Agency SEO automation (hashed at rest).
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { billingId, sha256Hex } from './workerUtils';
import { randomId } from '../services/projects/projectUtils';
import { isErasedSubject } from './accountMirror';
import { API_KEY_SCOPES, type ApiKeyScope } from '../services/plans/planEntitlements';

const KEY_PREFIX = 'lm_live_';
const VALID_SCOPE_SET = new Set<string>(API_KEY_SCOPES);
export const DEFAULT_API_KEY_SCOPES: ApiKeyScope[] = ['mcp:free', 'inference:free'];

export type ApiKeyMeta = {
  id: string;
  name: string;
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
  scopes: ApiKeyScope[];
  expiresAt: number | null;
  rpmLimit: number | null;
  monthlyBudgetCents: number | null;
};

export type ApiKeyIdentity = {
  user: HostedIdentity;
  keyId: string;
  scopes: ApiKeyScope[];
  expiresAt: number | null;
  rpmLimit: number | null;
  monthlyBudgetCents: number | null;
};

export type CreateApiKeyOptions = {
  scopes?: unknown;
  expiresAt?: unknown;
  rpmLimit?: unknown;
  monthlyBudgetCents?: unknown;
  allowedScopes?: readonly ApiKeyScope[];
  maxRpmLimit?: number;
};

function isMissingColumnError(err: unknown): boolean {
  return /no such column/i.test(err instanceof Error ? err.message : String(err));
}

export function parseStoredScopes(raw: string | null | undefined): ApiKeyScope[] {
  if (!raw) return [...DEFAULT_API_KEY_SCOPES];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_API_KEY_SCOPES];
    const clean = parsed.filter((s): s is ApiKeyScope => typeof s === 'string' && VALID_SCOPE_SET.has(s));
    return clean.length > 0 ? Array.from(new Set(clean)) : [...DEFAULT_API_KEY_SCOPES];
  } catch {
    return [...DEFAULT_API_KEY_SCOPES];
  }
}

export function normalizeRequestedScopes(
  raw: unknown,
  allowedScopes?: readonly ApiKeyScope[],
): { ok: true; scopes: ApiKeyScope[] } | { ok: false; error: string; code: string; status: number } {
  const list = raw === undefined ? [...DEFAULT_API_KEY_SCOPES] : raw;
  if (!Array.isArray(list) || list.length === 0) {
    return { ok: false, error: 'scopes must be a non-empty array of valid API key scopes.', code: 'INVALID_SCOPES', status: 400 };
  }
  const normalized: ApiKeyScope[] = [];
  for (const item of list) {
    if (typeof item !== 'string' || !VALID_SCOPE_SET.has(item)) {
      return { ok: false, error: `Unknown scope "${String(item).slice(0, 40)}".`, code: 'INVALID_SCOPES', status: 400 };
    }
    const scope = item as ApiKeyScope;
    if (allowedScopes && !allowedScopes.includes(scope)) {
      return {
        ok: false,
        error: `Your current plan does not include the "${scope}" scope. Upgrade to unlock it.`,
        code: 'SCOPE_UPGRADE_REQUIRED',
        status: 403,
      };
    }
    if (!normalized.includes(scope)) normalized.push(scope);
  }
  return { ok: true, scopes: normalized };
}

export async function createApiKey(
  env: Env,
  user: HostedIdentity,
  name: string,
  opts: CreateApiKeyOptions = {},
): Promise<{ ok: true; key: string; meta: ApiKeyMeta } | { ok: false; error: string; code?: string; status: number }> {
  if (!env.DB) return { ok: false, error: 'Database unavailable', status: 503 };
  const now = Date.now();

  const scopeCheck = normalizeRequestedScopes(opts.scopes, opts.allowedScopes);
  if (!scopeCheck.ok) return scopeCheck;

  let expiresAt: number | null = null;
  if (opts.expiresAt !== undefined && opts.expiresAt !== null && opts.expiresAt !== '') {
    const num = Number(opts.expiresAt);
    if (!Number.isFinite(num) || Math.floor(num) <= now) {
      return { ok: false, error: 'expiresAt must be a future Unix epoch timestamp in milliseconds.', code: 'INVALID_EXPIRY', status: 400 };
    }
    expiresAt = Math.floor(num);
  }

  let rpmLimit: number | null = null;
  if (opts.rpmLimit !== undefined && opts.rpmLimit !== null && opts.rpmLimit !== '') {
    const rpm = Math.floor(Number(opts.rpmLimit));
    if (!Number.isFinite(rpm) || rpm <= 0) {
      return { ok: false, error: 'rpmLimit must be a positive integer.', code: 'INVALID_RPM_LIMIT', status: 400 };
    }
    if (typeof opts.maxRpmLimit === 'number' && opts.maxRpmLimit > 0 && rpm > opts.maxRpmLimit) {
      return {
        ok: false,
        error: `rpmLimit (${rpm}) exceeds your plan ceiling of ${opts.maxRpmLimit} requests per minute.`,
        code: 'RPM_CAP_EXCEEDED',
        status: 403,
      };
    }
    rpmLimit = rpm;
  }

  let monthlyBudgetCents: number | null = null;
  if (opts.monthlyBudgetCents !== undefined && opts.monthlyBudgetCents !== null && opts.monthlyBudgetCents !== '') {
    const cap = Math.floor(Number(opts.monthlyBudgetCents));
    if (!Number.isFinite(cap) || cap <= 0) {
      return { ok: false, error: 'monthlyBudgetCents must be a positive integer of cents.', code: 'INVALID_BUDGET_CAP', status: 400 };
    }
    monthlyBudgetCents = cap;
  }

  const accountId = billingId(user);
  const label = String(name || 'MCP key').trim().slice(0, 64) || 'MCP key';
  const secret = randomId('k', 24).replace(/^k_/, '');
  const key = `${KEY_PREFIX}${secret}`;
  const keyHash = await sha256Hex(`luminara-api-key:${key}`);
  const id = randomId('apk');
  const prefix = key.slice(0, 12);
  const scopesJson = JSON.stringify(scopeCheck.scopes);

  try {
    await env.DB.prepare(
      `INSERT INTO api_keys
         (id, account_id, key_hash, name, key_prefix, scopes_json, expires_at, rpm_limit, monthly_budget_cents, last_used_at, created_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL)`,
    )
      .bind(id, accountId, keyHash, label, prefix, scopesJson, expiresAt, rpmLimit, monthlyBudgetCents, now)
      .run();
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    const isDefaultOnly =
      expiresAt === null &&
      rpmLimit === null &&
      monthlyBudgetCents === null &&
      scopeCheck.scopes.length === DEFAULT_API_KEY_SCOPES.length &&
      DEFAULT_API_KEY_SCOPES.every((s) => scopeCheck.scopes.includes(s));
    if (!isDefaultOnly) {
      return {
        ok: false,
        error: 'API key schema upgrade required before setting custom scopes, expiry, RPM, or spend caps.',
        code: 'API_KEY_SCHEMA_UPGRADE_REQUIRED',
        status: 503,
      };
    }
    await env.DB.prepare(
      `INSERT INTO api_keys (id, account_id, key_hash, name, key_prefix, last_used_at, created_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, NULL)`,
    )
      .bind(id, accountId, keyHash, label, prefix, now)
      .run();
  }

  return {
    ok: true,
    key,
    meta: {
      id,
      name: label,
      prefix,
      createdAt: now,
      lastUsedAt: null,
      scopes: scopeCheck.scopes,
      expiresAt,
      rpmLimit,
      monthlyBudgetCents,
    },
  };
}

export async function listApiKeys(env: Env, user: HostedIdentity): Promise<ApiKeyMeta[]> {
  if (!env.DB) return [];
  const accountId = billingId(user);
  try {
    const res = await env.DB.prepare(
      `SELECT id, name, key_prefix, scopes_json, expires_at, rpm_limit, monthly_budget_cents, created_at, last_used_at
       FROM api_keys
       WHERE account_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 50`,
    )
      .bind(accountId)
      .all<{
        id: string;
        name: string;
        key_prefix: string | null;
        scopes_json: string | null;
        expires_at: number | null;
        rpm_limit: number | null;
        monthly_budget_cents: number | null;
        created_at: number;
        last_used_at: number | null;
      }>();
    return (res.results || []).map((r) => ({
      id: r.id,
      name: r.name,
      prefix: r.key_prefix || `${KEY_PREFIX}...`,
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
      scopes: parseStoredScopes(r.scopes_json),
      expiresAt: typeof r.expires_at === 'number' ? r.expires_at : null,
      rpmLimit: typeof r.rpm_limit === 'number' ? r.rpm_limit : null,
      monthlyBudgetCents: typeof r.monthly_budget_cents === 'number' ? r.monthly_budget_cents : null,
    }));
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    const res = await env.DB.prepare(
      `SELECT id, name, key_prefix, created_at, last_used_at FROM api_keys
       WHERE account_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 50`,
    )
      .bind(accountId)
      .all<{ id: string; name: string; key_prefix: string | null; created_at: number; last_used_at: number | null }>();
    return (res.results || []).map((r) => ({
      id: r.id,
      name: r.name,
      prefix: r.key_prefix || `${KEY_PREFIX}...`,
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
      scopes: [...DEFAULT_API_KEY_SCOPES],
      expiresAt: null,
      rpmLimit: null,
      monthlyBudgetCents: null,
    }));
  }
}

export async function revokeApiKey(
  env: Env,
  user: HostedIdentity,
  keyId: string,
): Promise<boolean> {
  if (!env.DB) return false;
  const accountId = billingId(user);
  const now = Date.now();
  const result = await env.DB.prepare(
    `UPDATE api_keys SET revoked_at = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL`,
  )
    .bind(now, keyId, accountId)
    .run();
  return Number(result.meta?.changes || 0) > 0;
}

export async function revokeAllApiKeys(env: Env, accountId: string): Promise<number> {
  if (!env.DB || !accountId) return 0;
  try {
    const result = await env.DB.prepare(
      `UPDATE api_keys SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL`,
    )
      .bind(Date.now(), accountId)
      .run();
    return Number(result.meta?.changes || 0);
  } catch (err) {
    if (/no such table/i.test(err instanceof Error ? err.message : String(err))) return 0;
    throw err;
  }
}

/**
 * Resolve Bearer lm_live_* to full scoped metadata + HostedIdentity (rejecting revoked, erased, or expired keys).
 */
export async function identifyApiKeyWithMeta(
  env: Env,
  bearer: string | null,
  now = Date.now(),
): Promise<ApiKeyIdentity | null> {
  if (!env.DB || !bearer || !bearer.startsWith(KEY_PREFIX)) return null;
  const keyHash = await sha256Hex(`luminara-api-key:${bearer}`);
  let row: {
    id: string;
    account_id: string;
    scopes_json?: string | null;
    expires_at?: number | null;
    rpm_limit?: number | null;
    monthly_budget_cents?: number | null;
  } | null;

  try {
    row = await env.DB.prepare(
      `SELECT id, account_id, scopes_json, expires_at, rpm_limit, monthly_budget_cents
       FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL`,
    )
      .bind(keyHash)
      .first();
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    row = await env.DB.prepare(
      `SELECT id, account_id FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL`,
    )
      .bind(keyHash)
      .first();
  }

  if (!row) return null;
  if (typeof row.expires_at === 'number' && row.expires_at <= now) return null;
  if (await isErasedSubject(env.DB, row.account_id, '')) return null;

  await env.DB.prepare(`UPDATE api_keys SET last_used_at = ? WHERE id = ?`)
    .bind(now, row.id)
    .run();

  return {
    user: {
      id: `apk:${row.id}`,
      source: 'firebase',
      accountId: row.account_id,
      name: 'API key',
    },
    keyId: row.id,
    scopes: parseStoredScopes(row.scopes_json),
    expiresAt: typeof row.expires_at === 'number' ? row.expires_at : null,
    rpmLimit: typeof row.rpm_limit === 'number' ? row.rpm_limit : null,
    monthlyBudgetCents: typeof row.monthly_budget_cents === 'number' ? row.monthly_budget_cents : null,
  };
}

const requestApiKeyCache = new WeakMap<Request, Promise<ApiKeyIdentity | null>>();

/**
 * Resolve Bearer lm_live_* once per Request (avoids duplicate D1 lookups and last_used_at writes).
 */
export function resolveRequestApiKey(
  request: Request,
  env: Env,
  bearer: string | null,
): Promise<ApiKeyIdentity | null> {
  if (!bearer || !bearer.startsWith(KEY_PREFIX)) return Promise.resolve(null);
  const existing = requestApiKeyCache.get(request);
  if (existing) return existing;
  const promise = identifyApiKeyWithMeta(env, bearer);
  requestApiKeyCache.set(request, promise);
  return promise;
}

/**
 * Resolve Bearer lm_live_* to a HostedIdentity scoped to the key's account.
 */
export async function identifyApiKey(
  env: Env,
  bearer: string | null,
): Promise<HostedIdentity | null> {
  const meta = await identifyApiKeyWithMeta(env, bearer);
  return meta?.user ?? null;
}
