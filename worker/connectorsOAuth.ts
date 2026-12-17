/**
 * Outbound OAuth 2.1 + PKCE (S256) with RFC 9728 protected-resource discovery,
 * RFC 8414 authorization-server metadata, and RFC 7591 dynamic client registration (DCR)
 * for remote MCP connectors.
 *
 * Security invariants:
 * - Human session required on start; callback runs behind guardApiRoute and verifies both
 *   `accountId` and `userId` match the single-use KV state (deleted before token exchange).
 * - Every remote discovery, registration, and token URL passes validateCmsEndpoint + fetchPublicUrl.
 * - Token exchange sets `maxRedirects: 0` so authorization codes cannot leak across redirects.
 * - Stores only AES-256-GCM ciphertext (`Bearer <access_token>`) bound to `${accountId}:connector:${id}`.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { auditOrgIdFor, recordAuditLogBestEffort } from './auditLog';
import { webappOrigin } from './agentReportService';
import { base64UrlEncode } from './crmBridgeCrypto';
import { fetchPublicUrl, type DohFetch } from './security';
import { validateCmsEndpoint } from '../services/deployment/cmsEndpointValidator';
import {
  discoverOAuthMetadata,
  portSafeFetcher,
  readBoundedText,
  safeJsonParse,
  type ConnectorFetchers,
} from './connectorsTransport';
import {
  connectorSettingsUrl,
  type ServiceResult,
} from './connectorsTypes';
import {
  encryptConnectorCredential,
  getInstalledConnector,
  reprobeInstalledConnector,
} from './connectorsService';

const STATE_TTL_SEC = 600;
const CLIENT_REG_TTL_SEC = 30 * 24 * 60 * 60;
const OAUTH_HTTP_TIMEOUT_MS = 8_000;
const STATE_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_CODE_LEN = 2048;
const MAX_TOKEN_LEN = 8192;

interface OAuthStateRecord {
  accountId: string;
  userId: string;
  connectorId: string;
  codeVerifier: string;
  tokenEndpoint: string;
  clientId: string;
  redirectUri: string;
  resource?: string;
}

interface AuthServerMetadata {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  scopesSupported: string[];
}

function stateKey(state: string): string {
  return `connector-oauth-state:${state}`;
}

function clientRegKey(authServer: string, redirectUri: string): string {
  return `connector-oauth-dcr:${authServer}:${redirectUri}`;
}

function callbackUrl(env: Env): string {
  return `${webappOrigin(env)}/api/mcp-connectors/oauth/callback`;
}

function randomB64Url(bytes: number): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function pkceS256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64UrlEncode(new Uint8Array(digest));
}

async function fetchAuthServerMetadata(
  authServer: string,
  fetchers?: ConnectorFetchers,
): Promise<ServiceResult<AuthServerMetadata>> {
  const checked = validateCmsEndpoint(authServer);
  if (!checked.ok) {
    return { ok: false, status: 422, code: 'OAUTH_INVALID_SERVER', error: 'Authorization server URL is not a public HTTPS address.' };
  }
  const base = checked.url;
  const origin = new URL(base).origin;
  const candidates = [
    `${base}/.well-known/oauth-authorization-server`,
    `${origin}/.well-known/oauth-authorization-server`,
    `${base}/.well-known/openid-configuration`,
    `${origin}/.well-known/openid-configuration`,
  ];
  const seen = new Set<string>();
  const fetcher = portSafeFetcher(fetchers?.fetcher);
  const dohFetcher = fetchers?.dohFetcher ?? ((fetchers?.fetcher ?? fetch) as DohFetch);

  for (const url of candidates) {
    if (seen.has(url)) continue;
    seen.add(url);
    const res = await fetchPublicUrl(
      url,
      { method: 'GET', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS) },
      { fetcher, dohFetcher, maxRedirects: 1 },
    );
    if (!res.ok || !res.finalUrl.startsWith('https://') || !res.response.ok) continue;
    const parsed = safeJsonParse<Record<string, unknown> | null>(await readBoundedText(res.response, 48_000), null);
    if (!parsed) continue;
    const authEp = typeof parsed.authorization_endpoint === 'string' ? validateCmsEndpoint(parsed.authorization_endpoint) : null;
    const tokEp = typeof parsed.token_endpoint === 'string' ? validateCmsEndpoint(parsed.token_endpoint) : null;
    if (!authEp?.ok || !tokEp?.ok) continue;

    if (Array.isArray(parsed.code_challenge_methods_supported)) {
      const methods = parsed.code_challenge_methods_supported.filter((m): m is string => typeof m === 'string');
      if (methods.length > 0 && !methods.includes('S256')) {
        return { ok: false, status: 422, code: 'OAUTH_PKCE_REQUIRED', error: 'This OAuth provider does not advertise S256 PKCE.' };
      }
    }
    const regCheck = typeof parsed.registration_endpoint === 'string' ? validateCmsEndpoint(parsed.registration_endpoint) : null;
    const scopes = Array.isArray(parsed.scopes_supported)
      ? parsed.scopes_supported.filter((s): s is string => typeof s === 'string' && s.length <= 120).slice(0, 20)
      : [];
    return {
      ok: true,
      data: {
        authorizationEndpoint: authEp.url,
        tokenEndpoint: tokEp.url,
        registrationEndpoint: regCheck?.ok ? regCheck.url : undefined,
        scopesSupported: scopes,
      },
    };
  }
  return {
    ok: false,
    status: 422,
    code: 'OAUTH_METADATA_UNAVAILABLE',
    error: 'Could not read OAuth server metadata for this connector. Paste a Bearer token below instead.',
  };
}

async function resolveOrRegisterClient(
  kv: KVNamespace,
  authServer: string,
  meta: AuthServerMetadata,
  redirectUri: string,
  fetchers?: ConnectorFetchers,
): Promise<ServiceResult<string>> {
  const key = clientRegKey(authServer, redirectUri);
  const cached = await kv.get(key).catch(() => null);
  if (cached && cached.trim()) return { ok: true, data: cached.trim() };

  if (!meta.registrationEndpoint) {
    return {
      ok: false,
      status: 422,
      code: 'OAUTH_DCR_UNSUPPORTED',
      error: 'This provider does not accept automatic OAuth client registration. Paste a personal access token (Bearer) below instead.',
    };
  }

  const fetcher = portSafeFetcher(fetchers?.fetcher);
  const dohFetcher = fetchers?.dohFetcher ?? ((fetchers?.fetcher ?? fetch) as DohFetch);
  const res = await fetchPublicUrl(
    meta.registrationEndpoint,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        client_name: 'Luminara Suite',
        client_uri: new URL(redirectUri).origin,
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
      signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
    },
    { fetcher, dohFetcher, maxRedirects: 0 },
  );
  if (!res.ok || !res.finalUrl.startsWith('https://') || !res.response.ok) {
    return {
      ok: false,
      status: 422,
      code: 'OAUTH_DCR_UNSUPPORTED',
      error: 'Provider refused automatic OAuth client registration. Paste a personal access token (Bearer) below instead.',
    };
  }
  const parsed = safeJsonParse<Record<string, unknown> | null>(await readBoundedText(res.response, 32_000), null);
  const clientId = typeof parsed?.client_id === 'string' ? parsed.client_id.trim() : '';
  if (!clientId || clientId.length > 512) {
    return {
      ok: false,
      status: 422,
      code: 'OAUTH_DCR_UNSUPPORTED',
      error: 'Provider did not return a client_id during OAuth registration. Paste a Bearer token below instead.',
    };
  }
  await kv.put(key, clientId, { expirationTtl: CLIENT_REG_TTL_SEC }).catch(() => undefined);
  return { ok: true, data: clientId };
}

/** Starts an outbound OAuth 2.1 + PKCE authorization redirect for one installed connector. */
export async function startConnectorOAuth(
  env: Env,
  user: HostedIdentity,
  accountId: string,
  connectorId: string,
  fetchers?: ConnectorFetchers,
): Promise<ServiceResult<{ authorizeUrl: string }>> {
  if (!env.LUMINARA_KV) {
    return { ok: false, status: 503, code: 'KV_UNAVAILABLE', error: 'OAuth sign-in requires the LUMINARA_KV binding.' };
  }
  const connector = await getInstalledConnector(env, accountId, connectorId);
  if (!connector) return { ok: false, status: 404, code: 'NOT_FOUND', error: 'Connector not found.' };
  const keyProbe = await encryptConnectorCredential(env, accountId, connectorId, 'probe');
  if (!keyProbe.ok) return keyProbe;

  const resourceMeta =
    connector.oauthMetadata ?? (await discoverOAuthMetadata(connector.endpointUrl, null, fetchers).catch(() => null));
  const authServer = resourceMeta?.authorizationServers?.[0];
  if (!authServer) {
    return {
      ok: false,
      status: 422,
      code: 'OAUTH_METADATA_UNAVAILABLE',
      error: 'No OAuth authorization server was advertised by this connector. Paste a Bearer token below instead.',
    };
  }

  const serverMeta = await fetchAuthServerMetadata(authServer, fetchers);
  if (!serverMeta.ok) return serverMeta;

  const redirectUri = callbackUrl(env);
  const client = await resolveOrRegisterClient(env.LUMINARA_KV, authServer, serverMeta.data, redirectUri, fetchers);
  if (!client.ok) return client;

  const state = randomB64Url(32);
  const codeVerifier = randomB64Url(32);
  const codeChallenge = await pkceS256(codeVerifier);
  const record: OAuthStateRecord = {
    accountId,
    userId: user.id,
    connectorId: connector.id,
    codeVerifier,
    tokenEndpoint: serverMeta.data.tokenEndpoint,
    clientId: client.data,
    redirectUri,
    resource: resourceMeta?.resource,
  };
  await env.LUMINARA_KV.put(stateKey(state), JSON.stringify(record), { expirationTtl: STATE_TTL_SEC });

  const authorize = new URL(serverMeta.data.authorizationEndpoint);
  authorize.searchParams.set('response_type', 'code');
  authorize.searchParams.set('client_id', client.data);
  authorize.searchParams.set('redirect_uri', redirectUri);
  authorize.searchParams.set('state', state);
  authorize.searchParams.set('code_challenge', codeChallenge);
  authorize.searchParams.set('code_challenge_method', 'S256');
  const scopes = resourceMeta?.scopesSupported?.length ? resourceMeta.scopesSupported : serverMeta.data.scopesSupported;
  if (scopes.length > 0) authorize.searchParams.set('scope', scopes.slice(0, 8).join(' '));
  if (resourceMeta?.resource) authorize.searchParams.set('resource', resourceMeta.resource);

  return { ok: true, data: { authorizeUrl: authorize.toString() } };
}

