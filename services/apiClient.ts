/**
 * Talks to the Luminara Cloudflare Worker (/api/*).
 *
 * "Proxy mode" means provider calls go through the Worker, which injects the real API keys.
 * Proxy mode is on when the Worker serves the app, or when VITE_API_BASE points at it.
 */
import { getInitDataRaw } from './telegram/tma';
import { isDesktopShell } from './desktop/desktopShell';
import { loadFirebaseAuth, readCachedFirebaseIdToken, readFreshCachedFirebaseIdToken } from './auth/firebaseIdToken';
import { takeAccountBoot } from './auth/accountBoot';
import { toUserFacingText } from '../utils/userFacingText';
import { hostedAuthBlocked, hostedAuthCircuitResponse, isAuditSiteMismatch, noteHostedAuthFailure } from './resilience/hostedAuthCircuit';
import { noteScoutReceipt } from './referrals/scoutReceiptCapture';
import { entitlementsFor, normalizePlanId } from './plans/planEntitlements';
import { getCurrentQuotaSync, quotaEpoch, subscribeQuota, writeAskQuota, writeQuotaSnapshot, type QuotaInfo } from './plans/quotaSnapshot';
import { auditRunHeaders } from './audit/auditRunSlot';
import type { OrbitHealth } from './orbit/orbitHealth';

export interface ServerHealth {
  ok: boolean;
  /** Absent from public health; present once the signed-in health call has answered. */
  providers?: Record<string, boolean>;
  /** Providers the Worker can relay with a caller-supplied key. */
  byok?: string[];
  /** Self-hosted helper services the Worker can reach (writing check, results tracking). */
  sidecars?: Partial<Record<SidecarId, boolean>>;
  telegram: boolean;
  /** True when the Worker verifies Firebase ID tokens (FIREBASE_PROJECT_ID set). */
  firebase?: boolean;
  /** True when Worker auth routes require a valid Firebase App Check token. */
  appCheckRequired?: boolean;
  requireAuth: boolean;
  requireSubscription?: boolean;
  freeDailyLimit?: number;
  plans: Record<string, { title: string; description: string; stars: number; days: number }>;
  /** Public health says whether the Worker has a Gemini key. Absent means it does not. */
  hostedGemini?: boolean;
  /**
   * True only when TON checkout is open: the Worker has a valid receiving address AND the owner
   * has confirmed it is theirs. Absent or false means no TON rail is drawn.
   */
  ton?: boolean;
  tonPricing?: Record<string, unknown>;
  /** USDT / $LORA checkout can settle (server-verified). Absent or false = hide Jetton rails. */
  jettonCheckout?: boolean;
  /** Stripe card Checkout is live when health.stripeCheckout is true (env.STRIPE_CHECKOUT_LIVE === 'true' and the key mode matches). Absent or false hides the Card rail. */
  stripeCheckout?: boolean;
  lumens?: boolean;
  /** Oracle chat runs its tool loop for every signed-in plan. Absent or false: Agency-only server chat. */
  oracleAgent?: boolean;
  /** Orbit switches. Absent on older Workers: treat as off. */
  orbit?: OrbitHealth;
  tiers?: { free?: string[]; paid?: string[] };
  /** Trust Receipts / domain verification flags. Absent on older Workers (treat as off). */
  trust?: { receiptsEnabled?: boolean; receiptSigningConfigured?: boolean; domainVerifyEnabled?: boolean };
}

const EMPTY_HEALTH: ServerHealth = { ok: false, providers: {}, telegram: false, requireAuth: false, plans: {} };

/** Keep in sync with `PROVIDERS` in worker/index.ts. Used when /api/health has not loaded yet. */
export const BYOK_PROVIDER_IDS = [
  'groq',
  'nim',
  'ollama',
  'openrouter',
  'gemini',
  'tavily',
  'firecrawl',
  'exa',
  'dataforseo',
] as const;

let healthCache: ServerHealth | null = null;
let healthPromise: Promise<ServerHealth> | null = null;
let healthFailedAt = 0;
let healthSeq = 0;
/** Last successful ensureHostedProviderReady health recheck. Avoids a second fetch in the same run. */
let hostedReadyAt = 0;
const HOSTED_READY_TTL_MS = 15_000;

export function apiBase(): string {
  const forced = (import.meta as any).env?.VITE_API_BASE as string | undefined;
  if (forced) return forced.replace(/\/$/, '');
  if (typeof window === 'undefined' || !window.location) return '';
  const protocol = window.location.protocol || '';
  // Same-origin /api: Cloudflare Worker in prod, Vite proxy in local dev (see vite.config.ts).
  if (protocol === 'http:' || protocol === 'https:') {
    return window.location.origin || '';
  }
  return '';
}

export function isProxyMode(): boolean {
  return Boolean(apiBase()) && healthCache?.ok === true;
}

/**
 * True when BYOK calls should go through the Worker (avoids vendor CORS).
 * Same-origin / VITE_API_BASE is enough: do not require a prior successful /api/health,
 * because a single timed-out health probe used to permanently disable relays.
 */
export function canRelayWithOwnKey(providerId: string): boolean {
  if (!apiBase()) return false;
  if (healthCache?.ok === true) {
    const list = healthCache.byok;
    if (Array.isArray(list) && list.length > 0) return list.includes(providerId);
  }
  return (BYOK_PROVIDER_IDS as readonly string[]).includes(providerId);
}

function commitServerHealth(seq: number, h: ServerHealth | null): ServerHealth {
  if (seq !== healthSeq) return healthCache || EMPTY_HEALTH;
  if (h?.ok) {
    // Public health omits `providers`. Absent means hosted engines stay on. An empty object means none.
    healthCache = { ...h, ok: true, plans: h.plans ?? {} };
    healthFailedAt = 0;
    return healthCache;
  }
  // A failed recheck must not wipe a previous good snapshot.
  if (!healthCache?.ok) {
    healthCache = EMPTY_HEALTH;
    healthFailedAt = Date.now();
    return healthCache;
  }
  healthFailedAt = Date.now();
  return healthCache;
}

/**
 * Fetches /api/health. Retries after failures instead of caching a permanent miss.
 * `force` bypasses the success cache and the short failure cooldown so Instant Audit
 * can recover when the boot probe failed.
 */
