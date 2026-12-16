/**
 * Security helpers for the Worker: response headers, request body limits, a best-effort
 * per-IP rate limiter, and SSRF guards for URLs the Worker fetches on a caller's behalf.
 * Everything here is pure (or takes injectable clocks/fetchers) so it can be unit-tested.
 */
import { parseIpv4, safePublicHostname } from '../services/security/publicHostname';

export { safePublicHostname };

// ---- Response headers ------------------------------------------------------------------------

/**
 * CSP for the SPA shell. The app loads the Telegram Web App bridge from telegram.org and fonts
 * from Google Fonts; index.html carries an inline <style>, and React components set inline styles.
 * 'wasm-unsafe-eval' is required for Forme PDF (WebAssembly) without opening full 'unsafe-eval'.
 * Script execution is locked to 'self', trusted Telegram, the optional Apps Center analytics host, and Google/Firebase CDN endpoints (no unsafe-inline).
 * reCAPTCHA Enterprise loads https://www.google.com/recaptcha/enterprise.js and scripts from www.gstatic.com.
 * Frames may come from www.google.com, recaptcha.google.com, or www.recaptcha.net.
 * connect-src is constrained to 'self', HTTPS, secure WebSockets, local dev/Ollama ports, and data/blob.
 */
export const HTML_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' https://telegram.org https://tganalytics.xyz https://www.gstatic.com https://www.google.com https://www.recaptcha.net https://recaptcha.google.com https://apis.google.com https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https: wss: http://localhost:* http://127.0.0.1:* data: blob:",
  "worker-src 'self' blob:",
  "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://www.google.com https://www.gstatic.com https://www.recaptcha.net https://recaptcha.google.com https://checkout.stripe.com https://js.stripe.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://*.t.me",
].join('; ');

/**
 * Candidate replacement for HTML_CSP, sent as Content-Security-Policy-Report-Only so nothing breaks while
 * real traffic shows what it would block. Differences from HTML_CSP: connect-src and frame-src name hosts
 * instead of allowing any https: / wss: origin, and localhost / 127.0.0.1 are dropped (a local Ollama on the
 * visitor's machine will show up in the reports; decide from them before enforcing). Reports go to
 * /api/csp-report, which logs only the directive and the blocked origin.
 */
export const CSP_REPORT_URI = '/api/csp-report';
export const HTML_CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' https://telegram.org https://tganalytics.xyz https://www.gstatic.com https://www.google.com https://www.recaptcha.net https://recaptcha.google.com https://apis.google.com https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  [
    "connect-src 'self' data: blob:",
    // Firebase Auth, App Check, reCAPTCHA and Google APIs
    'https://*.googleapis.com https://www.google.com https://www.recaptcha.net https://recaptcha.google.com https://*.firebaseapp.com',
    // Error reporting
    'https://*.ingest.us.sentry.io https://*.ingest.sentry.io',
    // Bring-your-own-key AI and research providers called from the browser
    'https://api.groq.com https://integrate.api.nvidia.com https://openrouter.ai https://api.tavily.com https://api.firecrawl.dev https://api.exa.ai https://api.dataforseo.com https://api.typesafe.ai',
    // Public data lookups
    'https://r.jina.ai https://api.microlink.io https://lite.duckduckgo.com https://api.github.com https://raw.githubusercontent.com',
    // CMS connectors and the CRM bridge
    'https://public-api.wordpress.com https://api.webflow.com https://mcp.wix.com https://crm.luminara.digital',
    // Telegram, the TON Connect wallet list, and chain RPCs named in client code. Each wallet's own
    // TON Connect bridge host is not listed; those will show in the reports.
    'https://telegram.org https://tganalytics.xyz https://config.ton.org',
    'https://rpc.xdcrpc.com https://rpc.apothem.network https://polygon-rpc.com https://rpc-amoy.polygon.technology',
    'https://cloudflareinsights.com',
  ].join(' '),
  "worker-src 'self' blob:",
  "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://www.google.com https://www.gstatic.com https://www.recaptcha.net https://recaptcha.google.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://*.t.me",
  `report-uri ${CSP_REPORT_URI}`,
].join('; ');

