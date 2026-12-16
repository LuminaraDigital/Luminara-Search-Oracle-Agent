/**
 * Agency API access gate for /api/oracle, /api/audit, /api/tools.
 * MCP free tools use the mcpAccess gate instead (every plan; Free and Starter capped per day).
 */
import type { Env } from './env';
import type { HostedIdentity, McpCredential } from './userTypes';
import { SESSION_MCP_CREDENTIAL } from './userTypes';
import { getActiveSubscription } from './quotaMiddleware';
import { planCapsFor } from './telegramBot';
import { identify, json } from './workerUtils';
import { resolveRequestApiKey } from './apiKeyService';
import { bearerFromAuthorization } from './firebaseAuth';
import { enforceDualKeySlidingLimit } from './securityHardening';
import { entitlementsFor, normalizePlanId } from '../services/plans/planEntitlements';
import { identifyMcpOAuthToken } from './mcpOAuth';
import { mcpResourceMetadataUrl } from './mcpOAuthDiscovery';
import { acceptedMcpResources } from './mcpOAuthResource';
import { logMcpAbuse } from './mcpLimits';
import { identifyHabitatToken } from './selfDrivingHabitat';
import { AGENT_SESSION_ACTIONS } from './oracleAgent/sessionActions';
import { resolveLsiMcpUser } from './suiteLsiLink';

/** Paths that require an Agency (apiAccess) plan in addition to authentication. */
export const API_ACCESS_PATH_PATTERNS: RegExp[] = [
  /^\/oracle(\/|$)/,
  /^\/audit(\/|$)/,
  /^\/tools(\/|$)/,
];

/** MCP requires mcpAccess (every plan today), not full Agency apiAccess. */
export const MCP_ACCESS_PATH_PATTERNS: RegExp[] = [/^\/mcp(\/|$)/];

export function isApiAccessRoute(path: string): boolean {
  // Instant Audit and the one free AI answer are for every signed-in plan. The Agency audit queue stays gated.
  if (path === '/audit/scout-run' || path === '/audit/free-answer') return false;
  return API_ACCESS_PATH_PATTERNS.some((re) => re.test(path));
}

/**
 * With ORACLE_AGENT_ENABLED, every signed-in plan may use Oracle chat and decide its approval
 * cards. Only these paths; the session route narrows non-Agency plans further (worker/oracleChat.ts).
 */
export function isAgentChatExemptRoute(env: Env, path: string): boolean {
  if (String(env.ORACLE_AGENT_ENABLED || '').toLowerCase() !== 'true') return false;
  if (path === '/oracle/chat') return true;
  const m = /^\/oracle\/session\/[^/]+\/([a-z/]+)$/.exec(path);
  return Boolean(m && (AGENT_SESSION_ACTIONS as readonly string[]).includes(m[1]!));
}

export function isMcpAccessRoute(path: string): boolean {
  return MCP_ACCESS_PATH_PATTERNS.some((re) => re.test(path));
}

/**
 * Returns a 403 Response when the caller's plan lacks apiAccess; otherwise null.
 * Caller must already be authenticated.
 */
export async function requireApiAccess(env: Env, user: HostedIdentity): Promise<Response | null> {
  const sub = await getActiveSubscription(env, user);
  const caps = planCapsFor(sub?.plan);
  if (!caps.apiAccess) {
    return json(
      {
        ok: false,
        error: 'Agency API access requires an active Agency plan. Upgrade or use the web app.',
        code: 'API_ACCESS_REQUIRED',
        requiredPlan: 'agency',
      },
      403,
    );
  }
  return null;
}

export async function requireMcpAccess(env: Env, user: HostedIdentity): Promise<Response | null> {
  const sub = await getActiveSubscription(env, user);
  const caps = planCapsFor(sub?.plan);
  if (!caps.mcpAccess) {
    return json(
      {
        ok: false,
        error: 'MCP access is not enabled on your current plan. Upgrade, or use the web app.',
        code: 'MCP_ACCESS_REQUIRED',
        requiredPlan: 'growth',
      },
      403,
    );
  }
  return null;
}

/**
 * Auth + apiAccess for Agency API surfaces.
 * 401 if unsigned; 403 if signed but plan lacks apiAccess; null if allowed.
 */
export async function guardApiAccessRoute(
  request: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  if (!isApiAccessRoute(path)) return null;
  const who = await identify(request, env);
  if (who.error || !who.user) {
    return json(
      {
        ok: false,
        error: who.error || 'Unauthorized: Authentication required',
        code: 'AUTH_REQUIRED',
      },
      401,
      { 'WWW-Authenticate': 'Bearer error="invalid_token", Cookie name="__session"' },
    );
  }
  if (isAgentChatExemptRoute(env, path)) return null;
  return requireApiAccess(env, who.user);
}