function callbackRedirect(env: Env, status: 'ok' | 'error', connectorId?: string, reason?: string): Response {
  const base = connectorSettingsUrl(env, connectorId);
  const sep = base.includes('?') ? '&' : '?';
  const loc = reason ? `${base}${sep}oauth=${status}&reason=${encodeURIComponent(reason)}` : `${base}${sep}oauth=${status}`;
  return new Response(null, { status: 302, headers: { location: loc, 'cache-control': 'no-store' } });
}

/** Completes the OAuth 2.1 callback, encrypts the access token, and re-probes the connector. */
export async function finishConnectorOAuth(
  request: Request,
  env: Env,
  user: HostedIdentity,
  accountId: string,
  fetchers?: ConnectorFetchers,
): Promise<Response> {
  if (!env.DB || !env.LUMINARA_KV) return callbackRedirect(env, 'error', undefined, 'unavailable');

  const url = new URL(request.url);
  if (url.searchParams.get('error')) return callbackRedirect(env, 'error', undefined, 'denied');
  const code = url.searchParams.get('code') ?? '';
  const state = url.searchParams.get('state') ?? '';
  if (!STATE_RE.test(state) || !code || code.length > MAX_CODE_LEN || /[\s<>]/.test(code)) {
    return callbackRedirect(env, 'error', undefined, 'invalid_state');
  }

  const rawState = await env.LUMINARA_KV.get(stateKey(state));
  await env.LUMINARA_KV.delete(stateKey(state)).catch(() => undefined);
  const stored = safeJsonParse<OAuthStateRecord | null>(rawState, null);
  if (!stored || stored.accountId !== accountId || stored.userId !== user.id) {
    return callbackRedirect(env, 'error', undefined, 'invalid_state');
  }

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: stored.clientId,
    redirect_uri: stored.redirectUri,
    code_verifier: stored.codeVerifier,
  });
  if (stored.resource) form.set('resource', stored.resource);

  const fetcher = portSafeFetcher(fetchers?.fetcher);
  const dohFetcher = fetchers?.dohFetcher ?? ((fetchers?.fetcher ?? fetch) as DohFetch);
  const res = await fetchPublicUrl(
    stored.tokenEndpoint,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form.toString(),
      signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
    },
    { fetcher, dohFetcher, maxRedirects: 0 },
  );
  if (!res.ok || !res.finalUrl.startsWith('https://') || !res.response.ok) {
    return callbackRedirect(env, 'error', stored.connectorId, 'token_exchange_failed');
  }

  const tokenBody = safeJsonParse<Record<string, unknown> | null>(await readBoundedText(res.response, 32_000), null);
  const accessToken = typeof tokenBody?.access_token === 'string' ? tokenBody.access_token.trim() : '';
  if (!accessToken || accessToken.length > MAX_TOKEN_LEN || /[\r\n\0]/.test(accessToken)) {
    return callbackRedirect(env, 'error', stored.connectorId, 'token_missing');
  }

  const enc = await encryptConnectorCredential(env, accountId, stored.connectorId, `Bearer ${accessToken}`);
  if (!enc.ok) return callbackRedirect(env, 'error', stored.connectorId, 'encryption_unconfigured');

  await env.DB.prepare(
    `UPDATE mcp_external_servers
     SET auth_kind = 'oauth', auth_header_name = 'Authorization', auth_header_enc = ?, updated_at = ?
     WHERE id = ? AND account_id = ?`,
  )
    .bind(enc.data, Date.now(), stored.connectorId, accountId)
    .run();

  await reprobeInstalledConnector(env, user, accountId, stored.connectorId, fetchers).catch(() => undefined);
  await recordAuditLogBestEffort(env, {
    org_id: auditOrgIdFor(accountId),
    actor_id: user.id,
    action: 'connector_oauth_connected',
    target_id: stored.connectorId,
    details: { ok: true },
  });

  return callbackRedirect(env, 'ok', stored.connectorId);
}