export async function loadServerHealth(opts: { force?: boolean } = {}): Promise<ServerHealth> {
  if (!apiBase()) {
    healthCache = EMPTY_HEALTH;
    return healthCache;
  }
  if (!opts.force && healthCache?.ok === true) return healthCache;
  if (!opts.force && healthPromise) return healthPromise;

  const recentlyFailed =
    healthCache?.ok === false && healthFailedAt > 0 && Date.now() - healthFailedAt < 5_000;
  if (!opts.force && recentlyFailed) return healthCache as ServerHealth;

  if (opts.force && healthPromise) {
    await healthPromise;
    if (healthPromise) return healthPromise;
  }

  const seq = ++healthSeq;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
  const promise = fetch(`${apiBase()}/api/health`, { signal: controller?.signal })
    .then((r) => (r.ok ? r.json() : EMPTY_HEALTH))
    .then((h: ServerHealth) => commitServerHealth(seq, h))
    .catch(() => commitServerHealth(seq, null))
    .finally(() => {
      if (timer) clearTimeout(timer);
      if (healthPromise === promise) healthPromise = null;
    });
  healthPromise = promise;
  return promise;
}

export function getServerHealthSync(): ServerHealth { return healthCache || EMPTY_HEALTH; }

export function isProviderConfiguredOnServer(id: string): boolean {
  // Gemini is not a hosted default. Only an explicit flag or the public hostedGemini bit turns it on.
  if (id === 'gemini') return healthCache?.providers?.gemini === true || healthCache?.hostedGemini === true;
  if (healthCache?.providers && typeof healthCache.providers === 'object') {
    return Boolean(healthCache.providers[id]);
  }
  return Boolean(healthCache?.ok);
}

// ---- Sidecars (self-hosted helper services) ------------------------------------------------

/**
 * "languagetool": grammar/style checker behind the "Writing check" feature.
 * "umami": privacy-first web analytics behind the "Results tracking" feature.
 * Users never see these ids; the UI talks about the feature, not the tool.
 */
export type SidecarId = 'languagetool' | 'umami';

export function isSidecarConfiguredOnServer(id: SidecarId): boolean {
  return Boolean(healthCache?.sidecars?.[id]);
}

export interface SidecarFetchOptions {
  /** A base URL the user configured in Settings. When set, the browser calls it directly. */
  directBase?: string;
  /** Credential for the direct call (Umami API key / bearer token). Ignored for the relay. */
  userKey?: string;
}

/**
 * Reaches a sidecar either directly (user-configured URL) or through the Worker relay at
 * /api/sidecars/:id/<path>. In Vite dev the relay path is proxied by vite.config.ts.
 * Returns null when there is no way to reach the service, so callers can degrade quietly.
 */
export async function sidecarFetch(id: SidecarId, path: string, init: RequestInit = {}, opts: SidecarFetchOptions = {}): Promise<Response | null> {
  const headers = new Headers(init.headers || {});
  if (opts.directBase) {
    const base = opts.directBase.replace(/\/$/, '');
    if (opts.userKey) {
      // Umami Cloud reads x-umami-api-key; self-hosted Umami reads a bearer token. Sending both is harmless.
      headers.set('x-umami-api-key', opts.userKey);
      headers.set('Authorization', `Bearer ${opts.userKey}`);
    }
    return fetch(`${base}${path}`, { ...init, headers });
  }
  const viaWorker = Boolean(apiBase()) && isSidecarConfiguredOnServer(id);
  const viaViteProxy = !apiBase() && typeof window !== 'undefined';
  if (!viaWorker && !viaViteProxy) return null;
  return workerFetchWithAuthRetry(`${apiBase()}/api/sidecars/${id}${path}`, { ...init });
}

function appCheckSiteKey(): string {
  const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
  return String(env?.VITE_FIREBASE_APPCHECK_SITE_KEY || '').trim();
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/** Health stays exempt so the boot probe does not wait on reCAPTCHA. */
export function shouldAttachAppCheck(url: string, pageOrigin: string, apiBaseUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url, pageOrigin || 'http://localhost');
  } catch {
    return false;
  }
  const path = parsed.pathname.replace(/\/+$/, '') || '/';
  if (!path.startsWith('/api/') || path === '/api/health') return false;
  if (!apiBaseUrl) return parsed.origin === pageOrigin;
  try {
    return parsed.origin === new URL(apiBaseUrl).origin;
  } catch {
    return false;
  }
}

function isOwnApi(url: string): boolean {
  const pageOrigin = typeof window !== 'undefined' && window.location ? window.location.origin : '';
  return shouldAttachAppCheck(url, pageOrigin, apiBase());
}

async function readAppCheckToken(): Promise<string | undefined> {
  try {
    const { ensureFirebaseApp } = await import('./auth/firebaseAuthService');
    ensureFirebaseApp();
    const { getAppCheckTokenForBackend } = await import('./auth/firebaseAppCheck');
    return await getAppCheckTokenForBackend();
  } catch {
    return undefined;
  }
}

async function appCheckHeader(): Promise<Record<string, string>> {
  if (!appCheckSiteKey()) return {};
  const token = await readAppCheckToken();
  return token ? { 'X-Firebase-AppCheck': token } : {};
}

let appCheckFetchInstalled = false;

/** Attaches X-Firebase-AppCheck on same-origin /api calls when the public site key is set. */
export function installAppCheckOnApiFetch(): void {
  if (appCheckFetchInstalled || typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  if (!appCheckSiteKey()) return;
  appCheckFetchInstalled = true;
  const orig = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (!isOwnApi(url)) return orig(input, init);
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    if (!headers.has('X-Firebase-AppCheck')) {
      const token = await readAppCheckToken();
      if (token) headers.set('X-Firebase-AppCheck', token);
    }
    if (input instanceof Request) return orig(new Request(input, { ...init, headers }));
    return orig(input, { ...init, headers });
  };
}

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const initData = getInitDataRaw();
  if (initData) headers['x-telegram-init-data'] = initData;
  const idToken = readFreshCachedFirebaseIdToken();
  if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
  return headers;
}

/** Builds Worker auth headers; forceRefresh pulls a fresh Firebase ID token after expiry. */
async function authHeadersAsync(forceRefresh = false): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  const initData = getInitDataRaw();
  if (initData) headers['x-telegram-init-data'] = initData;
  const auth = await loadFirebaseAuth();
  const idToken = forceRefresh ? await auth.getFirebaseIdToken(true) : (readFreshCachedFirebaseIdToken() ?? await auth.getFirebaseIdToken(false));
  if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
  Object.assign(headers, await appCheckHeader());
  return headers;
}

function applyAuthHeaders(target: Headers, source: Record<string, string>): void {
  Object.entries(source).forEach(([k, v]) => target.set(k, v));
}

/**
 * Worker fetch that retries once on 401 after forcing a Firebase ID token refresh.
 * Never retries 4xx (including 429) or after a second attempt. Skips refresh when
 * Telegram initData is already present (Telegram identity takes precedence).
 */
