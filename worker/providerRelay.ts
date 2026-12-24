import type { Env } from './env';
import { billingId, fetchWithTimeout, identify, json } from './workerUtils';
import { mintScoutReceipt } from './referrals';
import { scoutEvidenceDomain } from '../services/referrals/rules';
import { getActiveSubscription, checkHostedQuota, QUOTA_CAPACITY_ERROR, refundMeteredQuota, type QuotaStatus } from './quotaMiddleware';
import { sameSiteHost } from '../services/audit/sameSiteHost';
import { noteAuditRunSuccess, requestTargetHost, takeAuditRunCall } from './auditScoutRun';
import { requireApiAccess } from './apiAccess';
import { resolveRequestApiKey, type ApiKeyIdentity } from './apiKeyService';
import { bearerFromAuthorization } from './firebaseAuth';
import { checkPlanMonthlyCap, recordCostEvent, recordTokenUsageCost } from './budgets';
import { captureOptInTrajectory, isCleanRoomTrainingEligible } from './trainingFlywheel';
import { enforceDualKeySlidingLimit, withRateLimitHeaders } from './securityHardening';
import { entitlementsFor, normalizePlanId, type ApiKeyScope } from '../services/plans/planEntitlements';
import {
  WORKERS_AI_FALLBACK_PROVIDER,
  runWorkersAiChatFallback,
  type WorkersAiFallbackContext,
  type WorkersAiFallbackOutcome,
  type WorkersAiFallbackReason,
} from './workersAiFallback';
import { tryNvidiaChatFallback } from './nvidiaChatFallback';
import {
  MAX_BODY_BYTES,
  clampHostedChatCompletionsBody,
  clampHostedGeminiBody,
  clampHostedFirecrawlCrawlBody,
  clientIp,
  isGeminiModelActionAllowed,
  readBody,
  safePublicHostname,
  safePublicUrl,
  resolvesToPublicAddress,
  stripUpstreamHeaders,
} from './security';
import { dataForSeoBasicAuthHeader, envHasDataForSeo } from '../services/config/runtimeKeys';
import { allowDailyCap, EXA_FREE_DAILY_CAP, JEV_FREE_DAILY_CAP, readDailyCap } from './isolateDailyCap';

export const MAX_PROVIDER_KEY_LEN = 512;

export interface ProviderSpec {
  base: string | ((env: Env) => string);
  /** Only these path prefixes (after the provider id) may be proxied. */
  allow: string[];
  /** Applies the hosted (server) credential. */
  auth: (env: Env, headers: Headers, body: unknown) => { ok: boolean; body?: unknown };
  /** Applies a caller-supplied credential (bring-your-own-key). */
  byok: (key: string, headers: Headers, body: unknown) => { body?: unknown };
}

const UNSAFE_SUBPATH_RE = /%2e|%2f|%5c|\.\.|\\/i;

/**
 * Single-endpoint allowlist entries that must match exactly (no nested sub-paths or
 * trailing slashes) so hosted clamps (max_tokens, model allowlists, quota buckets) cannot
 * be bypassed via e.g. /chat/completions/ or /chat/completions/extra.
 */
const SINGLE_ENDPOINT_PATHS = new Set([
  '/chat/completions',
  '/v1/chat/completions',
  '/api/chat',
  '/api/generate',
  '/api/tags',
  '/search',
  '/scrape',
  '/map',
  '/contents',
  '/findSimilar',
  '/v1/systemone',
]);

/**
 * Rejects path traversal and encoded separator sequences (%2e, %2f, %5c, .., \) both
 * before and after URI decoding, plus malformed percent-encoding, empty segments (//),
 * and trailing slashes.
 */
export function hasUnsafeSubPath(subPath: string): boolean {
  if (!subPath || !subPath.startsWith('/')) return true;
  if (subPath.endsWith('/') || subPath.includes('//')) return true;
  if (UNSAFE_SUBPATH_RE.test(subPath)) return true;
  let decoded: string;
  try {
    decoded = decodeURIComponent(subPath);
  } catch {
    return true;
  }
  if (decoded.endsWith('/') || decoded.includes('//')) return true;
  if (UNSAFE_SUBPATH_RE.test(decoded)) return true;
  return false;
}

/** Pure helper so the allowlist can be unit-tested. */
export function isPathAllowed(spec: { allow: string[] } | undefined, subPath: string): boolean {
  if (!spec || hasUnsafeSubPath(subPath)) return false;
  return spec.allow.some(p => {
    if (subPath === p) return true;
    if (SINGLE_ENDPOINT_PATHS.has(p)) return false;
    return subPath.startsWith(`${p}/`) || subPath.startsWith(`${p}:`);
  });
}

/** OpenAI-compatible chat completion paths that get hosted token caps. */
export function isChatCompletionsPath(providerId: string, subPath: string): boolean {
  if (providerId === 'ollama' || providerId === 'luminara') {
    return subPath === '/v1/chat/completions' || subPath === '/api/chat' || subPath === '/api/generate';
  }
  return subPath === '/chat/completions';
}

/**
 * Hosted Groq chat is the only path that may fall through to NVIDIA and then Workers AI.
 * Every other provider, and every other Groq path, returns its own result or its own error.
 */
export function isWorkersAiFallbackPath(providerId: string, subPath: string): boolean {
  return providerId === 'groq' && subPath === '/chat/completions';
}

/**
 * Old clients send this header. Hosted Groq chat falls back without it. The header stays
 * allowed so those clients are not rejected at CORS.
 */
export const ACCEPT_FALLBACK_HEADER = 'x-accept-fallback';

/** A short machine-readable value (an error code or type, at most 64 characters), or null. Free text never passes. */
function upstreamErrorField(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value);
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(text) ? text : null;
}

/**
 * What an upstream error body says about itself, for a log line: its error code, type and
 * status when they are short identifiers. The error message is never read into this, because a
 * provider's message can quote the request or part of a key.
 */
export function upstreamErrorExcerpt(bodyText: string): { code: string | null; type: string | null; status: string | null } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { code: null, type: null, status: null };
  }
  const root = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  const err = root.error && typeof root.error === 'object' && !Array.isArray(root.error) ? (root.error as Record<string, unknown>) : {};
  return {
    code: upstreamErrorField(err.code) ?? upstreamErrorField(root.code),
    type: upstreamErrorField(err.type) ?? upstreamErrorField(root.type),
    status: upstreamErrorField(err.status) ?? upstreamErrorField(root.status),
  };
}

/**
 * Synthesize OpenAI-compatible SSE frames from a firewall-buffered JSON completion
 * so callers requesting stream:true on luminara still flow through the Edge 422 firewall.
 */
