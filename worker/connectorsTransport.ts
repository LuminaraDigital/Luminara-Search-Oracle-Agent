/**
 * Outbound SSRF-safe MCP Streamable HTTP / SSE transport, RFC 9728 OAuth metadata
 * discovery, and input validators for the Luminara Connector Fabric.
 */
import { defaultPortFetcher, fetchPublicUrl, type DohFetch } from './security';
import { validateCmsEndpoint } from '../services/deployment/cmsEndpointValidator';
import {
  classifyRemoteTool,
  fingerprintToolManifest,
  recommendedAllowedTools,
  summarizeToolRisks,
  type DiscoveredMcpTool,
  type ExternalAuthKind,
  type OAuthDiscoveryMetadata,
  type RawMcpTool,
} from '../services/connectors/catalog';

export const MAX_TOOLS_PER_CONNECTOR = 100;
export const MAX_PROBE_BYTES = 256_000;
export const MAX_CALL_BYTES = 128_000;
export const PROBE_TIMEOUT_MS = 8_000;
export const CALL_TIMEOUT_MS = 12_000;
const OAUTH_META_TIMEOUT_MS = 3_000;
const MCP_CLIENT_PROTOCOL = '2025-06-18';

const SAFE_HEADER_NAME_RE = /^[A-Za-z0-9-]{2,64}$/;
const FORBIDDEN_HEADER_NAMES = new Set([
  'host',
  'content-length',
  'content-type',
  'transfer-encoding',
  'connection',
  'cookie',
  'origin',
  'referer',
  'accept',
  'user-agent',
  'mcp-session-id',
  'mcp-protocol-version',
]);
const SECRET_QUERY_KEY_RE =
  /(^|[._-])(token|key|apikey|secret|password|passwd|pwd|auth|authorization|sig|signature|jwt)([._-]|$)/i;

export type ConnectorFetchers = {
  fetcher?: (input: string, init?: RequestInit) => Promise<Response>;
  dohFetcher?: DohFetch;
};

export type ProbeOutcome =
  | {
      readonly ok: true;
      readonly status: 'connected' | 'needs_auth';
      readonly endpointUrl: string;
      readonly protocolVersion: string | null;
      readonly serverInfo: { readonly name?: string; readonly version?: string } | null;
      readonly tools: readonly DiscoveredMcpTool[];
      readonly truncated: boolean;
      readonly manifestHash: string | null;
      readonly recommendedAllowedTools: readonly string[];
      readonly toolSummary: ReturnType<typeof summarizeToolRisks>;
      readonly oauthMetadata: OAuthDiscoveryMetadata | null;
      readonly latencyMs: number;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly error: string;
      readonly status: 'error' | 'needs_auth';
      readonly httpStatus?: number;
      readonly oauthMetadata?: OAuthDiscoveryMetadata | null;
      readonly latencyMs: number;
    };

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function validateConnectorEndpoint(rawInput: string): { ok: true; url: string } | { ok: false; error: string } {
  const raw = String(rawInput ?? '').trim();
  if (!raw) return { ok: false, error: 'Enter a public HTTPS connector endpoint URL.' };
  try {
    const parsed = new URL(raw);
    for (const key of parsed.searchParams.keys()) {
      if (SECRET_QUERY_KEY_RE.test(key)) {
        return {
          ok: false,
          error: 'Never put credentials or API keys in the endpoint URL. Remove the query secret and use the credential field in Settings.',
        };
      }
    }
  } catch {
    return { ok: false, error: 'Enter a valid HTTPS URL, for example https://docs.mcp.cloudflare.com/mcp.' };
  }
  return validateCmsEndpoint(raw);
}

export function validateHeaderName(
  raw: unknown,
  authKind: ExternalAuthKind,
): { ok: true; name: string } | { ok: false; error: string } {
  if (authKind === 'bearer' || authKind === 'none' || authKind === 'oauth') {
    return { ok: true, name: 'Authorization' };
  }
  const name = typeof raw === 'string' && raw.trim() ? raw.trim() : 'X-API-Key';
  if (!SAFE_HEADER_NAME_RE.test(name)) {
    return { ok: false, error: 'Header name must be 2 to 64 letters, digits, or hyphens.' };
  }
  const lower = name.toLowerCase();
  if (FORBIDDEN_HEADER_NAMES.has(lower) || lower.startsWith('cf-')) {
    return { ok: false, error: `Header "${name}" is reserved and cannot be used for connector authentication.` };
  }
  return { ok: true, name };
}