export async function workerFetchWithAuthRetry(url: string, init: RequestInit = {}): Promise<Response> {
  const since = quotaEpoch();
  const headers = new Headers(init.headers || {});
  applyAuthHeaders(headers, await authHeadersAsync(false));
  const options: RequestInit = { credentials: 'same-origin', ...init, headers };
  let res = await fetch(url, options);
  notifyRateLimitIfNeeded(res, since);

  // Hard ban: never auto-retry client/auth/rate-limit errors.
  if (res.status === 400 || res.status === 401 || res.status === 402 || res.status === 403 || res.status === 404 || res.status === 429) {
    if (res.status !== 401) return res;
    if (getInitDataRaw()) return res;
    applyAuthHeaders(headers, await authHeadersAsync(true));
    res = await fetch(url, { ...options, headers });
    notifyRateLimitIfNeeded(res, since);
    return res;
  }

  return res;
}

function notifyRateLimitIfNeeded(res: Response, since: number): void {
  updateQuotaFromHeaders(res.headers, since);
  if (res.status !== 429 || typeof window === 'undefined') return;
  const retryAfter = Number(res.headers.get('retry-after') || res.headers.get('Retry-After') || 0);
  const limit = res.headers.get('x-ratelimit-limit');
  const remaining = res.headers.get('x-ratelimit-remaining');
  const reset = res.headers.get('x-ratelimit-reset');
  window.dispatchEvent(
    new CustomEvent('luminara-rate-limited', {
      detail: {
        retryAfterSec: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
        limit: limit != null ? Number(limit) : undefined,
        remaining: remaining != null ? Number(remaining) : undefined,
        resetEpoch: reset != null ? Number(reset) : undefined,
      },
    }),
  );
}

/**
 * Transient network / 5xx retry with exponential backoff + jitter.
 * Max 2 attempts total (1 initial + 1 retry). Never retries 4xx.
 */
export async function fetchWithTransientRetry(
  input: RequestInfo | URL,
  init?: RequestInit,
  opts?: { maxAttempts?: number },
): Promise<Response> {
  const maxAttempts = Math.min(2, Math.max(1, opts?.maxAttempts ?? 2));
  const since = quotaEpoch();
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(input, init);
      notifyRateLimitIfNeeded(res, since);
      if (res.status >= 400 && res.status < 500) return res;
      if (res.ok || attempt === maxAttempts) return res;
      const jitter = Math.floor(Math.random() * 200);
      await new Promise((r) => setTimeout(r, 300 * attempt + jitter));
    } catch (err) {
      lastError = err;
      if (attempt === maxAttempts) throw err;
      const jitter = Math.floor(Math.random() * 200);
      await new Promise((r) => setTimeout(r, 300 * attempt + jitter));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Request failed');
}

/** Auth headers for Worker API calls (Telegram initData and/or Firebase ID token). */
export function getApiAuthHeaders(): Record<string, string> {
  return authHeaders();
}