export function jsonCompletionToOpenAiSse(payload: Record<string, unknown>): string {
  const safePayload = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const id = typeof safePayload.id === 'string' && safePayload.id ? safePayload.id : `chatcmpl-${crypto.randomUUID()}`;
  const created = typeof safePayload.created === 'number' && Number.isFinite(safePayload.created)
    ? safePayload.created
    : Math.floor(Date.now() / 1000);
  const model = typeof safePayload.model === 'string' && safePayload.model ? safePayload.model : 'luminara-code';
  const choicesRaw = Array.isArray(safePayload.choices) ? safePayload.choices : [];
  const first = (choicesRaw[0] && typeof choicesRaw[0] === 'object' ? choicesRaw[0] : {}) as {
    message?: { content?: unknown; tool_calls?: unknown; reasoning_content?: unknown };
    finish_reason?: unknown;
  };
  const msg = first.message ?? {};
  const content = typeof msg.content === 'string' ? msg.content : '';
  const reasoning = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '';
  const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : undefined;
  const finishReason = typeof first.finish_reason === 'string' && first.finish_reason ? first.finish_reason : 'stop';

  const delta: Record<string, unknown> = { role: 'assistant', content };
  if (reasoning) delta.reasoning_content = reasoning;
  if (toolCalls && toolCalls.length > 0) {
    delta.tool_calls = toolCalls.map((tc, idx) => ({
      index: idx,
      ...(tc && typeof tc === 'object' ? (tc as Record<string, unknown>) : {}),
    }));
  }

  return [
    `data: ${JSON.stringify({
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: null }],
    })}\n\n`,
    `data: ${JSON.stringify({
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      ...(safePayload.usage ? { usage: safePayload.usage } : {}),
    })}\n\n`,
    'data: [DONE]\n\n',
  ].join('');
}

export const PROVIDERS: Record<string, ProviderSpec> = {
  groq: {
    base: 'https://api.groq.com/openai/v1',
    allow: ['/chat/completions', '/models'],
    auth: (env, h) => {
      const key = env.GROQ_API_KEY || env.GROQ_API_KEY_FALLBACK;
      if (!key) return { ok: false };
      h.set('Authorization', `Bearer ${key}`);
      return { ok: true };
    },
    byok: (key, h) => {
      h.set('Authorization', `Bearer ${key}`);
      return {};
    },
  },
  nim: {
    base: 'https://integrate.api.nvidia.com/v1',
    allow: ['/chat/completions', '/models'],
    auth: (env, h) => {
      if (!env.NVIDIA_API_KEY) return { ok: false };
      h.set('Authorization', `Bearer ${env.NVIDIA_API_KEY}`);
      if (env.NVIDIA_ORG_ID) h.set('NV-Organization-ID', env.NVIDIA_ORG_ID);
      return { ok: true };
    },
    byok: (key, h) => {
      // "key" may be "nvapi-...|orgId" so users with an org-scoped key can pass both.
      const [k, org] = key.split('|');
      h.set('Authorization', `Bearer ${k}`);
      if (org) h.set('NV-Organization-ID', org);
      return {};
    },
  },
  ollama: {
    base: (env: Env) => (env.OLLAMA_BASE_URL ? env.OLLAMA_BASE_URL.replace(/\/+$/, '') : 'https://ollama.com'),
    allow: ['/v1/chat/completions', '/v1/models', '/api/tags', '/api/generate', '/api/chat'],
    auth: (env, h) => {
      if (!env.OLLAMA_API_KEY) return { ok: false };
      h.set('Authorization', `Bearer ${env.OLLAMA_API_KEY}`);
      return { ok: true };
    },
    byok: (key, h) => {
      h.set('Authorization', `Bearer ${key}`);
      return {};
    },
  },
  luminara: {
    base: (env: Env) => String(env.LUMINARA_EDGE_URL || '').trim().replace(/\/+$/, ''),
    allow: ['/v1/chat/completions', '/v1/models'],
    auth: (env, h) => {
      const edgeUrl = String(env.LUMINARA_EDGE_URL || '').trim();
      const serviceToken = String(env.LUMINARA_EDGE_SERVICE_TOKEN || '').trim();
      if (!edgeUrl || !serviceToken) return { ok: false };
      h.set('Authorization', `Bearer ${serviceToken}`);
      h.set('X-Luminara-Service-Caller', 'luminara-suite');
      return { ok: true };
    },
    byok: (key, h) => {
      h.set('Authorization', `Bearer ${key}`);
      return {};
    },
  },
  openrouter: {
    base: 'https://openrouter.ai/api/v1',
    allow: ['/chat/completions', '/models'],
    auth: (env, h) => {
      if (!env.OPENROUTER_API_KEY) return { ok: false };
      h.set('Authorization', `Bearer ${env.OPENROUTER_API_KEY}`);
      h.set('HTTP-Referer', env.WEBAPP_URL || 'https://luminarasuite.com');
      h.set('X-Title', 'Luminara Suite');
      return { ok: true };
    },
    byok: (key, h) => {
      h.set('Authorization', `Bearer ${key}`);
      h.set('HTTP-Referer', 'https://luminarasuite.com');
      h.set('X-Title', 'Luminara Suite');
      return {};
    },
  },
  gemini: {
    base: 'https://generativelanguage.googleapis.com',
    // Prefix kept for isPathAllowed; proxyProvider also requires isGeminiModelActionAllowed.
    allow: ['/v1beta/models'],
    auth: (env, h) => {
      if (!env.GEMINI_API_KEY) return { ok: false };
      h.set('x-goog-api-key', env.GEMINI_API_KEY);
      return { ok: true };
    },
    byok: (key, h) => {
      h.set('x-goog-api-key', key);
      return {};
    },
  },
  tavily: {
    base: 'https://api.tavily.com',
    allow: ['/search'],
    auth: (env, _h, body) => {
      if (!env.TAVILY_API_KEY) return { ok: false };
      // Tavily takes the key in the JSON body.
      return { ok: true, body: { ...(body as object), api_key: env.TAVILY_API_KEY } };
    },
    byok: (key, _h, body) => ({ body: { ...(body as object), api_key: key } }),
  },
  firecrawl: {
    base: 'https://api.firecrawl.dev/v2',
    // /crawl is paid-tier only on hosted keys (see proxyProvider).
    allow: ['/scrape', '/crawl', '/map'],
    auth: (env, h) => {
      if (!env.FIRECRAWL_API_KEY) return { ok: false };
      h.set('Authorization', `Bearer ${env.FIRECRAWL_API_KEY}`);
      return { ok: true };
    },
    byok: (key, h) => {
      h.set('Authorization', `Bearer ${key}`);
      return {};
    },
  },
  exa: {
    base: 'https://api.exa.ai',
    allow: ['/search', '/contents', '/findSimilar'],
    auth: (env, h) => {
      if (!env.EXA_API_KEY) return { ok: false };
      h.set('x-api-key', env.EXA_API_KEY);
      return { ok: true };
    },
    byok: (key, h) => {
      h.set('x-api-key', key);
      return {};
    },
  },
  typesafe: {
    base: 'https://api.typesafe.ai',
    allow: ['/v1/systemone'],
    auth: (env, h) => {
      if (!env.TYPESAFE_API_KEY) return { ok: false };
      h.set('Authorization', `Bearer ${env.TYPESAFE_API_KEY}`);
      return { ok: true };
    },
    byok: (key, h) => {
      h.set('Authorization', `Bearer ${key}`);
      return {};
    },
  },
  dataforseo: {
    base: 'https://api.dataforseo.com',
    allow: [
      '/v3/ai_optimization',
      '/v3/serp',
      '/v3/dataforseo_labs',
      '/v3/backlinks',
      '/v3/domain_analytics',
      '/v3/keywords_data',
    ],
    auth: (env, h) => {
      if (!envHasDataForSeo(env)) return { ok: false };
      const header = dataForSeoBasicAuthHeader(
        `${String(env.DATAFORSEO_LOGIN).trim()}:${String(env.DATAFORSEO_PASSWORD).trim()}`,
      );
      if (!header) return { ok: false };
      h.set('Authorization', header);
      return { ok: true };
    },
    byok: (key, h) => {
      const header = dataForSeoBasicAuthHeader(key);
      if (header) h.set('Authorization', header);
      return {};
    },
  },
};