export function validateCredentialValue(
  raw: unknown,
  authKind: ExternalAuthKind,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'Credential value must be a string.' };
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return { ok: false, error: 'Credential value must be 1 to 4096 characters.' };
  if (/[\r\n\0]/.test(trimmed)) return { ok: false, error: 'Credential value contains invalid control characters.' };
  if ((authKind === 'bearer' || authKind === 'oauth') && !/^Bearer\s+/i.test(trimmed)) {
    return { ok: true, value: `Bearer ${trimmed}` };
  }
  return { ok: true, value: trimmed };
}

export function portSafeFetcher(
  custom?: (input: string, init?: RequestInit) => Promise<Response>,
): (input: string, init?: RequestInit) => Promise<Response> {
  if (!custom) return defaultPortFetcher(fetch);
  const adapted: typeof fetch = (input, init) =>
    custom(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url, init);
  return defaultPortFetcher(adapted);
}

export async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text().catch(() => '');
    return text.slice(0, maxBytes);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let out = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - total;
      if (remaining <= 0) {
        await reader.cancel().catch(() => undefined);
        break;
      }
      if (value.byteLength > remaining) {
        out += decoder.decode(value.subarray(0, remaining), { stream: false });
        await reader.cancel().catch(() => undefined);
        break;
      }
      total += value.byteLength;
      out += decoder.decode(value, { stream: true });
    }
    out += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  return out;
}

/** Parses either a JSON-RPC 2.0 JSON body or a Streamable HTTP SSE (`data: {...}`) body. */
function parseMcpResponseBody(rawText: string, contentType: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  if (contentType.includes('text/event-stream') || /^event:|^data:/m.test(trimmed)) {
    let lastParsed: Record<string, unknown> | null = null;
    for (const line of trimmed.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const parsed: unknown = JSON.parse(payload);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          lastParsed = parsed as Record<string, unknown>;
          if ('result' in lastParsed || 'error' in lastParsed) return lastParsed;
        }
      } catch {
        // Ignore non-JSON SSE chunks (keep scanning for JSON-RPC payload).
      }
    }
    return lastParsed;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed) && parsed.length > 0 && parsed[0] && typeof parsed[0] === 'object') {
      return parsed[0] as Record<string, unknown>;
    }
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseResourceMetadataUrl(wwwAuthenticate: string | null, endpointUrl: string): string | null {
  if (!wwwAuthenticate) return null;
  const match = /resource_metadata="([^"]+)"/i.exec(wwwAuthenticate);
  if (!match?.[1]) return null;
  const candidate = validateCmsEndpoint(match[1].trim());
  if (!candidate.ok) return null;
  try {
    const baseHost = new URL(endpointUrl).hostname.toLowerCase();
    const metaHost = new URL(candidate.url).hostname.toLowerCase();
    // Only fetch metadata on the same origin host to prevent cross-site probing from a hostile 401.
    return metaHost === baseHost ? candidate.url : null;
  } catch {
    return null;
  }
}

export async function discoverOAuthMetadata(
  endpointUrl: string,
  wwwAuthenticate: string | null,
  fetchers?: ConnectorFetchers,
): Promise<OAuthDiscoveryMetadata | null> {
  const origin = new URL(endpointUrl).origin;
  const explicit = parseResourceMetadataUrl(wwwAuthenticate, endpointUrl);
  const candidates = explicit ? [explicit] : [`${origin}/.well-known/oauth-protected-resource`];
  const baseFetcher = portSafeFetcher(fetchers?.fetcher);
  const dohFetcher = fetchers?.dohFetcher ?? ((fetchers?.fetcher ?? fetch) as DohFetch);

  for (const url of candidates) {
    const res = await fetchPublicUrl(
      url,
      {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(OAUTH_META_TIMEOUT_MS),
      },
      { fetcher: baseFetcher, dohFetcher, maxRedirects: 1 },
    );
    if (!res.ok || !res.finalUrl.startsWith('https://') || !res.response.ok) continue;
    const text = await readBoundedText(res.response, 32_000);
    const parsed = safeJsonParse<Record<string, unknown> | null>(text, null);
    if (!parsed) continue;
    const servers = Array.isArray(parsed.authorization_servers)
      ? parsed.authorization_servers.filter((s): s is string => typeof s === 'string' && s.startsWith('https://')).slice(0, 8)
      : [];
    const scopes = Array.isArray(parsed.scopes_supported)
      ? parsed.scopes_supported.filter((s): s is string => typeof s === 'string' && s.length <= 120).slice(0, 20)
      : [];
    const resource = typeof parsed.resource === 'string' && parsed.resource.startsWith('https://') ? parsed.resource : undefined;
    if (servers.length > 0 || scopes.length > 0 || resource) {
      return { resource, authorizationServers: servers, scopesSupported: scopes, metadataUrl: url };
    }
  }
  return null;
}