/** Explicitly establish an HttpOnly __session cookie on the server */
export async function createSessionCookie(idToken: string): Promise<boolean> {
  const base = apiBase();
  if (!base) return false;
  try {
    const res = await fetch(`${base}/api/auth/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ idToken }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Explicitly clear the HttpOnly __session cookie on the server */
export async function destroySessionCookie(): Promise<boolean> {
  const base = apiBase();
  if (!base) return false;
  try {
    const res = await fetch(`${base}/api/auth/logout`, {
      method: 'POST',
      credentials: 'same-origin',
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface ProviderFetchOptions {
  /** The user's own key. When set and a Worker is reachable, the request is relayed with this key. */
  userKey?: string;
  /**
   * The chat still sends this. Hosted Groq chat falls back without it. A direct vendor call
   * or a call with the user's own key never gets a fallback answer.
   */
  acceptFallback?: boolean;
}

/** The request header the Worker's relay reads (ACCEPT_FALLBACK_HEADER in worker/providerRelay.ts). */
export const ACCEPT_FALLBACK_HEADER = 'x-accept-fallback';

export async function providerFetch(providerId: string, path: string, directUrl: string, init: RequestInit, opts: ProviderFetchOptions = {}): Promise<Response> {
  const relayOwnKey = Boolean(opts.userKey) && opts.userKey !== 'proxy' && canRelayWithOwnKey(providerId);
  const hostedKey = !opts.userKey || opts.userKey === 'proxy';

  if (!relayOwnKey && !(hostedKey && isProxyMode())) {
    return fetch(directUrl, init);
  }

  if (hostedAuthBlocked()) {
    return hostedAuthCircuitResponse(clientHasHostedIdentity());
  }

  const since = quotaEpoch();
  const headers = new Headers(init.headers || {});
  headers.delete('authorization');
  headers.delete('x-api-key');
  headers.delete('nv-organization-id');
  headers.delete(ACCEPT_FALLBACK_HEADER);
  for (const [name, value] of Object.entries(auditRunHeaders())) headers.set(name, value);
  let res: Response;
  if (relayOwnKey) {
    headers.set('x-provider-key', opts.userKey as string);
    res = await fetch(`${apiBase()}/api/providers/${providerId}${path}`, { ...init, headers });
  } else {
    if (opts.acceptFallback) headers.set(ACCEPT_FALLBACK_HEADER, '1');
    res = await workerFetchWithAuthRetry(`${apiBase()}/api/providers/${providerId}${path}`, { ...init, headers });
  }
  updateQuotaFromHeaders(res.headers, since);
  noteScoutReceipt(res.headers.get('x-scout-receipt'));
  if ((res.status === 401 || res.status === 403) && !(await isAuditSiteMismatch(res))) {
    noteHostedAuthFailure(res.status, providerId);
  }
  if (res.status === 402) {
    try {
      const clone = res.clone();
      const body = await clone.json();
      // Only true quota exhaustion triggers the paywall modal.
      // Upstream provider billing failures, tier checks, and custom BYOK 402s must not trigger it.
      if (body?.code === 'PAYWALL_EXCEEDED' || body?.code === 'QUOTA_EXCEEDED') {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('luminara-open-paywall', {
            detail: {
              reason: toUserFacingText(body.error, 'Daily free limit reached'),
              code: body.code,
              requiredTier: body.requiredTier,
              provider: body.provider,
              limit: body.limit,
              used: body.used,
              remaining: body.remaining,
            }
          }));
        }
      }
    } catch {}
  }
  return res;
}

export function geminiProxyHttpOptions(): { baseUrl: string; headers: Record<string, string> } {
  return { baseUrl: `${apiBase()}/api/providers/gemini`, headers: authHeaders() };
}

// ---- Live Quota Store & Paywall Interceptor --------------------------------------------------

export { getCurrentQuotaSync, subscribeQuota, type QuotaInfo };
export { getAskQuotaSync, subscribeAskQuota, type AskQuotaInfo } from './plans/quotaSnapshot';

/** Paid hosted engines (NIM / Ollama Cloud / OpenRouter) require an active plan when not BYOK. */
export const PAID_HOSTED_PROVIDER_IDS = ['nim', 'ollama', 'openrouter', 'dataforseo'] as const;

export function isPaidHostedProvider(providerId: string): boolean {
  return (PAID_HOSTED_PROVIDER_IDS as readonly string[]).includes(providerId);
}

/** Best-effort client view of an active Stars/TON/license plan (from quota headers or /api/auth/quota). */
export function hasActivePaidPlanSync(): boolean {
  const q = getCurrentQuotaSync();
  if (!q) return false;
  if (q.isUnlimited) return true;
  if (typeof q.expiresAt === 'number' && q.expiresAt > Date.now()) return true;
  if (q.plan && q.plan !== 'free' && q.plan !== 'active') {
    // Named plans from quota endpoint (starter/growth/agency/...)
    return true;
  }
  // Some paths set plan:'active' with isUnlimited for subscribers.
  if (q.plan === 'active' && q.isUnlimited) return true;
  return false;
}

/**
 * Telegram initData or a Firebase ID token. Anonymous browsers are not an identity.
 * HttpOnly cookies are not readable here; the Worker still rejects hosted calls without one of these.
 */
export function clientHasHostedIdentity(): boolean {
  try {
    if (getInitDataRaw()) return true;
  } catch {
    /* Telegram bridge absent */
  }
  try {
    if (readCachedFirebaseIdToken()) return true;
  } catch {
    /* Firebase absent */
  }
  return false;
}

/** Pure gate: free hosted keys need identity; paid hosted keys need an active plan. */
export function hostedProviderKeyDecision(input: {
  proxyReady: boolean;
  paidProvider: boolean;
  paidPlan: boolean;
  hasIdentity: boolean;
}): boolean {
  if (!input.proxyReady) return false;
  if (input.paidProvider) return input.paidPlan;
  return input.hasIdentity;
}

/**
 * True when the Worker may inject a hosted key for this provider for the current user.
 * Sync only. Call ensureHostedProviderReady() before Instant Audit resolves keys.
 */
/** Hosted DataForSEO is paid research: Agency apiAccess only (APS invariant 2), matching the Worker. */
function hasPlanForHostedProvider(providerId: string): boolean {
  return providerId === 'dataforseo'
    ? entitlementsFor(getCurrentQuotaSync()?.plan).apiAccess
    : hasActivePaidPlanSync();
}

export function canUseHostedProviderKey(providerId: string): boolean {
  return hostedProviderKeyDecision({
    proxyReady: isProxyMode() && isProviderConfiguredOnServer(providerId),
    paidProvider: isPaidHostedProvider(providerId),
    paidPlan: hasPlanForHostedProvider(providerId),

    hasIdentity: clientHasHostedIdentity(),
  });
}

/**
 * Why Instant Audit will or will not use a provider.
 * Order matches ConfigService.getKey, then canUseHostedProviderKey:
 * local/env key, proxy health, Worker provider list, paid plan, signed-in identity.
 */
export type HostedProviderDecisionReason =
  | 'byok'
  | 'hosted'
  | 'no_health'
  | 'not_configured'
  | 'no_identity'
  | 'paid_required';

/** Storage and Vite env slots. Keep aligned with ConfigService.getKey accessors. */
const PROVIDER_BYOK_SLOTS: Record<string, { storageKey: string; viteKey: string }> = {
  groq: { storageKey: 'luminara_groq_key', viteKey: 'VITE_GROQ_API_KEY' },
  nim: { storageKey: 'luminara_nvidia_key', viteKey: 'VITE_NVIDIA_API_KEY' },
  ollama: { storageKey: 'luminara_ollama_key', viteKey: 'VITE_OLLAMA_API_KEY' },
  openrouter: { storageKey: 'luminara_openrouter_key', viteKey: 'VITE_OPENROUTER_API_KEY' },
  freellm: { storageKey: 'luminara_freellm_key', viteKey: 'VITE_FREELLM_API_KEY' },
  gemini: { storageKey: 'luminara_api_key', viteKey: 'VITE_GEMINI_API_KEY' },
  tavily: { storageKey: 'luminara_tavily_key', viteKey: 'VITE_TAVILY_API_KEY' },
  exa: { storageKey: 'luminara_exa_key', viteKey: 'VITE_EXA_API_KEY' },
  firecrawl: { storageKey: 'luminara_firecrawl_key', viteKey: 'VITE_FIRECRAWL_API_KEY' },
};

function readStoredKey(storageKey: string): string {
  try {
    if (typeof window === 'undefined') return '';
    const stored = localStorage.getItem(storageKey);
    return stored && stored.trim() ? stored.trim() : '';
  } catch {
    return '';
  }
}

function readViteKey(viteKey: string): string {
  try {
    const env = (import.meta as { env?: Record<string, unknown> }).env;
    const val = env ? env[viteKey] : '';
    return typeof val === 'string' && val.trim() ? val.trim() : '';
  } catch {
    return '';
  }
}

/** True when a real local or baked-in key is present. The hosted 'proxy' sentinel is not a BYOK key. */
function hasByokProviderKey(providerId: string): boolean {
  if (providerId === 'dataforseo') {
    if (readStoredKey('luminara_dataforseo_key')) return true;
    return Boolean(readStoredKey('luminara_dataforseo_login') && readStoredKey('luminara_dataforseo_password'));
  }
  const slot = PROVIDER_BYOK_SLOTS[providerId];
  if (!slot) return false;
  return Boolean(readStoredKey(slot.storageKey) || readViteKey(slot.viteKey));
}

/** The engines that write an answer. ConfigService.getNativePriority orders them. */
export const NATIVE_ENGINE_IDS = ['groq', 'nim', 'openrouter', 'ollama', 'freellm'] as const;

/**
 * The free daily hosted allowance is used up and still applies: limited, nothing left, no invite
 * bonus, the UTC reset not reached, and no own key for a model that writes the answer (those
 * calls are not metered; a search or crawl key alone still needs the hosted model).
 */
export function hostedAllowanceSpent(q: QuotaInfo): boolean {
  return !q.isUnlimited
    && q.remaining <= 0
    && (!q.bonusRemaining || q.bonusRemaining <= 0)
    && Date.now() < q.resetAt
    && !NATIVE_ENGINE_IDS.some(hasByokProviderKey);
}

export function hostedProviderDecisionReason(providerId: string): HostedProviderDecisionReason {
  if (hasByokProviderKey(providerId)) return 'byok';
  if (!isProxyMode()) return 'no_health';
  if (!isProviderConfiguredOnServer(providerId)) return 'not_configured';
  if (isPaidHostedProvider(providerId)) {
    return hasPlanForHostedProvider(providerId) ? 'hosted' : 'paid_required';
  }
  return clientHasHostedIdentity() ? 'hosted' : 'no_identity';
}

function firecrawlSkipDetail(reason: HostedProviderDecisionReason): string {
  switch (reason) {
    case 'no_identity': return 'add a key in Settings, or sign in';
    case 'no_health': return 'status not ready';
    case 'not_configured': return 'not set up';
    case 'paid_required': return 'needs a paid plan or your key';
    case 'byok': return 'your key';
    case 'hosted': return 'ready';
  }
}

/** Short page-fetch clause. Empty when a key or the hosted proxy will be used. */
export function formatFirecrawlSkipDetail(reason: HostedProviderDecisionReason): string {
  if (reason === 'hosted' || reason === 'byok') return '';
  return `Page fetch did not run (${firecrawlSkipDetail(reason)})`;
}

export function formatPageFetchClause(reason: HostedProviderDecisionReason): string {
  if (reason === 'hosted') return 'Page fetch is ready';
  if (reason === 'byok') return 'Page fetch is using your key';
  return `Page fetch did not run (${firecrawlSkipDetail(reason)})`;
}

export function formatSearchSkipReason(reason: HostedProviderDecisionReason): string {
  switch (reason) {
    case 'no_identity': return 'Search did not run.';
    case 'no_health': return 'Search is not ready.';
    case 'not_configured': return 'Search is not set up.';
    case 'paid_required': return 'Search needs a paid plan or your key.';
    case 'byok': return 'Search is using your key.';
    case 'hosted': return 'Search is ready.';
  }
}

function formatModelClause(reason: HostedProviderDecisionReason): string {
  switch (reason) {
    case 'hosted':
    case 'byok':
      return '';
    case 'no_identity': return 'Writing model did not run';
    case 'no_health': return 'Writing model is not ready';
    case 'not_configured': return 'Writing model is not set up';
    case 'paid_required': return 'Writing model needs a paid plan or your key';
  }
}

/** One Mission Control line for page fetch, search, and the writing model. The model is named only when it will not run. */
export function formatInstantAuditProviderSummary(): string {
  const page = formatPageFetchClause(hostedProviderDecisionReason('firecrawl'));
  const tavily = hostedProviderDecisionReason('tavily');
  const search = tavily === 'hosted'
    ? 'Search is ready'
    : tavily === 'byok'
      ? 'Search is using your key'
      : formatSearchSkipReason(tavily).replace(/\.$/, '');
  const model = formatModelClause(hostedProviderDecisionReason('groq'));
  return model ? `${page} · ${search} · ${model}` : `${page} · ${search}`;
}

/** Crew error record. Not a provider failure: guest teasers ignore this prefix. */
export const PROVIDER_DECISIONS_RECORD_PREFIX = 'provider_decisions ';

export function providerDecisionsErrorRecord(): string {
  const parts = ['firecrawl', 'tavily', 'groq'].map(
    (id) => `${id}=${hostedProviderDecisionReason(id)}`,
  );
  return `${PROVIDER_DECISIONS_RECORD_PREFIX}${parts.join(' ')}`;
}

export function isProviderDecisionRecord(err: string): boolean {
  return err.trim().startsWith(PROVIDER_DECISIONS_RECORD_PREFIX);
}

export interface HostedProviderReady {
  healthOk: boolean;
  hasIdentity: boolean;
  groq: boolean;
  tavily: boolean;
  firecrawl: boolean;
}

function readHostedProviderReady(): HostedProviderReady {
  return {
    healthOk: getServerHealthSync().ok === true,
    hasIdentity: clientHasHostedIdentity(),
    groq: canUseHostedProviderKey('groq'),
    tavily: canUseHostedProviderKey('tavily'),
    firecrawl: canUseHostedProviderKey('firecrawl'),
  };
}

/**
 * Recheck Worker /api/health and await a Firebase ID token so the sync cache is
 * populated when a session exists. Call this before Instant Audit resolves
 * Firecrawl, Tavily, or Groq. A repeat call in the same few seconds reuses a
 * successful health snapshot and still awaits a missing token.
 */
export async function ensureHostedProviderReady(): Promise<HostedProviderReady> {
  const healthFresh =
    hostedReadyAt > 0 &&
    Date.now() - hostedReadyAt < HOSTED_READY_TTL_MS &&
    getServerHealthSync().ok === true;
  await Promise.all([
    healthFresh ? Promise.resolve(getServerHealthSync()) : loadServerHealth({ force: true }),
    loadFirebaseAuth().then((auth) => auth.ensureFirebaseIdTokenCached()),
  ]);
  if (getServerHealthSync().ok === true) hostedReadyAt = Date.now();
  return readHostedProviderReady();
}

/** `since`: quotaEpoch() read before the request was sent. */
export function updateQuotaFromHeaders(headers: Headers, since = quotaEpoch()): void {
  const rem = headers.get('x-quota-remaining');
  const lim = headers.get('x-quota-limit');
  const rst = headers.get('x-quota-reset');
  if (rem !== null || lim !== null) {
    const isUnlimited = rem === 'unlimited' || lim === 'unlimited';
    // An Ask answer reports the Ask allowance. It must not overwrite the audit counter.
    const bucket = headers.get('x-quota-bucket');
    if (bucket === 'ask' || bucket === 'ask-search') {
      writeAskQuota({
        limit: isUnlimited ? -1 : (Number(lim) || 0),
        remaining: isUnlimited ? -1 : (Number(rem) || 0),
        isUnlimited,
      }, since);
      return;
    }
    const limitNum = isUnlimited ? -1 : (Number(lim) || 0);
    const remNum = isUnlimited ? -1 : (Number(rem) || 0);
    const resetSec = Number(rst) || 0;
    const used = isUnlimited ? 0 : Math.max(0, limitNum - remNum);
    const bonusHeader = headers.get('x-quota-bonus');
    const bonusRemaining = bonusHeader == null || bonusHeader === '' ? undefined : Number(bonusHeader);
    // The headers name no plan: unlimited keeps the paid plan the boot or quota read named.
    const known = getCurrentQuotaSync();
    const paid = isUnlimited && normalizePlanId(known?.plan) !== 'free' ? known : null;
    writeQuotaSnapshot({
      limit: limitNum,
      used,
      remaining: remNum,
      resetSec,
      isUnlimited,
      plan: paid?.plan ?? (isUnlimited ? 'active' : 'free'),
      expiresAt: paid?.expiresAt,
      bonusRemaining: Number.isFinite(bonusRemaining) ? bonusRemaining : undefined,
    }, since);
  }
}

let accountSignedIn: boolean | null = null;

export function setAccountSignedIn(value: boolean | null): void {
  accountSignedIn = value;
}

/** False only when auth has resolved and nobody is signed in. */
export function accountCallsAllowed(): boolean {
  return accountSignedIn !== false;
}

export function accountKnownSignedIn(): boolean {
  return accountSignedIn === true;
}

export async function fetchQuotaStatus(): Promise<QuotaInfo | null> {
  if (accountSignedIn !== true) return null;
  // The boot wrote its quota into the snapshot when it answered.
  if (await takeAccountBoot()) return getCurrentQuotaSync();
  const base = apiBase();
  if (!base) return null;
  const since = quotaEpoch();
  try {
    const r = await workerFetchWithAuthRetry(`${base}/api/auth/quota`);
    if (!r.ok) return null;
    const data = await r.json();
    if (data.ok) {
      writeQuotaSnapshot({
        limit: data.limit,
        used: data.used,
        remaining: data.remaining,
        resetSec: data.resetSec,
        isUnlimited: data.isUnlimited,
        plan: data.plan,
        expiresAt: data.expiresAt,
        bonusRemaining: typeof data.bonusRemaining === 'number' ? data.bonusRemaining : undefined,
      }, since);
      if (typeof data.askLimit === 'number' && typeof data.askRemaining === 'number') {
        writeAskQuota({
          limit: data.askLimit,
          remaining: data.askRemaining,
          isUnlimited: data.askLimit < 0,
        }, since);
      }
      return getCurrentQuotaSync();
    }
  } catch {}
  return null;
}

import type { EncryptedKeyBag } from './crypto/envelopeEncryptionService';

/** Product memory + optional BYOK bag stored per linked account in D1/KV. */
export type WorkspacePayload = {
  storage?: Record<string, string>;
  /** Zero-knowledge client-side encrypted key bag (AES-256-GCM + PBKDF2) */
  encryptedKeys?: EncryptedKeyBag;
};

export async function fetchWorkspace(): Promise<{
  ok: boolean;
  accountId?: string;
  updatedAt?: number;
  payload?: WorkspacePayload;
  error?: string;
}> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'No API' };
  const r = await workerFetchWithAuthRetry(`${base}/api/workspace`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) return { ok: false, error: data.error || `HTTP ${r.status}` };
  return {
    ok: true,
    accountId: data.accountId,
    updatedAt: data.updatedAt,
    payload: data.payload || {},
  };
}

/** `baseVersion` is the server `updatedAt` the copy was based on; any other gets 409 and the stored copy. */
export async function putWorkspaceRemote(input: {
  baseVersion: number;
  payload: WorkspacePayload;
}): Promise<{
  ok: boolean;
  conflict?: boolean;
  accountId?: string;
  updatedAt?: number;
  payload?: WorkspacePayload;
  error?: string;
  status?: number;
}> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'No API' };
  const r = await workerFetchWithAuthRetry(`${base}/api/workspace`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 409) {
    return {
      ok: false,
      conflict: true,
      accountId: data.accountId,
      updatedAt: data.updatedAt,
      payload: data.payload,
    };
  }
  if (!r.ok) return { ok: false, error: data.error || `HTTP ${r.status}`, status: r.status };
  return { ok: true, accountId: data.accountId, updatedAt: data.updatedAt };
}

/**
 * Link Telegram Mini App session with Firebase (both auth headers required).
 * Sends `{ confirm: true }` only when the caller passes `confirm: true` after
 * the Settings dialog. A missing confirm does not call the Worker.
 */
export async function linkTelegramFirebaseAccounts(opts?: { confirm?: boolean }): Promise<{
  ok: boolean;
  accountId?: string;
  error?: string;
}> {
  if (opts?.confirm !== true) {
    return { ok: false, error: 'Confirm the link before accounts are merged.' };
  }
  const base = apiBase();
  if (!base) return { ok: false, error: 'No API' };
  const r = await workerFetchWithAuthRetry(`${base}/api/auth/link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ confirm: true }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) return { ok: false, error: data.error || `HTTP ${r.status}` };
  return { ok: true, accountId: data.accountId };
}