/**
 * Resolve session/Firebase/Telegram or lm_live_* API key, then require mcpAccess.
 * Returns { response } on failure, or { user } on success.
 */
export async function resolveMcpUser(
  request: Request,
  env: Env,
): Promise<{ user: HostedIdentity; credential: McpCredential } | { response: Response }> {
  const lsi = await resolveLsiMcpUser(request, env);
  if (lsi) {
    if ('response' in lsi) return lsi;
    const denied = await requireMcpAccess(env, lsi.user);
    if (denied) return { response: denied };
    return lsi;
  }
  const bearer = bearerFromAuthorization(request.headers.get('authorization'));
  const habitat = await identifyHabitatToken(env, bearer);
  if (habitat) {
    const denied = await requireMcpAccess(env, habitat.user);
    if (denied) return { response: denied };
    return { user: habitat.user, credential: habitat.credential };
  }

  const apiIdentity = await resolveRequestApiKey(request, env, bearer);
  if (apiIdentity) {
    const denied = await requireMcpAccess(env, apiIdentity.user);
    if (denied) return { response: denied };
    if (!apiIdentity.scopes.includes('mcp:free')) {
      return {
        response: json(
          {
            ok: false,
            error: 'API key lacks required scope "mcp:free".',
            code: 'SCOPE_INSUFFICIENT',
            requiredScope: 'mcp:free',
          },
          403,
        ),
      };
    }
    const sub = await getActiveSubscription(env, apiIdentity.user);
    const planId = normalizePlanId(sub?.plan);
    const rpmCap = apiIdentity.rpmLimit ?? entitlementsFor(planId).apiKeyRpmLimit;
    if (rpmCap > 0) {
      const ip = (request.headers.get('cf-connecting-ip') || '').trim() || 'unknown';
      const rpm = await enforceDualKeySlidingLimit(env, {
        action: `apikey_mcp_${apiIdentity.keyId}`,
        uid: apiIdentity.keyId,
        ip,
        maxRequests: rpmCap,
        windowSeconds: 60,
      });
      if (!rpm.ok) return { response: rpm.response };
    }
    return {
      user: apiIdentity.user,
      credential: {
        kind: 'api_key',
        id: apiIdentity.keyId,
        scopes: apiIdentity.scopes,
        rpmLimit: apiIdentity.rpmLimit,
        monthlyBudgetCents: apiIdentity.monthlyBudgetCents,
      },
    };
  }

  const oauth = bearer ? await identifyMcpOAuthToken(env, bearer) : null;
  if (oauth?.resource && !acceptedMcpResources(new URL(request.url).origin, env).has(oauth.resource)) {
    const metadata = mcpResourceMetadataUrl(request);
    return {
      response: json(
        {
          ok: false,
          error: 'This token was issued for a different resource.',
          code: 'invalid_token',
        },
        401,
        {
          'WWW-Authenticate': `Bearer error="invalid_token", error_description="token was issued for a different resource", resource_metadata="${metadata}"`,
        },
      ),
    };
  }
  if (oauth) {
    const denied = await requireMcpAccess(env, oauth.user);
    if (denied) return { response: denied };
    const scopes = oauth.scopeEnforced ? oauth.scope.split(/\s+/).filter(Boolean) : null;
    return { user: oauth.user, credential: { kind: 'oauth', id: null, scopes, clientId: oauth.clientId } };
  }

  if (bearer?.startsWith('mcp_')) {
    logMcpAbuse({ kind: 'invalid_mcp_token' });
    return {
      response: json(
        {
          ok: false,
          error: 'token revoked or expired, reconnect',
          code: 'invalid_token',
        },
        401,
        {
          'WWW-Authenticate': `Bearer error="invalid_token", error_description="token revoked or expired, reconnect", resource_metadata="${mcpResourceMetadataUrl(request)}"`,
        },
      ),
    };
  }

  const who = await identify(request, env);
  if (who.error || !who.user) {
    // Most callers here are agents, so say how to connect rather than how to open the web app.
    const metadata = mcpResourceMetadataUrl(request);
    return {
      response: json(
        {
          ok: false,
          error: 'Connect to Luminara with OAuth: read the resource metadata, register, then sign in. Or send a Luminara API key as a Bearer token.',
          code: 'AUTH_REQUIRED',
          resource_metadata: metadata,
        },
        401,
        { 'WWW-Authenticate': `Bearer resource_metadata="${metadata}"` },
      ),
    };
  }
  const denied = await requireMcpAccess(env, who.user);
  if (denied) return { response: denied };
  return { user: who.user, credential: SESSION_MCP_CREDENTIAL };
}

export async function guardMcpAccessRoute(
  request: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  if (!isMcpAccessRoute(path)) return null;
  const resolved = await resolveMcpUser(request, env);
  if ('response' in resolved) return resolved.response;
  return null;
}