/** HSTS for every host. preload is the opt-in token for the browser preload list; submitting is a separate owner step. */
export const HSTS_VALUE = 'max-age=31536000; includeSubDomains; preload';

const COMMON_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(self), geolocation=(), payment=(), usb=()',
  'Strict-Transport-Security': HSTS_VALUE,
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
};

/** Vite files under /assets/ carry a content hash, so the URL never serves a new body. */
export function immutableAssetCache(pathname: string): string | null {
  if (/^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i.test(pathname)) {
    return 'public, max-age=31536000, immutable';
  }
  // Content-hashed white paper images. The hash is in the filename, so the URL never serves a new body.
  if (/^\/marketing\/white-paper\/[a-z0-9-]+\.[a-f0-9]{10}\.(?:webp|png)$/i.test(pathname)) {
    return 'public, max-age=31536000, immutable';
  }
  return null;
}

/**
 * ASSETS responses have immutable headers. Copy them before setting Cache-Control.
 */
export function withAssetCache(res: Response, pathname: string): Response {
  const cache = immutableAssetCache(pathname);
  const contentType = res.headers.get('content-type') || '';
  if (!cache || !res.ok || /text\/html/i.test(contentType)) return res;
  const headers = new Headers(res.headers);
  headers.set('Cache-Control', cache);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/**
 * Adds security headers to a response. HTML documents additionally get the app CSP, unless the
 * route already set a stricter one (agent report HTML is served sandboxed and must stay that way).
 * When `extraFormOrigin` is provided (e.g. dark-launched CRM bridge enabled), it is appended to `form-action`.
 */
export function withSecurityHeaders(res: Response, extraFormOrigin?: string | null): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(COMMON_HEADERS)) out.headers.set(k, v);
  const ct = out.headers.get('content-type') || '';
  if (/text\/html/i.test(ct) && !out.headers.has('Content-Security-Policy')) {
    const csp =
      extraFormOrigin && /^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(extraFormOrigin)
        ? HTML_CSP.replace("form-action 'self'", `form-action 'self' ${extraFormOrigin}`)
        : HTML_CSP;
    out.headers.set('Content-Security-Policy', csp);
    // Report-only candidate rides with the enforced policy and never replaces it.
    const reportOnly =
      extraFormOrigin && /^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(extraFormOrigin)
        ? HTML_CSP_REPORT_ONLY.replace("form-action 'self'", `form-action 'self' ${extraFormOrigin}`)
        : HTML_CSP_REPORT_ONLY;
    out.headers.set('Content-Security-Policy-Report-Only', reportOnly);
  }
  return out;
}

/** Headers copied from an upstream vendor response must never carry the vendor's CORS or cookies. */
export function stripUpstreamHeaders(headers: Headers): void {
  for (const h of [
    'content-encoding',
    'content-length',
    'set-cookie',
    'access-control-allow-origin',
    'access-control-allow-credentials',
    'access-control-allow-headers',
    'access-control-allow-methods',
    'access-control-expose-headers',
    'transfer-encoding',
    // withSecurityHeaders keeps a CSP already on a response, so a vendor's must not ride through.
    'content-security-policy',
  ]) headers.delete(h);
}

// ---- Request bodies --------------------------------------------------------------------------

export const MAX_BODY_BYTES = 1_000_000; // provider proxies (chat completions with long context)
export const MAX_SMALL_BODY_BYTES = 64_000; // auth / invoice / webhook / sentinel

/** Caps for hosted-key LLM calls (cost abuse control). BYOK is not clamped. */
export const HOSTED_MAX_TOKENS = 8192;
export const HOSTED_MAX_COMPLETION_CHOICES = 1;
export const HOSTED_MAX_MESSAGES = 64;

export type BodyResult<T> = { ok: true; value: T; text: string } | { ok: false; status: number; error: string };

/**
 * Clamps OpenAI-compatible chat completion bodies on hosted keys so a single request cannot
 * burn unbounded tokens (n, max_tokens / max_completion_tokens).
 */