export function openPaywallModal(reason?: unknown): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('luminara-open-paywall', {
      detail: { reason: toUserFacingText(reason, 'Daily free limit reached') },
    }));
  }
}

export async function activateLicenseKey(key: string): Promise<{
  ok: boolean;
  plan?: string;
  expiresAt?: number;
  durationDays?: number;
  error?: string;
}> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'Worker API is unreachable' };
  const r = await workerFetchWithAuthRetry(`${base}/api/license/activate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key }),
  });
  const data = await r.json().catch(() => ({}));
  if (data.ok) {
    await fetchQuotaStatus();
  }
  return data;
}

// ---- Telegram account endpoints -------------------------------------------------------------

export interface TelegramSession {
  user: { id: number; first_name: string; last_name?: string; username?: string; photo_url?: string; is_premium?: boolean };
  subscription: { plan: string; expiresAt: number; startedAt: number } | null;
  startParam?: string;
}

export type TelegramAuthResult =
  | { status: 'ok'; session: TelegramSession }
  | { status: 'invalid'; error: string }
  | { status: 'unavailable'; error: string };

/**
 * Validate Mini App initData with the Worker.
 * - ok: signature accepted
 * - invalid: 401 / bad signature (do not soft-open the product gate)
 * - unavailable: missing config, network, or 5xx (soft-open if initData present)
 */
export async function telegramAuth(): Promise<TelegramAuthResult> {
  const initData = getInitDataRaw();
  if (!initData) return { status: 'unavailable', error: 'missing_init_data' };
  if (!apiBase()) return { status: 'unavailable', error: 'api_base_missing' };
  try {
    const r = await fetch(`${apiBase()}/api/telegram/auth`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ initData }),
    });
    if (r.status === 401) {
      const data = await r.json().catch(() => ({}));
      return { status: 'invalid', error: String((data as { error?: string }).error || 'initData rejected') };
    }
    if (!r.ok) {
      return { status: 'unavailable', error: `http_${r.status}` };
    }
    const data = await r.json();
    if (data?.ok) {
      return { status: 'ok', session: data as TelegramSession };
    }
    return { status: 'unavailable', error: 'malformed_auth_response' };
  } catch (e) {
    return {
      status: 'unavailable',
      error: e instanceof Error ? e.message : 'network_error',
    };
  }
}

export async function createStarsInvoice(plan: string): Promise<string> {
  const initData = getInitDataRaw();
  if (!initData) throw new Error('Open the app inside Telegram to subscribe with Stars.');
  let r: Response;
  try {
    r = await fetch(`${apiBase()}/api/telegram/invoice`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ initData, plan }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    if (e instanceof Error && e.name === 'TimeoutError') {
      throw new Error('Could not create the Stars invoice. Try again.');
    }
    throw e;
  }
  const data = await r.json();
  if (!r.ok || !data.ok) throw new Error(data.error || 'Could not create invoice');
  return data.url as string;
}

/** The Worker decides the buyer, the price, the receipt email and both return URLs. The client names the plan only. */
export async function createStripeCheckout(input: {
  planId: string;
}): Promise<{ ok: boolean; checkoutUrl?: string; sessionId?: string; error?: string }> {
  try {
    const res = await workerFetchWithAuthRetry('/api/stripe/create-checkout-session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    const data = (await res.json()) as any;
    if (!res.ok || !data.ok) {
      return { ok: false, error: data?.error || `HTTP ${res.status}` };
    }
    return { ok: true, checkoutUrl: data.checkoutUrl, sessionId: data.sessionId };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Network error initiating card checkout' };
  }
}


export interface SentinelTargetClient {
  id: string;
  domain: string;
  brandName: string;
  keywords?: string[];
  lastStatus?: string;
  reauditCadence?: string;
  competitorNames?: string[];
}

export async function registerSentinelTarget(input: {
  domain: string;
  brandName?: string;
  keywords?: string[];
  competitorNames?: string[];
  reauditCadence?: string;
}): Promise<SentinelTargetClient> {
  const base = apiBase();
  if (!base) throw new Error('API unavailable');
  const r = await workerFetchWithAuthRetry(`${base}/api/sentinel/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.ok) {
    throw new Error(data.error || `Sentinel register failed (${r.status})`);
  }
  return data.target as SentinelTargetClient;
}