export async function postMcpRpc(
  endpointUrl: string,
  body: Record<string, unknown>,
  opts: {
    authHeader?: { name: string; value: string } | null;
    sessionId?: string | null;
    timeoutMs: number;
    maxBytes: number;
    fetchers?: ConnectorFetchers;
  },
): Promise<
  | { ok: true; status: number; sessionId: string | null; wwwAuthenticate: string | null; payload: Record<string, unknown> | null }
  | { ok: false; error: string }
> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': MCP_CLIENT_PROTOCOL,
  };
  if (opts.sessionId) headers['mcp-session-id'] = opts.sessionId;
  if (opts.authHeader) headers[opts.authHeader.name] = opts.authHeader.value;

  const baseFetcher = portSafeFetcher(opts.fetchers?.fetcher);
  const dohFetcher = opts.fetchers?.dohFetcher ?? ((opts.fetchers?.fetcher ?? fetch) as DohFetch);
  // Never follow redirects when sending credentials so Authorization cannot leak cross-origin.
  const maxRedirects = opts.authHeader ? 0 : 2;
  const res = await fetchPublicUrl(
    endpointUrl,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs),
    },
    { fetcher: baseFetcher, dohFetcher, maxRedirects },
  );
  if (!res.ok) {
    if (opts.authHeader && res.error === 'too many redirects') {
      return {
        ok: false,
        error: 'Endpoint returned a redirect. When sending credentials, enter the final direct HTTPS URL so headers are not forwarded.',
      };
    }
    return { ok: false, error: res.error };
  }
  if (!res.finalUrl.startsWith('https://')) {
    return { ok: false, error: 'Endpoint redirected to a non-HTTPS address.' };
  }
  const text = await readBoundedText(res.response, opts.maxBytes);
  const contentType = (res.response.headers.get('content-type') || '').toLowerCase();
  return {
    ok: true,
    status: res.response.status,
    sessionId: res.response.headers.get('mcp-session-id'),
    wwwAuthenticate: res.response.headers.get('www-authenticate'),
    payload: parseMcpResponseBody(text, contentType),
  };
}

function parseRawTools(payload: Record<string, unknown> | null): RawMcpTool[] {
  const result = payload?.result;
  if (!result || typeof result !== 'object' || Array.isArray(result)) return [];
  const tools = (result as { tools?: unknown }).tools;
  if (!Array.isArray(tools)) return [];
  const out: RawMcpTool[] = [];
  for (const item of tools) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.name !== 'string' || !rec.name.trim()) continue;
    out.push({
      name: rec.name.trim(),
      title: typeof rec.title === 'string' ? rec.title : undefined,
      description: typeof rec.description === 'string' ? rec.description : '',
      inputSchema:
        rec.inputSchema && typeof rec.inputSchema === 'object' && !Array.isArray(rec.inputSchema)
          ? (rec.inputSchema as Record<string, unknown>)
          : undefined,
      annotations:
        rec.annotations && typeof rec.annotations === 'object' && !Array.isArray(rec.annotations)
          ? (rec.annotations as RawMcpTool['annotations'])
          : undefined,
    });
  }
  return out;
}

function needsAuthOutcome(
  endpointUrl: string,
  oauthMetadata: OAuthDiscoveryMetadata | null,
  started: number,
  protocolVersion: string | null = null,
  serverInfo: { readonly name?: string; readonly version?: string } | null = null,
): ProbeOutcome {
  return {
    ok: true,
    status: 'needs_auth',
    endpointUrl,
    protocolVersion,
    serverInfo,
    tools: [],
    truncated: false,
    manifestHash: null,
    recommendedAllowedTools: [],
    toolSummary: summarizeToolRisks([]),
    oauthMetadata,
    latencyMs: Date.now() - started,
  };
}

/**
 * Probes a remote MCP Streamable HTTP endpoint (`initialize` + `tools/list`), classifies every
 * discovered tool, scans for poisoning patterns, computes its SHA-256 manifest fingerprint, and
 * performs RFC 9728 OAuth metadata discovery on HTTP 401/403.
 */