export function clampHostedChatCompletionsBody(body: unknown): { ok: true; body: unknown } | { ok: false; error: string } {
  if (body === undefined || body === null) return { ok: true, body: { max_tokens: HOSTED_MAX_TOKENS } };
  if (typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Request body must be a JSON object' };
  const b = { ...(body as Record<string, unknown>) };
  if (Array.isArray(b.messages) && b.messages.length > HOSTED_MAX_MESSAGES) {
    return { ok: false, error: `Too many messages (max ${HOSTED_MAX_MESSAGES} on hosted keys)` };
  }
  const clampToken = (key: 'max_tokens' | 'max_completion_tokens') => {
    const v = b[key];
    if (v === undefined || v === null) return;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 1) {
      b[key] = HOSTED_MAX_TOKENS;
      return;
    }
    b[key] = Math.min(Math.floor(n), HOSTED_MAX_TOKENS);
  };
  clampToken('max_tokens');
  clampToken('max_completion_tokens');
  if (b.max_tokens === undefined && b.max_completion_tokens === undefined) {
    b.max_tokens = HOSTED_MAX_TOKENS;
  }
  if (b.n !== undefined) {
    const n = Number(b.n);
    b.n = Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), HOSTED_MAX_COMPLETION_CHOICES) : HOSTED_MAX_COMPLETION_CHOICES;
  }
  return { ok: true, body: b };
}

/** Hosted Firecrawl /crawl cost guard: cap pages and depth on shared keys. */
export const HOSTED_FIRECRAWL_MAX_LIMIT = 12;
export const HOSTED_FIRECRAWL_MAX_DEPTH = 2;

export function clampHostedFirecrawlCrawlBody(body: unknown): { ok: true; body: unknown } | { ok: false; error: string } {
  if (body === undefined || body === null) {
    return { ok: true, body: { limit: 6, maxDiscoveryDepth: HOSTED_FIRECRAWL_MAX_DEPTH } };
  }
  if (typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }
  const b = { ...(body as Record<string, unknown>) };
  const limitRaw = Number(b.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0
    ? Math.min(Math.floor(limitRaw), HOSTED_FIRECRAWL_MAX_LIMIT)
    : 6;
  b.limit = limit;

  // The v2 API rejects the old maxDepth key; link depth is maxDiscoveryDepth.
  const depthRaw = Number(b.maxDiscoveryDepth ?? b.maxDepth);
  const depth = Number.isFinite(depthRaw) && depthRaw > 0
    ? Math.min(Math.floor(depthRaw), HOSTED_FIRECRAWL_MAX_DEPTH)
    : HOSTED_FIRECRAWL_MAX_DEPTH;
  delete b.maxDepth;
  b.maxDiscoveryDepth = depth;

  // Never follow external sites on hosted crawls.
  b.allowExternalLinks = false;

  // Hosted crawls forward only the crawl options the app uses.
  for (const key of ['webhook', 'allowSubdomains', 'crawlEntireDomain', 'maxConcurrency']) delete b[key];
  const scrape = b.scrapeOptions && typeof b.scrapeOptions === 'object' && !Array.isArray(b.scrapeOptions)
    ? (b.scrapeOptions as Record<string, unknown>)
    : {};
  const kept: Record<string, unknown> = {};
  for (const key of ['formats', 'onlyMainContent', 'maxAge']) {
    if (key in scrape) kept[key] = scrape[key];
  }
  b.scrapeOptions = kept;
  return { ok: true, body: b };
}

/**
 * Clamps Gemini generateContent bodies on hosted keys (camelCase and snake_case token and candidate caps).
 * Fails closed on non-object bodies so malformed payloads cannot bypass clamps.
 */
export function clampHostedGeminiBody(body: unknown): { ok: true; body: unknown } | { ok: false; error: string } {
  if (body === undefined || body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }
  const b = { ...(body as Record<string, unknown>) };
  const clampTokens = (raw: unknown): number => {
    if (raw === undefined || raw === null) return HOSTED_MAX_TOKENS;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), HOSTED_MAX_TOKENS) : HOSTED_MAX_TOKENS;
  };
  const clampCandidates = (raw: unknown): number => {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0
      ? Math.min(Math.floor(n), HOSTED_MAX_COMPLETION_CHOICES)
      : HOSTED_MAX_COMPLETION_CHOICES;
  };
  const clampConfig = (
    rawCfg: unknown,
    tokenKey: 'maxOutputTokens' | 'max_output_tokens',
    candKey: 'candidateCount' | 'candidate_count',
    altTokenKey: 'maxOutputTokens' | 'max_output_tokens',
    altCandKey: 'candidateCount' | 'candidate_count',
  ): { ok: true; cfg: Record<string, unknown> } | { ok: false; error: string } => {
    if (rawCfg !== undefined && (rawCfg === null || typeof rawCfg !== 'object' || Array.isArray(rawCfg))) {
      return { ok: false, error: 'generationConfig must be a JSON object' };
    }
    const cfg = rawCfg ? { ...(rawCfg as Record<string, unknown>) } : {};
    cfg[tokenKey] = clampTokens(cfg[tokenKey]);
    if (cfg[altTokenKey] !== undefined) cfg[altTokenKey] = clampTokens(cfg[altTokenKey]);
    if (cfg[candKey] !== undefined) cfg[candKey] = clampCandidates(cfg[candKey]);
    if (cfg[altCandKey] !== undefined) cfg[altCandKey] = clampCandidates(cfg[altCandKey]);
    return { ok: true, cfg };
  };

  const hasCamel = b.generationConfig !== undefined;
  const hasSnake = b.generation_config !== undefined;
  if (hasCamel || !hasSnake) {
    const res = clampConfig(b.generationConfig, 'maxOutputTokens', 'candidateCount', 'max_output_tokens', 'candidate_count');
    if (!res.ok) return res;
    b.generationConfig = res.cfg;
  }
  if (hasSnake) {
    const res = clampConfig(b.generation_config, 'max_output_tokens', 'candidate_count', 'maxOutputTokens', 'candidateCount');
    if (!res.ok) return res;
    b.generation_config = res.cfg;
  }
  return { ok: true, body: b };
}