export async function fetchSentinelStatus(): Promise<{ ok: boolean; targets: SentinelTargetClient[] }> {
  const base = apiBase();
  if (!base) return { ok: false, targets: [] };
  const r = await workerFetchWithAuthRetry(`${base}/api/sentinel/status`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.ok) return { ok: false, targets: [] };
  return { ok: true, targets: (data.targets || []) as SentinelTargetClient[] };
}

/**
 * Agency server Oracle SSE (feature-flagged on Worker).
 * Paid tools are opt-in: pass invokeTool + confirmTool:true (e.g. research_keywords).
 * Message regex auto-invoke only when Worker ORACLE_AUTO_TOOLS=true.
 * App.tsx prefers this path when the user is signed in and apiBase() is set;
 * soft-fails back to geminiService.streamQuery for guests / 403 / ORACLE_DISABLED.
 */
export async function* streamOracleChat(input: {
  message: string;
  sessionId?: string;
  projectId?: string;
  history?: Array<{ role: string; content: string }>;
  /** Explicit paid tool (e.g. research_keywords). Requires confirmTool:true. */
  invokeTool?: 'research_keywords';
  /** Confirms paid tool side effects when invokeTool is set. */
  confirmTool?: boolean;
  /** A continue turn after an approval card: only the action id is sent, never text. */
  continueAfterAction?: string;
  /** Most of the message was pasted into the composer. */
  pasted?: boolean;
  signal?: AbortSignal;
}): AsyncGenerator<
  | { type: 'token'; text: string }
  | {
      type: 'tool';
      tool: string;
      stage: string;
      output?: string;
      reason?: string;
      toolId?: string;
      /** Code-built receipt line ("Searched ... (5 results)"). */
      summary?: string;
      measured?: boolean;
      /** Approval card fields (stage needs_approval). */
      actionId?: string;
      preview?: string;
      costNote?: string;
      expiresAt?: number;
      tainted?: boolean;
    }
  | { type: 'status'; stage: string; text?: string }
  | { type: 'monitor'; ok: boolean; flags: string[]; notes?: string[] }
  | {
      type: 'provenance';
      runId: string;
      skillSlug?: string;
      skillVersion?: number;
      /** True when a published Oracle role named another company and the bundled role ran instead. */
      roleOverrideRejected?: boolean;
      validation?: {
        ok: boolean;
        summary?: { block: number; warn: number; info: number };
        findings?: Array<Record<string, unknown>>;
      };
    }
  | { type: 'error'; error: string; code?: string; fallback?: boolean }
  | {
      type: 'done';
      ok: boolean;
      sessionId?: string;
      monitor?: { ok: boolean; flags: string[] };
      /** What Oracle checked this turn (agent mode). */
      receipts?: Array<{ tool: string; status: string; summary: string; measured: boolean }>;
      fallback?: boolean;
    }