export async function probeConnectorEndpoint(
  rawUrl: string,
  opts: {
    authHeader?: { name: string; value: string } | null;
    fetchers?: ConnectorFetchers;
  } = {},
): Promise<ProbeOutcome> {
  const started = Date.now();
  const checked = validateConnectorEndpoint(rawUrl);
  if (!checked.ok) {
    return { ok: false, code: 'CONNECTOR_INVALID_ENDPOINT', error: checked.error, status: 'error', latencyMs: Date.now() - started };
  }
  const endpointUrl = checked.url;

  const init = await postMcpRpc(
    endpointUrl,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: MCP_CLIENT_PROTOCOL,
        capabilities: {},
        clientInfo: { name: 'luminara-suite', version: '1.2.0' },
      },
    },
    { authHeader: opts.authHeader, timeoutMs: PROBE_TIMEOUT_MS, maxBytes: MAX_PROBE_BYTES, fetchers: opts.fetchers },
  );

  if (!init.ok) {
    return { ok: false, code: 'CONNECTOR_UNREACHABLE', error: `Could not reach connector: ${init.error}.`, status: 'error', latencyMs: Date.now() - started };
  }
  if (init.status === 401 || init.status === 403) {
    const meta = await discoverOAuthMetadata(endpointUrl, init.wwwAuthenticate, opts.fetchers).catch(() => null);
    return needsAuthOutcome(endpointUrl, meta, started);
  }
  if (init.status < 200 || init.status >= 300) {
    return {
      ok: false,
      code: 'CONNECTOR_HTTP_ERROR',
      error: `Connector returned HTTP ${init.status} during initialize.`,
      status: 'error',
      httpStatus: init.status,
      latencyMs: Date.now() - started,
    };
  }

  const initResult =
    init.payload?.result && typeof init.payload.result === 'object' && !Array.isArray(init.payload.result)
      ? (init.payload.result as Record<string, unknown>)
      : null;
  const protocolVersion = typeof initResult?.protocolVersion === 'string' ? initResult.protocolVersion.slice(0, 40) : null;
  const rawServerInfo =
    initResult?.serverInfo && typeof initResult.serverInfo === 'object' && !Array.isArray(initResult.serverInfo)
      ? (initResult.serverInfo as Record<string, unknown>)
      : null;
  const serverInfo = rawServerInfo
    ? {
        name: typeof rawServerInfo.name === 'string' ? rawServerInfo.name.slice(0, 80) : undefined,
        version: typeof rawServerInfo.version === 'string' ? rawServerInfo.version.slice(0, 40) : undefined,
      }
    : null;

  const list = await postMcpRpc(
    endpointUrl,
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    { authHeader: opts.authHeader, sessionId: init.sessionId, timeoutMs: PROBE_TIMEOUT_MS, maxBytes: MAX_PROBE_BYTES, fetchers: opts.fetchers },
  );

  if (!list.ok) {
    return { ok: false, code: 'CONNECTOR_UNREACHABLE', error: `Connector initialized, but tools/list failed: ${list.error}.`, status: 'error', latencyMs: Date.now() - started };
  }
  if (list.status === 401 || list.status === 403) {
    const meta = await discoverOAuthMetadata(endpointUrl, list.wwwAuthenticate, opts.fetchers).catch(() => null);
    return needsAuthOutcome(endpointUrl, meta, started, protocolVersion, serverInfo);
  }
  if (list.status < 200 || list.status >= 300 || !list.payload) {
    return {
      ok: false,
      code: 'CONNECTOR_INVALID_RESPONSE',
      error: `Connector did not return a valid MCP tools/list response (HTTP ${list.status}).`,
      status: 'error',
      httpStatus: list.status,
      latencyMs: Date.now() - started,
    };
  }

  const rawTools = parseRawTools(list.payload);
  const truncated = rawTools.length > MAX_TOOLS_PER_CONNECTOR;
  const tools = rawTools.slice(0, MAX_TOOLS_PER_CONNECTOR).map(classifyRemoteTool);
  const manifestHash = await fingerprintToolManifest(tools);

  return {
    ok: true,
    status: 'connected',
    endpointUrl,
    protocolVersion,
    serverInfo,
    tools,
    truncated,
    manifestHash,
    recommendedAllowedTools: recommendedAllowedTools(tools),
    toolSummary: summarizeToolRisks(tools),
    oauthMetadata: null,
    latencyMs: Date.now() - started,
  };
}