/** Gemini model actions allowed through the Worker proxy. */
export function isGeminiModelActionAllowed(subPath: string): boolean {
  return !subPath.includes('..') && /^\/v1beta\/models\/[A-Za-z0-9._-]+:(generateContent|streamGenerateContent|countTokens)$/.test(subPath);
}

/**
 * Reads a request body with a hard size cap. Rejects oversized bodies (413) and, when
 * `json` is true, malformed JSON (400). Empty bodies parse as `{}`.
 */
export async function readBody(request: Request, maxBytes: number, json = true): Promise<BodyResult<unknown>> {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > maxBytes) return { ok: false, status: 413, error: 'Request body too large' };
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, status: 400, error: 'Could not read request body' };
  }
  if (text.length > maxBytes) return { ok: false, status: 413, error: 'Request body too large' };
  if (!json) return { ok: true, value: text, text };
  if (!text.trim()) return { ok: true, value: {}, text };
  try {
    return { ok: true, value: JSON.parse(text), text };
  } catch {
    return { ok: false, status: 400, error: 'Request body is not valid JSON' };
  }
}

// ---- Rate limiting ---------------------------------------------------------------------------

/**
 * Fixed-window counter kept in isolate memory. It is best-effort (each Worker isolate has its
 * own map, and it resets on eviction) but it is free, needs no binding, and blunts bursts from a
 * single client. For a global limit, bind Cloudflare's Rate Limiting API (see wrangler.jsonc).
 */
export class RateLimiter {
  private buckets = new Map<string, { count: number; resetAt: number }>();
  constructor(private readonly now: () => number = () => Date.now(), private readonly maxKeys = 10_000) {}

  /** Returns true when the call is allowed. */
  check(key: string, limit: number, windowMs: number): { allowed: boolean; remaining: number; retryAfterSec: number } {
    const t = this.now();
    let b = this.buckets.get(key);
    if (!b || b.resetAt <= t) {
      if (this.buckets.size >= this.maxKeys) this.prune(t);
      b = { count: 0, resetAt: t + windowMs };
      this.buckets.set(key, b);
    }
    b.count += 1;
    const allowed = b.count <= limit;
    return { allowed, remaining: Math.max(0, limit - b.count), retryAfterSec: Math.max(1, Math.ceil((b.resetAt - t) / 1000)) };
  }