function makeFallbackResponse(
  outcome: Extract<WorkersAiFallbackOutcome, { answered: true }>,
  quotaGate: QuotaStatus | null,
): Response {
  // The client reads these to show "Answered by a fallback model" with the reply. They arrive
  // before the body, so a streamed reply is labelled too. corsHeaders (workerUtils.ts) exposes
  // them, so a client on another origin can read them as well.
  const fallbackHeaders: Record<string, string> = {
    'X-Provider-Fallback': WORKERS_AI_FALLBACK_PROVIDER,
    'X-Provider-Fallback-Model': outcome.model,
    'X-Provider-Fallback-Reason': outcome.reason,
  };
  if (quotaGate) {
    if (quotaGate.isUnlimited) {
      fallbackHeaders['X-Quota-Limit'] = 'unlimited';
      fallbackHeaders['X-Quota-Remaining'] = 'unlimited';
    } else if (quotaGate.limit > 0) {
      fallbackHeaders['X-Quota-Limit'] = String(quotaGate.limit);
      fallbackHeaders['X-Quota-Remaining'] = String(quotaGate.remaining);
      fallbackHeaders['X-Quota-Reset'] = String(quotaGate.resetSec);
      if (typeof quotaGate.bonusRemaining === 'number') {
        fallbackHeaders['X-Quota-Bonus'] = String(quotaGate.bonusRemaining);
      }
    }
    if (quotaGate.bucket) fallbackHeaders['X-Quota-Bucket'] = quotaGate.bucket;
  }
  if (outcome.streaming) {
    const streamHeaders = new Headers({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      ...fallbackHeaders,
    });
    return new Response(outcome.stream as BodyInit, { status: 200, headers: streamHeaders });
  }
  return json(outcome.completion, 200, fallbackHeaders);
}