> {
  const base = apiBase();
  if (!base) {
    yield { type: 'error', error: 'Worker API is unreachable', code: 'NO_API' };
    return;
  }
  const networkError = (err: unknown) => ({
    type: 'error' as const,
    error: err instanceof Error && err.message ? err.message : 'Network error',
    code: 'NETWORK',
  });
  let r: Response;
  try {
    r = await workerFetchWithAuthRetry(`${base}/api/oracle/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({
        message: input.continueAfterAction ? '' : input.message,
        sessionId: input.sessionId,
        projectId: input.projectId,
        history: input.history,
        surface: isDesktopShell() ? 'desktop' : 'web',
        ...(input.pasted ? { pasted: true } : {}),
        ...(input.invokeTool ? { invokeTool: input.invokeTool, confirmTool: Boolean(input.confirmTool) } : {}),
        ...(input.continueAfterAction ? { kind: 'continue', actionId: input.continueAfterAction } : {}),
      }),
      signal: input.signal,
    });
  } catch (err) {
    if (input.signal?.aborted) return;
    yield networkError(err);
    return;
  }
  if (!r.ok || !r.body) {
    const data = await r.json().catch(() => ({}));
    yield {
      type: 'error',
      error: String((data as { error?: string }).error || `Oracle chat failed (${r.status})`),
      code: String((data as { code?: string }).code || 'ORACLE_HTTP'),
      fallback: Boolean((data as { fallback?: boolean }).fallback),
    };
    return;
  }

  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName = 'message';

  while (true) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch (err) {
      if (input.signal?.aborted) return;
      yield networkError(err);
      return;
    }
    const { done, value } = chunk;
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n');
    buffer = parts.pop() || '';
    for (const line of parts) {
      const trimmed = line.trimEnd();
      if (trimmed.startsWith('event:')) {
        eventName = trimmed.slice(6).trim();
        continue;
      }
      if (!trimmed.startsWith('data:')) continue;
      const dataStr = trimmed.slice(5).trim();
      try {
        const data = JSON.parse(dataStr) as Record<string, unknown>;
        if (eventName === 'token' && typeof data.text === 'string') {
          yield { type: 'token', text: data.text };
        } else if (eventName === 'tool') {
          yield {
            type: 'tool',
            tool: String(data.tool || 'tool'),
            stage: String(data.stage || 'running'),
            output: typeof data.output === 'string' ? data.output : undefined,
            reason: typeof data.reason === 'string' ? data.reason : undefined,
            toolId: typeof data.toolId === 'string' ? data.toolId : undefined,
            summary: typeof data.summary === 'string' ? data.summary : undefined,
            measured: typeof data.measured === 'boolean' ? data.measured : undefined,
            actionId: typeof data.actionId === 'string' ? data.actionId : undefined,
            preview: typeof data.preview === 'string' ? data.preview : undefined,
            costNote: typeof data.costNote === 'string' ? data.costNote : undefined,
            expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : undefined,
            tainted: typeof data.tainted === 'boolean' ? data.tainted : undefined,
          };
        } else if (eventName === 'status') {
          yield { type: 'status', stage: String(data.stage || ''), text: typeof data.text === 'string' ? data.text : undefined };
        } else if (eventName === 'monitor') {
          yield {
            type: 'monitor',
            ok: Boolean(data.ok),
            flags: Array.isArray(data.flags) ? data.flags.map(String) : [],
            notes: Array.isArray(data.notes) ? data.notes.map(String) : undefined,
          };
        } else if (eventName === 'provenance' && typeof data.runId === 'string') {
          const validation = data.validation as
            | {
                ok?: boolean;
                summary?: { block: number; warn: number; info: number };
                findings?: Array<Record<string, unknown>>;
              }
            | undefined;
          yield {
            type: 'provenance',
            runId: data.runId,
            skillSlug: typeof data.skillSlug === 'string' ? data.skillSlug : undefined,
            skillVersion: typeof data.skillVersion === 'number' ? data.skillVersion : undefined,
            validation: validation
              ? {
                  ok: Boolean(validation.ok),
                  summary: validation.summary,
                  findings: Array.isArray(validation.findings) ? validation.findings : undefined,
                }
              : undefined,
          };
        } else if (eventName === 'error') {
          yield {
            type: 'error',
            error: String(data.error || 'Oracle error'),
            code: typeof data.code === 'string' ? data.code : undefined,
            fallback: Boolean(data.fallback),
          };
        } else if (eventName === 'done') {
          const mon = data.monitor as { ok?: boolean; flags?: unknown } | undefined;
          const agent = data.agent as { receipts?: unknown } | undefined;
          const receipts = Array.isArray(agent?.receipts)
            ? agent.receipts.flatMap((r) => {
                if (!r || typeof r !== 'object') return [];
                const row = r as Record<string, unknown>;
                return [
                  {
                    tool: String(row.tool || ''),
                    status: String(row.status || ''),
                    summary: String(row.summary || ''),
                    measured: Boolean(row.measured),
                  },
                ];
              })
            : undefined;
          yield {
            type: 'done',
            ok: Boolean(data.ok),
            sessionId: typeof data.sessionId === 'string' ? data.sessionId : undefined,
            monitor: mon
              ? {
                  ok: Boolean(mon.ok),
                  flags: Array.isArray(mon.flags) ? mon.flags.map(String) : [],
                }
              : undefined,
            receipts,
            fallback: Boolean(data.fallback),
          };
        }
      } catch {
        // ignore malformed SSE
      }
      eventName = 'message';
    }
  }
}

/** An approval card as the server shows it (no arguments). */
export type OracleActionCard = {
  actionId: string;
  toolName: string;
  preview: string;
  costNote: string;
  tainted: boolean;
  status: string;
  summary: string | null;
  createdAt: number;
  expiresAt: number;
};

/** Approve or reject an Oracle approval card. The server runs the stored action, never request data. */
export async function decideOracleAction(
  actionId: string,
  approved: boolean,
  sessionId = 'default',
): Promise<{ ok: boolean; status: string; summary?: string; action?: OracleActionCard }> {
  const base = apiBase();
  if (!base) return { ok: false, status: 'unavailable' };
  try {
    const r = await workerFetchWithAuthRetry(`${base}/api/oracle/session/${encodeURIComponent(sessionId)}/approval`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ actionId, approved }),
    });
    const data = (await r.json().catch(() => ({}))) as { ok?: boolean; status?: string; summary?: string; action?: OracleActionCard };
    return { ok: Boolean(data.ok), status: String(data.status || (r.ok ? 'ok' : 'error')), summary: data.summary, action: data.action };
  } catch {
    return { ok: false, status: 'network' };
  }
}

/** Approval cards that survive a reload: the session's recent cards, newest first. */
export async function loadOracleActions(sessionId = 'default'): Promise<OracleActionCard[]> {
  const base = apiBase();
  if (!base) return [];
  try {
    const r = await workerFetchWithAuthRetry(`${base}/api/oracle/session/${encodeURIComponent(sessionId)}/history`, { method: 'GET' });
    if (!r.ok) return [];
    const data = (await r.json().catch(() => ({}))) as { actions?: OracleActionCard[] };
    return Array.isArray(data.actions) ? data.actions : [];
  } catch {
    return [];
  }
}

export async function startAuditRun(input: {
  targetUrl: string;
  projectId?: string;
}): Promise<{ ok: boolean; runId?: string; status?: string; error?: string; code?: string }> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'API unavailable', code: 'NO_API' };
  const r = await workerFetchWithAuthRetry(`${base}/api/audit/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await r.json().catch(() => ({}));
  return data as { ok: boolean; runId?: string; status?: string; error?: string; code?: string };
}

export async function fetchAuditRun(
  runId: string,
): Promise<{ ok: boolean; run?: Record<string, unknown>; error?: string }> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'API unavailable' };
  const r = await workerFetchWithAuthRetry(`${base}/api/audit/runs/${encodeURIComponent(runId)}`);
  return (await r.json().catch(() => ({}))) as {
    ok: boolean;
    run?: Record<string, unknown>;
    error?: string;
  };
}

export {
  fetchEnquiryDesk,
  ingestEnquiryApi,
  appendEnquiryTurnApi,
  setEnquiryTakeoverApi,
  proposeBookingSlotsApi,
  decideBookingAppointmentApi,
  syncEnquiryToTwentyApi,
  recordOutcomeStageApi,
  sendRecoveryStepApi,
  fetchCmsMcpCatalogApi,
  classifyCmsRemediationApi,
  prepareCmsMcpCallApi,
} from './enquiries/enquiryApiClient';

export {
  unifiedMemoryClient,
  type ClientMemoryFactKind,
  type ClientScopedFact,
  type ClientTemporalEdge,
  type ClientVaultSnapshotRow,
  type UnifiedRecallResponse,
  type CreateVaultSnapshotResponse,
} from './memory/unifiedMemoryClient';