  private prune(t: number): void {
    for (const [k, b] of this.buckets) if (b.resetAt <= t) this.buckets.delete(k);
    if (this.buckets.size >= this.maxKeys) this.buckets.clear();
  }
}

/**
 * Client address as seen by Cloudflare.
 *
 * Only `cf-connecting-ip` is trusted: the edge overwrites it on every proxied
 * request, so a caller cannot forge it. Client-supplied forwarding headers
 * (`x-real-ip`, `x-forwarded-for`) are deliberately ignored - honouring them
 * lets an attacker mint a fresh rate-limit bucket per request and walk straight
 * through the password-reset and toll-fraud gates.
 *
 * When the header is absent (local dev, direct non-proxied invocation) every
 * caller collapses into one shared `unknown` bucket. That is intentionally
 * fail-closed: limits still bite, they just bite collectively.
 */
export function clientIp(request: Request): string {
  const edgeIp = request.headers.get('cf-connecting-ip');
  return edgeIp && edgeIp.trim() ? edgeIp.trim() : 'unknown';
}

// ---- SSRF guards -----------------------------------------------------------------------------

/** True for loopback, private, link-local, CGNAT, multicast, unspecified and cloud-metadata ranges. */
export function isPrivateIp(ip: string): boolean {
  const raw = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = parseIpv4(raw);
  if (v4) {
    const [a, b] = v4;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 169 && b === 254) return true; // link-local + cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && v4[2] === 0) return true; // IETF protocol assignments
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a >= 224) return true; // multicast + reserved + broadcast
    return false;
  }
  if (raw.includes(':')) {
    const h = parseIpv6(raw);
    if (!h) return true; // unparseable: fail closed
    // IPv4-mapped ::ffff:0:0/96, in any spelling: judge the embedded IPv4 address.
    if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) {
      return isPrivateIp(`${h[6] >> 8}.${h[6] & 0xff}.${h[7] >> 8}.${h[7] & 0xff}`);
    }
    // A zero first hextet covers ::, ::1 and the IPv4-compatible ::/96, where ::7f00:1 is 127.0.0.1.
    if (h[0] === 0) return true;
    if ((h[0] & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
    if ((h[0] & 0xffc0) === 0xfec0) return true; // deprecated site-local fec0::/10
    if ((h[0] & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
    if (h[0] >> 8 === 0xff) return true; // multicast ff00::/8
    if (h[0] === 0x64 && h[1] === 0xff9b) return true; // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
    if (h[0] === 0x2002) return true; // 6to4 2002::/16 (embeds v4)
    if (h[0] === 0x2001 && h[1] === 0) return true; // Teredo 2001::/32 (embeds v4)
    if (h[0] === 0x100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // discard 100::/64
    return false;
  }
  return true; // not an IP literal at all: caller should only pass IPs here
}

/** Parses an IPv6 literal into eight 16-bit groups, or null. Accepts `::` and a dotted IPv4 tail. */
function parseIpv6(raw: string): number[] | null {
  let s = raw;
  const lastColon = s.lastIndexOf(':');
  const tail = s.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    s = `${s.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const toGroups = (part: string) => (part === '' ? [] : part.split(':'));
  const head = toGroups(halves[0]);
  const rest = halves.length === 2 ? toGroups(halves[1]) : [];
  const groups = [...head, ...rest];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  const missing = 8 - groups.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const nums = groups.map((g) => parseInt(g, 16));
  return halves.length === 2
    ? [...nums.slice(0, head.length), ...new Array<number>(missing).fill(0), ...nums.slice(head.length)]
    : nums;
}

/** Validates a full URL for outbound fetching: http(s) only, safe hostname, no credentials. */
export function safePublicUrl(input: string): URL | null {
  let u: URL;
  try { u = new URL(String(input || '').trim()); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (!safePublicHostname(u.hostname)) return null;
  return u;
}

export type DohFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** A DNS answer slower than this counts as a failed lookup (fail closed), so a fetch never waits on it. */
const DOH_TIMEOUT_MS = 3_000;

/**
 * Resolves a hostname through DNS-over-HTTPS and returns false when any answer points at a
 * private or reserved address. Resolution failures and timeouts are treated as unsafe.
 * Cloudflare's own resolver is used so no extra binding is needed.
 */
export async function resolvesToPublicAddress(
  host: string,
  fetcher: DohFetch = fetch,
  signal?: AbortSignal,
): Promise<boolean> {
  const timeout = AbortSignal.timeout(DOH_TIMEOUT_MS);
  const lookupSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const lookup = async (type: 'A' | 'AAAA'): Promise<string[] | null> => {
    try {
      const res = await fetcher(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, {
        headers: { accept: 'application/dns-json' },
        signal: lookupSignal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { Status?: number; Answer?: Array<{ type: number; data: string }> };
      if (data.Status === 3) return []; // NXDOMAIN: no records of this type
      if (data.Status !== 0) return null; // SERVFAIL and the rest: unknown, not empty
      const want = type === 'A' ? 1 : 28;
      return (data.Answer || []).filter(a => a.type === want).map(a => a.data);
    } catch {
      return null;
    }
  };
  const [a, aaaa] = await Promise.all([lookup('A'), lookup('AAAA')]);
  // Either lookup failing fails closed: a public AAAA must not vouch for an A record we never saw,
  // because the real fetch may connect over IPv4.
  if (a === null || aaaa === null) return false;
  const addrs = [...(a || []), ...(aaaa || [])];
  if (addrs.length === 0) return false; // NXDOMAIN or no address records
  return addrs.every(ip => !isPrivateIp(ip));
}

/**
 * Wraps a fetcher so it only reaches the standard web ports. Pass it as fetchPublicUrl's
 * `fetcher`, which calls it for the first hop and every redirect.
 */
export function defaultPortFetcher(fetcher: typeof fetch = fetch): (input: string, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    if (new URL(input).port) throw new Error('non-default port');
    return fetcher(input, init);
  };
}

export type FetchPublicUrlResult =
  | { ok: true; response: Response; finalUrl: string }
  | { ok: false; error: string };

const DEFAULT_PUBLIC_FETCH_MAX_REDIRECTS = 5;

/**
 * Outbound fetch for caller-influenced URLs: http(s) only, public hostname, DoH check on
 * every hop, manual redirect following with re-validation (blocks rebinding / open-redirect SSRF).
 */
export async function fetchPublicUrl(
  input: string,
  init?: RequestInit,
  opts?: {
    fetcher?: (input: string, init?: RequestInit) => Promise<Response>;
    dohFetcher?: DohFetch;
    maxRedirects?: number;
    /** Aborts the DNS lookups and every hop. */
    signal?: AbortSignal;
    /** Called for each redirect target after it passes the public-URL check; false refuses the hop. */
    allowRedirect?: (next: URL) => boolean;
  },
): Promise<FetchPublicUrlResult> {
  const fetcher = opts?.fetcher ?? fetch;
  const dohFetcher = opts?.dohFetcher ?? (fetcher as DohFetch);
  const maxRedirects = opts?.maxRedirects ?? DEFAULT_PUBLIC_FETCH_MAX_REDIRECTS;
  const signal = opts?.signal;

  let current = safePublicUrl(input);
  if (!current) return { ok: false, error: 'URL is not a public http(s) target' };

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!(await resolvesToPublicAddress(current.hostname, dohFetcher, signal))) {
      return { ok: false, error: 'hostname does not resolve to a public address' };
    }

    let res: Response;
    try {
      res = await fetcher(current.toString(), { ...init, redirect: 'manual', ...(signal ? { signal } : {}) });
    } catch {
      return { ok: false, error: 'fetch failed' };
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('Location') || res.headers.get('location');
      if (!loc) return { ok: false, error: 'redirect without Location' };
      let nextAbs: URL;
      try {
        nextAbs = new URL(loc, current);
      } catch {
        return { ok: false, error: 'invalid redirect Location' };
      }
      const next = safePublicUrl(nextAbs.toString());
      if (!next) return { ok: false, error: 'redirect target is not a public http(s) URL' };
      if (opts?.allowRedirect && !opts.allowRedirect(next)) return { ok: false, error: 'redirect refused' };
      current = next;
      continue;
    }

    return { ok: true, response: res, finalUrl: current.toString() };
  }

  return { ok: false, error: 'too many redirects' };
}