/** The other hosted Groq key, when it is set and is not the key already on this request. */
function groqFallbackKey(env: Env, headers: Headers): string | null {
  const fallbackKey = env.GROQ_API_KEY_FALLBACK?.trim() || '';
  if (!fallbackKey) return null;
  const current = (headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  return fallbackKey === current ? null : fallbackKey;
}

function headersWithBearer(headers: Headers, key: string): Headers {
  const next = new Headers(headers);
  next.set('Authorization', `Bearer ${key}`);
  return next;
}

/** 401 and 402 stay the hosted-key errors. 429 and 5xx may be answered by Workers AI. */
function workersAiStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

/** Groq chat also falls through when the model rejects the request. A plain 413 or 422 stays itself. */
function chatFallbackStatus(status: number): boolean {
  return status === 400 || status === 404 || status === 408 || workersAiStatus(status);
}

const TOKEN_CAP_BODY = /rate_limit_exceeded|tokens per minute|rate limit reached/i;

/** A 413 is a token cap when Groq says so. Any other 413 is the caller's own body limit. */
async function chatShouldFallBack(res: Response): Promise<boolean> {
  if (chatFallbackStatus(res.status)) return true;
  if (res.status !== 413) return false;
  try {
    return TOKEN_CAP_BODY.test((await res.clone().text()).slice(0, 4_000));
  } catch {
    return false;
  }
}

function workersAiReason(status: number): WorkersAiFallbackReason {
  if (status === 429) return 'upstream_429';
  if (status >= 500 && status <= 599) return 'upstream_5xx';
  return 'upstream_4xx';
}

/**
 * Asks Workers AI to answer a hosted Groq chat call, or returns null so the caller sends its own error.
 * Bring-your-own-key calls, other providers, and a missing binding are null. A refusal or a binding
 * error is also null. No second quota check: the caller metered this request once.
 */
async function tryWorkersAiFallback(
  env: Env,
  request: Request,
  providerId: string,
  subPath: string,
  userKey: string,
  body: unknown,
  context: WorkersAiFallbackContext,
  quotaGate: QuotaStatus | null,
): Promise<Response | null> {
  if (userKey || !env.AI || request.method !== 'POST') return null;
  if (!isWorkersAiFallbackPath(providerId, subPath)) return null;
  try {
    const outcome = await runWorkersAiChatFallback(env.AI, body, context);
    if (!outcome.answered) return null;
    return makeFallbackResponse(outcome, quotaGate);
  } catch {
    return json({ error: 'The backup model did not answer.', code: 'BACKUP_MODEL_FAILED' }, 503);
  }
}

/** NVIDIA, then Workers AI. Null means both declined, so the caller sends its own error. */
async function tryChatFallbacks(
  env: Env,
  request: Request,
  providerId: string,
  subPath: string,
  userKey: string,
  body: unknown,
  context: WorkersAiFallbackContext,
  quotaGate: QuotaStatus | null,
  accountId: string,
  paid: boolean,
): Promise<Response | null> {
  if (userKey || request.method !== 'POST' || !isWorkersAiFallbackPath(providerId, subPath)) return null;
  const nvidia = await tryNvidiaChatFallback({
    env,
    body,
    reason: context.reason,
    accountId,
    paid,
    quotaGate,
  });
  if (nvidia) return nvidia;
  return tryWorkersAiFallback(env, request, providerId, subPath, userKey, body, context, quotaGate);
}

export async function proxyProvider(
  request: Request,
  env: Env,
  providerId: string,
  subPath: string
): Promise<Response> {
  const spec = PROVIDERS[providerId];
  const jevCall = providerId === 'typesafe';
  if (!spec) return json({ error: `Unknown provider "${providerId}"` }, 404);
  if (request.method !== 'GET' && request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if (!isPathAllowed(spec, subPath)) {
    return json({ error: `Path not allowed for ${providerId}: ${subPath}` }, 403);
  }
  if (providerId === 'gemini' && !isGeminiModelActionAllowed(subPath)) {
    return json({ error: `Path not allowed for gemini: ${subPath}` }, 403);
  }

  // Bring-your-own-key: the caller's credential is forwarded and the hosted key is never touched.
  // This is how browser-blocked vendors (NVIDIA NIM has no CORS headers) work for self-served users.
  // BYOK does not require sign-in: the caller pays the vendor, and Settings promises keys work without hosted auth.
  // Hosted keys (no x-provider-key) still require identify + quota / tier checks below.
  const userKey = request.headers.get('x-provider-key')?.trim() || '';
  if (userKey.length > MAX_PROVIDER_KEY_LEN || /[\r\n]/.test(userKey)) return json({ error: 'Invalid provider key' }, 400);

  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_BODY_BYTES) return json({ error: 'Request body too large' }, 413);

  let quotaGate: QuotaStatus | null = null;
  let scoutAccountId: string | null = null;
  let auditCoveredToken = '';
  let auditDomain = '';
  let paidSubscriber = false;
  let fallbackAccountId = 'anon';
  let activePlan = 'free';
  let apiKeyIdentity: ApiKeyIdentity | null = null;
  let apiKeyRateHeaders: Record<string, string> | undefined;

  const isProLuminaraBody = (payload: unknown): boolean => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
    const model = String((payload as { model?: unknown }).model || '').trim().toLowerCase();
    return model.startsWith('luminara-pro');
  };

  const scopeForRequest = (isProLuminara: boolean): ApiKeyScope | null => {
    if (providerId === 'dataforseo') return 'seo:audit';
    if (providerId === 'tavily' || providerId === 'firecrawl' || providerId === 'exa' || providerId === 'typesafe') {
      return 'tools:managed';
    }
    if (providerId === 'nim' || providerId === 'openrouter' || providerId === 'ollama' || isProLuminara) {
      return 'inference:invoke';
    }
    if (providerId === 'groq' || providerId === 'luminara' || providerId === 'gemini') return 'inference:free';
    return null;
  };

  const hasRequiredScope = (needed: ApiKeyScope | null): boolean => {
    if (!needed || !apiKeyIdentity) return true;
    if (needed === 'inference:free') {
      return apiKeyIdentity.scopes.includes('inference:free') || apiKeyIdentity.scopes.includes('inference:invoke');
    }
    return apiKeyIdentity.scopes.includes(needed);
  };

  if (!userKey) {
    const bearer = bearerFromAuthorization(request.headers.get('authorization'));
    let who: { user: import('./userTypes').HostedIdentity | null; error?: string };
    if (bearer && bearer.startsWith('lm_live_')) {
      apiKeyIdentity = await resolveRequestApiKey(request, env, bearer);
      if (!apiKeyIdentity) {
        return json({ ok: false, error: 'Invalid, expired, or revoked API key.', code: 'AUTH_REQUIRED' }, 401);
      }
      who = { user: apiKeyIdentity.user };
    } else {
      who = await identify(request, env);
    }

    if (who.error) {
      return json(
        {
          error: who.error,
          code: 'AUTH_REQUIRED',
        },
        401,
      );
    }
    // Production (REQUIRE_TG_AUTH): hosted keys need a signed-in identity.
    // Staging open-auth may meter anonymous hosted use by IP via checkHostedQuota.
    if (who.user) scoutAccountId = billingId(who.user);
    if (!who.user && env.REQUIRE_TG_AUTH === 'true') {
      return json(
        {
          error: 'Sign in to use hosted AI.',
          code: 'AUTH_REQUIRED',
        },
        401,
      );
    }

    const activeSub = await getActiveSubscription(env, who.user);
    activePlan = normalizePlanId(activeSub?.plan);
    const isPaidSubscriber = Boolean(activeSub && activePlan !== 'free');
    paidSubscriber = isPaidSubscriber;
    const planEnt = entitlementsFor(activePlan);
    fallbackAccountId = who.user ? (scoutAccountId || billingId(who.user)) : `anon:${(clientIp(request) || '').trim() || 'unknown'}`;

    if (apiKeyIdentity) {
      const neededScope = scopeForRequest(false);
      if (!hasRequiredScope(neededScope)) {
        return json(
          {
            ok: false,
            error: `API key lacks required scope "${neededScope}".`,
            code: 'SCOPE_REQUIRED',
            requiredScope: neededScope,
          },
          403,
        );
      }
      const rpmCap = apiKeyIdentity.rpmLimit ?? planEnt.apiKeyRpmLimit;
      if (rpmCap > 0) {
        const keyRate = await enforceDualKeySlidingLimit(env, {
          action: `apikey_relay_${apiKeyIdentity.keyId}`,
          uid: apiKeyIdentity.keyId,
          ip: (clientIp(request) || '').trim() || 'unknown',
          maxRequests: rpmCap,
          windowSeconds: 60,
        });
        if (!keyRate.ok) return keyRate.response;
        apiKeyRateHeaders = keyRate.headers;
      }
    }

    const PAID_TIER_PROVIDERS = new Set(['nim', 'ollama', 'openrouter', 'dataforseo']);
    if (!isPaidSubscriber && PAID_TIER_PROVIDERS.has(providerId)) {
      return json(
        {
          error: `The ${providerId.toUpperCase()} engine is on a paid plan. Free accounts use Suite hosted AI.`,
          code: 'TIER_UPGRADE_REQUIRED',
          requiredTier: 'paid',
          provider: providerId,
          upgrade: true,
        },
        402,
        {
          'X-Quota-Tier': 'paid_required',
        }
      );
    }
    // APS invariant 2: hosted paid research needs Agency apiAccess (BYOK skips this block entirely).
    if (providerId === 'dataforseo' && who.user) {
      const denied = await requireApiAccess(env, who.user);
      if (denied) return denied;
    }

    // Site-wide Firecrawl crawls are expensive; require an active plan on hosted keys.
    const firecrawlCrawl = providerId === 'firecrawl' && (subPath === '/crawl' || subPath.startsWith('/crawl/'));
    if (firecrawlCrawl && !isPaidSubscriber) {
      return json(
        {
          error: 'Hosted Firecrawl /crawl needs a paid plan. Use /scrape, or try again when the plan is active.',
          code: 'TIER_UPGRADE_REQUIRED',
          requiredTier: 'paid',
          provider: providerId,
          upgrade: true,
        },
        402,
        { 'X-Quota-Tier': 'paid_required' }
      );
    }

    if (who.user && (isPaidSubscriber || apiKeyIdentity?.monthlyBudgetCents)) {
      const capCheck = await checkPlanMonthlyCap(env, {
        accountId: billingId(who.user),
        plan: activePlan,
        apiKeyId: apiKeyIdentity?.keyId,
        apiKeyMonthlyBudgetCents: apiKeyIdentity?.monthlyBudgetCents,
        failClosedOnMissingDb: true,
      });
      if (!capCheck.ok) {
        return json(
          {
            ok: false,
            error:
              capCheck.code === 'API_KEY_BUDGET_CAP_REACHED'
                ? 'API key monthly spend limit reached.'
                : 'Monthly hosted AI runway reached for this billing cycle. Upgrade your plan or use BYOK.',
            code: capCheck.code,
            plan: capCheck.plan,
            capCents: capCheck.capCents,
            usedCents: capCheck.usedCents,
            remainingCents: 0,
            resetAt: capCheck.resetAt,
            upgrade: true,
          },
          402,
          { 'X-Quota-Tier': 'budget_cap_reached' },
        );
      }
    }

    if (who.user && !jevCall) {
      const claim = await takeAuditRunCall(env, who.user, request);
      if (claim.kind === 'reject' || claim.kind === 'wrong-site') {
        const status = claim.kind === 'wrong-site' ? 403 : 401;
        return json({ error: claim.error, code: 'AUDIT_RUN_REJECTED' }, status);
      }
      if (claim.kind === 'covered') {
        auditCoveredToken = claim.token;
        auditDomain = claim.domain;
      }
    }
    if (!auditCoveredToken && !jevCall) {
      // A run token that is over its call cap still belongs to the audit meter.
      // A chat with no run is an Ask. Hosted search for that question is too.
      const onAuditRun = Boolean(request.headers.get('x-audit-run')?.trim());
      const bucket = onAuditRun
        ? 'audit'
        : isChatCompletionsPath(providerId, subPath)
          ? 'ask'
          : providerId === 'tavily' && subPath === '/search'
            ? 'ask-search'
            : 'audit';
      quotaGate = await checkHostedQuota(env, who.user, { clientIp: clientIp(request), bucket });
    }
    if (quotaGate && !quotaGate.ok) {
      const capacity = quotaGate.error === QUOTA_CAPACITY_ERROR;
      const askCap = quotaGate.bucket === 'ask' || quotaGate.bucket === 'ask-search';
      return json(
        {
          error: quotaGate.error,
          code: capacity ? 'HOSTED_CAPACITY' : askCap ? 'ASK_DAILY_CAP' : 'PAYWALL_EXCEEDED',
          limit: quotaGate.limit,
          used: quotaGate.used,
          remaining: quotaGate.remaining,
          resetSec: quotaGate.resetSec,
          upgrade: !capacity,
        },
        capacity ? 503 : 402,
        {
          'X-Quota-Limit': String(quotaGate.limit),
          'X-Quota-Remaining': '0',
          'X-Quota-Reset': String(quotaGate.resetSec),
        }
      );
    }
  }

  const requestedModel = (): string | null => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    const rawModel = (body as { model?: unknown }).model;
    return typeof rawModel === 'string' && rawModel.trim() ? rawModel.trim() : null;
  };

  const nonChatUnitCents = (prov: string, sp: string): number => {
    if (prov === 'dataforseo') return 2;
    if (prov === 'firecrawl' && (sp === '/crawl' || sp.startsWith('/crawl/'))) return 5;
    if (prov === 'tavily' || prov === 'firecrawl' || prov === 'exa' || prov === 'gemini' || prov === 'typesafe') {
      return 1;
    }
    return 0;
  };

  const deliver = async (response: Response): Promise<Response> => {
    if (auditCoveredToken && response.ok) await noteAuditRunSuccess(env, auditCoveredToken);
    const ct = (response.headers.get('content-type') || '').toLowerCase();
    const luminaraBufferedSse =
      providerId === 'luminara' &&
      isChatCompletionsPath(providerId, subPath) &&
      Boolean(body && typeof body === 'object' && !Array.isArray(body) && (body as { stream?: unknown }).stream === true) &&
      response.ok &&
      ct.includes('application/json');

    if (response.ok && isChatCompletionsPath(providerId, subPath) && ct.includes('application/json') && (luminaraBufferedSse || (!userKey && scoutAccountId))) {
      try {
        const parsed = (await response.clone().json()) as Record<string, unknown> & {
          model?: unknown;
          x_fallback?: unknown;
          choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown } }>;
          usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
        };
        if (!userKey && scoutAccountId) {
          const responseModel = typeof parsed?.model === 'string' && parsed.model.trim() ? parsed.model.trim() : null;
          const isFallbackResponse = response.headers.has('x-provider-fallback') || Boolean(parsed?.x_fallback);
          const resolvedModel = responseModel ?? requestedModel();
          const pTok = Number(parsed?.usage?.prompt_tokens ?? 0);
          const cTok = Number(parsed?.usage?.completion_tokens ?? 0);
          if ((Number.isFinite(pTok) && pTok > 0) || (Number.isFinite(cTok) && cTok > 0)) {
            await recordTokenUsageCost(env, {
              accountId: scoutAccountId,
              provider: providerId,
              modelId: resolvedModel,
              promptTokens: pTok,
              completionTokens: cTok,
              apiKeyId: apiKeyIdentity?.keyId,
            });
          }
          if (
            !isFallbackResponse &&
            responseModel &&
            isCleanRoomTrainingEligible(providerId, responseModel) &&
            body &&
            typeof body === 'object' &&
            !Array.isArray(body) &&
            Array.isArray((body as { messages?: unknown }).messages) &&
            parsed?.choices?.[0]?.message
          ) {
            await captureOptInTrajectory(env, {
              accountId: scoutAccountId,
              provider: providerId,
              modelId: responseModel,
              requestMessages: (body as { messages: unknown[] }).messages,
              requestTools: (body as { tools?: unknown }).tools,
              assistantContent: parsed.choices[0].message.content ?? '',
              assistantToolCalls: parsed.choices[0].message.tool_calls,
              byok: false,
            }).catch(() => undefined);
          }
        }
        if (luminaraBufferedSse) {
          await response.body?.cancel?.().catch(() => undefined);
          const sseHeaders = new Headers(response.headers);
          sseHeaders.set('content-type', 'text/event-stream; charset=utf-8');
          sseHeaders.set('cache-control', 'no-cache');
          sseHeaders.delete('content-length');
          const sseRes = new Response(jsonCompletionToOpenAiSse(parsed), {
            status: 200,
            headers: sseHeaders,
          });
          return apiKeyRateHeaders ? withRateLimitHeaders(sseRes, apiKeyRateHeaders) : sseRes;
        }
      } catch {
        /* usage metering must never break a completed response */
      }
      if (!userKey && scoutAccountId) {
        return apiKeyRateHeaders ? withRateLimitHeaders(response, apiKeyRateHeaders) : response;
      }
    } else if (!userKey && response.ok && scoutAccountId) {
      if (isChatCompletionsPath(providerId, subPath) && ct.includes('text/event-stream') && response.body) {
        const accountForStream = scoutAccountId;
        const keyForStream = apiKeyIdentity?.keyId;
        const fallbackModel = requestedModel();
        const requestBodyObj =
          body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
        const decoder = new TextDecoder();
        let lineBuf = '';
        let charsSeen = 0;
        let streamModel: string | null = fallbackModel;
        let usagePrompt = 0;
        let usageCompletion = 0;
        let streamText = '';
        let sawDone = false;
        let invalidStream = false;
        let isFallbackStream = response.headers.has('x-provider-fallback');
        const toolCallAcc = new Map<
          number,
          { id: string; type: string; function: { name: string; arguments: string } }
        >();
        const MAX_STREAM_CAPTURE_CHARS = 32_768;
        const inspectSseLine = (line: string) => {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) return;
          const rawJson = trimmed.slice(5).trim();
          if (rawJson === '[DONE]') {
            sawDone = true;
            return;
          }
          if (!rawJson) return;
          if (sawDone) invalidStream = true;
          charsSeen += rawJson.length;
          try {
            const ev = JSON.parse(rawJson) as {
              error?: unknown;
              model?: unknown;
              x_fallback?: unknown;
              usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
              choices?: Array<{
                finish_reason?: unknown;
                delta?: {
                  content?: unknown;
                  tool_calls?: Array<{
                    index?: unknown;
                    id?: unknown;
                    type?: unknown;
                    function?: { name?: unknown; arguments?: unknown };
                  }>;
                };
              }>;
            };
            const finish = ev.choices?.[0]?.finish_reason;
            if (ev.error || (finish != null && finish !== 'stop' && finish !== 'tool_calls')) invalidStream = true;
            if (typeof ev.model === 'string' && ev.model) streamModel = ev.model;
            if (ev.x_fallback) isFallbackStream = true;
            const pt = Number(ev.usage?.prompt_tokens ?? 0);
            const ctTok = Number(ev.usage?.completion_tokens ?? 0);
            if (Number.isFinite(pt) && pt > 0) usagePrompt = pt;
            if (Number.isFinite(ctTok) && ctTok > 0) usageCompletion = ctTok;
            const delta = ev.choices?.[0]?.delta;
            if (typeof delta?.content === 'string' && streamText.length < MAX_STREAM_CAPTURE_CHARS) {
              streamText += delta.content.slice(0, MAX_STREAM_CAPTURE_CHARS - streamText.length);
            }
            if (Array.isArray(delta?.tool_calls)) {
              for (const tc of delta.tool_calls) {
                const idx = typeof tc.index === 'number' && tc.index >= 0 ? tc.index : 0;
                if (toolCallAcc.size >= 16 && !toolCallAcc.has(idx)) continue;
                const existing = toolCallAcc.get(idx) ?? {
                  id: '',
                  type: 'function',
                  function: { name: '', arguments: '' },
                };
                if (typeof tc.id === 'string' && tc.id) existing.id = tc.id;
                if (typeof tc.type === 'string' && tc.type) existing.type = tc.type;
                if (typeof tc.function?.name === 'string' && tc.function.name) {
                  existing.function.name += tc.function.name;
                }
                if (typeof tc.function?.arguments === 'string' && existing.function.arguments.length < 8_192) {
                  existing.function.arguments += tc.function.arguments;
                }
                toolCallAcc.set(idx, existing);
              }
            }
          } catch {
            invalidStream = true;
          }
        };
        let streamFinalized = false;
        const finalizeStream = async (completedNormally: boolean) => {
          if (streamFinalized) return;
          streamFinalized = true;
          lineBuf += decoder.decode();
          if (lineBuf.trim()) inspectSseLine(lineBuf);
          if (usagePrompt > 0 || usageCompletion > 0 || charsSeen > 0) {
            const finalCompletion = usageCompletion > 0 ? usageCompletion : Math.max(1, Math.ceil(charsSeen / 4));
            const finalPrompt = usagePrompt > 0 ? usagePrompt : 100;
            try {
              await recordTokenUsageCost(env, {
                accountId: accountForStream,
                provider: providerId,
                modelId: streamModel,
                promptTokens: finalPrompt,
                completionTokens: finalCompletion,
                apiKeyId: keyForStream,
              });
            } catch {
              /* stream meter failures must not fail a delivered stream */
            }
          }
          const assistantToolCalls = Array.from(toolCallAcc.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([, v]) => v);
          if (
            completedNormally &&
            sawDone &&
            !invalidStream &&
            !isFallbackStream &&
            (streamText.trim().length > 0 || assistantToolCalls.length > 0) &&
            streamModel &&
            isCleanRoomTrainingEligible(providerId, streamModel) &&
            requestBodyObj &&
            Array.isArray(requestBodyObj.messages)
          ) {
            await captureOptInTrajectory(env, {
              accountId: accountForStream,
              provider: providerId,
              modelId: streamModel,
              requestMessages: requestBodyObj.messages,
              requestTools: requestBodyObj.tools,
              assistantContent: streamText,
              ...(assistantToolCalls.length > 0 ? { assistantToolCalls } : {}),
              byok: false,
            }).catch(() => undefined);
          }
        };
        const meterStream = new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            controller.enqueue(chunk);
            lineBuf += decoder.decode(chunk, { stream: true });
            let nl = lineBuf.indexOf('\n');
            while (nl !== -1) {
              inspectSseLine(lineBuf.slice(0, nl));
              lineBuf = lineBuf.slice(nl + 1);
              nl = lineBuf.indexOf('\n');
            }
          },
          async flush() {
            await finalizeStream(true);
          },
        });
        const reader = response.body.pipeThrough(meterStream).getReader();
        const readableWithCancel = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) {
                controller.close();
                return;
              }
              controller.enqueue(value);
            } catch (err) {
              await finalizeStream(false);
              controller.error(err);
            }
          },
          async cancel(reason) {
            await reader.cancel(reason).catch(() => undefined);
            await finalizeStream(false);
          },
        });
        const wrapped = new Response(readableWithCancel, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
        return apiKeyRateHeaders ? withRateLimitHeaders(wrapped, apiKeyRateHeaders) : wrapped;
      } else {
        const unitCents = nonChatUnitCents(providerId, subPath);
        if (unitCents > 0) {
          try {
            await recordCostEvent(env, {
              accountId: scoutAccountId,
              toolName: `${providerId}:${subPath}`,
              provider: providerId,
              billedCents: unitCents,
              creditClass: providerId === 'gemini' ? 'free' : 'paid',
              source: 'relay_rate_card',
              credentialKind: apiKeyIdentity ? 'api_key' : 'session',
              credentialId: apiKeyIdentity?.keyId ?? null,
            });
          } catch {
            /* metering failures must not fail a delivered response */
          }
        }
      }
    }
    return apiKeyRateHeaders ? withRateLimitHeaders(response, apiKeyRateHeaders) : response;
  };

  const releaseUnmeasured = async (response: Response): Promise<Response> => {
    if (quotaGate?.meterKey) {
      const released = await refundMeteredQuota(env, quotaGate);
      quotaGate = { ...quotaGate, meterKey: undefined };
      if (released.refunded) response.headers.set('X-Quota-Refunded', '1');
    }
    return response;
  };

  const url = new URL(request.url);
  const baseUrl = typeof spec.base === 'function' ? spec.base(env) : spec.base;
  if (!baseUrl) {
    return releaseUnmeasured(json({ error: `${providerId} is not configured on the server. Try again in a minute.` }, 503));
  }
  const upstream = new URL(baseUrl + subPath + url.search);
  const headers = new Headers();
  headers.set('content-type', request.headers.get('content-type') || 'application/json');
  const accept = request.headers.get('accept');
  if (accept) headers.set('accept', accept);
  if (providerId === 'luminara') {
    for (const hdr of ['x-luminara-confirm-token', 'x-luminara-model', 'x-request-id']) {
      const val = request.headers.get(hdr)?.trim();
      if (val) headers.set(hdr, val);
    }
  }

  let body: unknown = undefined;
  if (request.method !== 'GET') {
    const read = await readBody(request, MAX_BODY_BYTES, true);
    if (!read.ok) return releaseUnmeasured(json({ error: read.error }, read.status));
    body = read.value;
    if (providerId === 'firecrawl' && (typeof body !== 'object' || body === null || Array.isArray(body))) {
      return releaseUnmeasured(json({ error: 'Request body must be a JSON object' }, 400));
    }
    const targetHost = requestTargetHost(body);
    if (auditCoveredToken && targetHost && !sameSiteHost(targetHost, auditDomain)) {
      return json({ error: 'This audit run is for a different site.', code: 'AUDIT_RUN_REJECTED' }, 403);
    }
    if (!userKey && providerId === 'luminara' && isProLuminaraBody(body)) {
      if (!hasRequiredScope('inference:invoke')) {
        return releaseUnmeasured(json({
          ok: false,
          error: 'API key lacks required scope "inference:invoke" for flagship models.',
          code: 'SCOPE_REQUIRED',
          requiredScope: 'inference:invoke',
        }, 403));
      }
      if (!paidSubscriber) {
        return releaseUnmeasured(json({
          error: 'Flagship luminara-pro requires a paid plan. Free accounts use luminara-code.',
          code: 'TIER_UPGRADE_REQUIRED',
          requiredTier: 'paid',
          provider: providerId,
          upgrade: true,
        }, 402, { 'X-Quota-Tier': 'paid_required' }));
      }
    }
  }
  if (userKey) {
    const r = spec.byok(userKey, headers, body);
    if (r.body !== undefined) body = r.body;
    const preview = scoutEvidenceDomain({ providerId, subPath, body, hostname: safePublicHostname });
    if (preview) {
      try {
        const who = await identify(request, env);
        if (who.user) scoutAccountId = billingId(who.user);
      } catch {
        scoutAccountId = null;
      }
    }
  } else {
    const auth = spec.auth(env, headers, body);
    if (!auth.ok) {
      // No hosted Groq key. Chat completions try NVIDIA, then Workers AI. Other providers keep their own error.
      if (isWorkersAiFallbackPath(providerId, subPath) && request.method === 'POST') {
        const clamped = clampHostedChatCompletionsBody(body);
        if (!clamped.ok) return releaseUnmeasured(json({ error: clamped.error }, 400));
        body = clamped.body;
        const fallback = await tryChatFallbacks(
          env, request, providerId, subPath, userKey, body,
          { reason: 'provider_not_configured' }, quotaGate, fallbackAccountId, paidSubscriber,
        );
        if (fallback) return fallback.ok ? deliver(fallback) : releaseUnmeasured(fallback);
      }
      return releaseUnmeasured(json({ error: `${providerId} is not configured on the server. Try again in a minute.` }, 503));
    }
    if (auth.body !== undefined) body = auth.body;

    // Cost caps apply only to hosted keys (BYOK keeps caller-chosen limits).
    if (request.method !== 'GET') {
      if (isChatCompletionsPath(providerId, subPath)) {
        const clamped = clampHostedChatCompletionsBody(body);
        if (!clamped.ok) return releaseUnmeasured(json({ error: clamped.error }, 400));
        body = clamped.body;
      } else if (providerId === 'gemini') {
        const clamped = clampHostedGeminiBody(body);
        if (!clamped.ok) return releaseUnmeasured(json({ error: clamped.error }, 400));
        body = clamped.body;
      } else if (providerId === 'firecrawl' && (subPath === '/crawl' || subPath.startsWith('/crawl/'))) {
        const clamped = clampHostedFirecrawlCrawlBody(body);
        if (!clamped.ok) return releaseUnmeasured(json({ error: clamped.error }, 400));
        body = clamped.body;
      }
    }
  }

  // Server-side SSRF validation for crawling/scraping targets
  if (providerId === 'firecrawl' && body && typeof body === 'object') {
    const fcBody = body as { url?: unknown; urls?: unknown };
    const targets: string[] = [];
    if (typeof fcBody.url === 'string' && fcBody.url.trim()) targets.push(fcBody.url.trim());
    if (Array.isArray(fcBody.urls)) {
      for (const u of fcBody.urls) {
        if (typeof u === 'string' && u.trim()) targets.push(u.trim());
      }
    }
    for (const target of targets) {
      const parsed = safePublicUrl(target);
      if (!parsed) {
        return releaseUnmeasured(json(
          { error: 'Target URL is invalid or targets a private/local host (SSRF blocked)', code: 'SSRF_BLOCKED' },
          400,
        ));
      }
      const isPublic = await resolvesToPublicAddress(parsed.hostname);
      if (!isPublic) {
        return releaseUnmeasured(json(
          { error: 'Target hostname does not resolve to a public address (SSRF blocked)', code: 'SSRF_BLOCKED' },
          400,
        ));
      }
    }
  }

  if (!userKey && !paidSubscriber && (providerId === 'exa' || providerId === 'typesafe')) {
    const limit = providerId === 'exa'
      ? readDailyCap(env.EXA_FREE_DAILY_CAP, EXA_FREE_DAILY_CAP)
      : readDailyCap(env.TYPESAFE_FREE_DAILY_CAP, JEV_FREE_DAILY_CAP);
    if (!allowDailyCap(providerId === 'exa' ? 'exa' : 'jev', fallbackAccountId, limit)) {
      const exa = providerId === 'exa';
      return releaseUnmeasured(json({
        ok: false,
        error: exa ? 'Free Exa searches for today are used up.' : 'The evidence check is unavailable right now.',
        code: exa ? 'EXA_DAILY_CAP' : 'JEV_DAILY_CAP',
      }, 429));
    }
  }

  const luminaraBufferedRequest =
    providerId === 'luminara' &&
    isChatCompletionsPath(providerId, subPath) &&
    Boolean(body && typeof body === 'object' && !Array.isArray(body) && (body as { stream?: unknown }).stream === true);
  let upstreamPayload: unknown = body;
  if (luminaraBufferedRequest && body && typeof body === 'object' && !Array.isArray(body)) {
    const cloned: Record<string, unknown> = { ...(body as Record<string, unknown>), stream: false };
    delete cloned.stream_options;
    upstreamPayload = cloned;
  } else if (
    !userKey &&
    isChatCompletionsPath(providerId, subPath) &&
    body &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    (body as { stream?: unknown }).stream === true
  ) {
    upstreamPayload = {
      ...(body as Record<string, unknown>),
      stream_options: {
        include_usage: true,
        ...(typeof (body as { stream_options?: unknown }).stream_options === 'object' &&
        (body as { stream_options?: unknown }).stream_options !== null
          ? ((body as { stream_options: Record<string, unknown> }).stream_options)
          : {}),
      },
    };
  }
  const upstreamBody =
    request.method === 'GET' ? undefined : typeof upstreamPayload === 'string' ? upstreamPayload : JSON.stringify(upstreamPayload);
  const callUpstream = (hdrs: Headers) => {
    const init: RequestInit = { method: request.method, headers: hdrs, body: upstreamBody };
    if (!jevCall) return fetch(upstream.toString(), init);
    return fetchWithTimeout(upstream.toString(), init, 3_000);
  };

  const networkFailure = async (err: unknown): Promise<Response> => {
    const fallback = await tryChatFallbacks(
      env, request, providerId, subPath, userKey, body,
      { reason: 'network_error' }, quotaGate, fallbackAccountId, paidSubscriber,
    );
    if (fallback) return fallback.ok ? deliver(fallback) : releaseUnmeasured(fallback);
    const message = err instanceof Error ? err.message : String(err);
    return releaseUnmeasured(json({ error: `Upstream connection failed: ${message}` }, 502));
  };

  let res: Response;
  let triedFallbackKey = false;
  try {
    res = await callUpstream(headers);
  } catch (networkErr) {
    // Timeout and other connection failures try the other Groq key before Workers AI.
    const altKey = !userKey && providerId === 'groq' ? groqFallbackKey(env, headers) : null;
    if (!altKey) return networkFailure(networkErr);
    triedFallbackKey = true;
    try {
      res = await callUpstream(headersWithBearer(headers, altKey));
    } catch (err) {
      console.warn('[Groq failover error]', err);
      return networkFailure(networkErr);
    }
  }

  // Primary key failed. One try with GROQ_API_KEY_FALLBACK when it is a different key.
  if (
    !triedFallbackKey &&
    !userKey &&
    providerId === 'groq' &&
    (res.status === 401 || res.status === 402 || await chatShouldFallBack(res))
  ) {
    const altKey = groqFallbackKey(env, headers);
    if (altKey) {
      triedFallbackKey = true;
      try {
        const retryRes = await callUpstream(headersWithBearer(headers, altKey));
        if (retryRes.ok || retryRes.status < 400 || chatFallbackStatus(retryRes.status)) res = retryRes;
      } catch (err) {
        console.warn('[Groq failover error]', err);
      }
    }
  }

  // After the second key: 400, 404, 408, 429, 5xx, and a token-cap 413 try NVIDIA, then Workers AI.
  if (await chatShouldFallBack(res)) {
    const fallback = await tryChatFallbacks(
      env, request, providerId, subPath, userKey, body,
      { reason: workersAiReason(res.status), upstreamStatus: res.status },
      quotaGate, fallbackAccountId, paidSubscriber,
    );
    if (fallback) return fallback.ok ? deliver(fallback) : releaseUnmeasured(fallback);
  }

  // Stream the upstream body straight through (SSE for chat completions works unchanged).
  // Vendor CORS headers and cookies are dropped: our own CORS policy is applied by handleApi.
  const out = new Headers(res.headers);
  stripUpstreamHeaders(out);
  if (quotaGate) {
    if (quotaGate.isUnlimited) {
      out.set('X-Quota-Limit', 'unlimited');
      out.set('X-Quota-Remaining', 'unlimited');
    } else if (quotaGate.limit > 0) {
      out.set('X-Quota-Limit', String(quotaGate.limit));
      out.set('X-Quota-Remaining', String(quotaGate.remaining));
      out.set('X-Quota-Reset', String(quotaGate.resetSec));
      if (typeof quotaGate.bonusRemaining === 'number') {
        out.set('X-Quota-Bonus', String(quotaGate.bonusRemaining));
      }
    }
    if (quotaGate.bucket) out.set('X-Quota-Bucket', quotaGate.bucket);
  }
  if (res.ok && scoutAccountId && !jevCall) {
    try {
      const domain = scoutEvidenceDomain({ providerId, subPath, body, hostname: safePublicHostname });
      if (domain) {
        const token = await mintScoutReceipt(env, scoutAccountId, domain);
        if (token) out.set('X-Scout-Receipt', token);
      }
    } catch {
      /* a missed receipt must not fail the provider call */
    }
  }

  // If the upstream provider returned 402 Payment Required (e.g. out of credits on Groq/Firecrawl/Tavily),
  // distinguish server hosted key depletion (503) from caller BYOK key depletion (402) so the user's paywall isn't triggered.
  if (!userKey && res.status === 402) {
    return releaseUnmeasured(json({
      ok: false,
      error: `The hosted ${providerId} service is temporarily unavailable. This is not a problem with your sign-in. Try again in a minute.`,
      code: 'HOSTED_PROVIDER_DEPLETED',
      provider: providerId,
    }, 503, Object.fromEntries(out.entries())));
  }

  if (userKey && res.status === 402) {
    return json({
      ok: false,
      error: `Your custom ${providerId} API key returned 402 Payment Required. Please check your account credits or billing on ${providerId}.`,
      code: 'BYOK_PAYMENT_REQUIRED',
      provider: providerId,
    }, 402, Object.fromEntries(out.entries()));
  }

  // An upstream 401 or 403 on a hosted key says nothing about the caller's own sign-in, but the
  // client reads a 401 or 403 from this route as exactly that (it stops calling every hosted
  // provider for a while). So neither is passed through. Each becomes a 503 that says only what
  // is known: a 401 means the provider refused the server's key; a 403 means it refused this
  // request, which can be the key's permissions or the request itself (a moderation flag, a site
  // it will not fetch). The relay's own 401s above are the caller's session and are unchanged,
  // and a BYOK 401 or 403 is the caller's key and passes through.
  if (!userKey && (res.status === 401 || res.status === 403)) {
    // The upstream's body is replaced, so say what it was in the log: its status and its own
    // error code or type. Never its message, which can quote the request or part of a key.
    let excerpt = upstreamErrorExcerpt('');
    try {
      excerpt = upstreamErrorExcerpt((await res.text()).slice(0, 8_192));
    } catch {
      /* an unreadable body leaves the excerpt empty */
    }
    console.warn(JSON.stringify({
      event: 'hosted_provider_refused',
      provider: providerId,
      upstream_status: res.status,
      upstream_error_code: excerpt.code,
      upstream_error_type: excerpt.type,
      upstream_error_status: excerpt.status,
    }));

    // The body below is ours, so the upstream's content type (it may have sent HTML) is not kept.
    const passed = Object.fromEntries(out.entries());
    delete passed['content-type'];

    const keyRefused = res.status === 401;
    return releaseUnmeasured(json({
      ok: false,
      error: keyRefused
        ? `The hosted ${providerId} service is temporarily unavailable: the provider refused the hosted key. This is not a problem with your sign-in. Try again in a minute.`
        : `The hosted ${providerId} service refused this request. This is not a problem with your sign-in. Try again in a minute.`,
      code: keyRefused ? 'HOSTED_PROVIDER_KEY_REFUSED' : 'HOSTED_PROVIDER_REQUEST_REFUSED',
      provider: providerId,
      upstreamStatus: res.status,
    }, 503, passed));
  }

  if (!res.ok) {
    // Groq 429/5xx that Workers AI also could not answer is one failed call: 503, quota refunded.
    const status =
      !userKey && request.method === 'POST' && isWorkersAiFallbackPath(providerId, subPath) && workersAiStatus(res.status)
        ? 503
        : res.status;
    return releaseUnmeasured(new Response(res.body, { status, headers: out }));
  }
  return deliver(new Response(res.body, { status: res.status, headers: out }));
}
