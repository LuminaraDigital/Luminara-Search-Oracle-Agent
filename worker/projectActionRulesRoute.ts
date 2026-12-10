/**
 * GET and PUT /api/projects/:id/action-rules (Track TM3, behind ORBIT_RULES).
 *
 * GET: the signed-in owner (or a workspace member who can open the project), or an agent token
 * (API key, MCP OAuth token, Agent Habitat token) with read access to that project. Read only.
 * PUT: a signed-in session only. No MCP, API key or habitat token can ever write a rule, so an
 * agent cannot loosen the rules that bind it. Every change writes an audit log entry.
 * Another account's project answers exactly like a missing one.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { identify, json } from './workerUtils';
import { bearerFromAuthorization } from './firebaseAuth';
import { identifyApiKey } from './apiKeyService';
import { identifyMcpOAuthToken } from './mcpOAuth';
import { identifyHabitatToken } from './selfDrivingHabitat';
import { requireMcpAccess } from './apiAccess';
import { openProject } from './tenantGate';
import { MAX_SMALL_BODY_BYTES, readBody } from './security';
import { auditOrgIdFor, recordAuditLogBestEffort } from './auditLog';
import { readProjectRules, rulesEnabled, writeProjectRule } from './projectActionRules';

export const ACTION_RULES_PATH = /^\/projects\/([^/]+)\/action-rules$/;

/** Prefixes of every agent credential: Agent Habitat token, API key, MCP OAuth token. */
const TOKEN_PREFIXES = ['lm_hab_', 'lm_live_', 'mcp_'];

function looksLikeAgentToken(bearer: string | null): boolean {
  return !!bearer && TOKEN_PREFIXES.some((prefix) => bearer.startsWith(prefix));
}

function decodeProjectId(raw: string): string | null {
  try {
    const id = decodeURIComponent(raw);
    return /^[A-Za-z0-9_.:-]{1,128}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

const notFound = () => json({ ok: false, error: 'Project not found', code: 'NOT_FOUND' }, 404);

/** Who is reading: a token identity plus the project it is locked to (habitat only), or null. */
async function identifyReadToken(
  env: Env,
  bearer: string,
): Promise<{ user: HostedIdentity; lockedProjectId: string | null } | null> {
  const habitat = await identifyHabitatToken(env, bearer);
  if (habitat) return { user: habitat.user, lockedProjectId: habitat.credential.projectId ?? null };
  const apiUser = await identifyApiKey(env, bearer);
  if (apiUser) return { user: apiUser, lockedProjectId: null };
  const oauth = await identifyMcpOAuthToken(env, bearer);
  if (oauth) return { user: oauth.user, lockedProjectId: null };
  return null;
}

export async function handleProjectActionRulesRoute(request: Request, env: Env, path: string): Promise<Response | null> {
  const matched = path.match(ACTION_RULES_PATH);
  if (!matched) return null;
  // Flag off: the route does not exist.
  if (!rulesEnabled(env)) return json({ error: 'Not found' }, 404);
  const method = request.method;
  if (method !== 'GET' && method !== 'PUT') return json({ error: 'Method not allowed' }, 405);
  const bearer = bearerFromAuthorization(request.headers.get('authorization'));

  if (method === 'PUT' && looksLikeAgentToken(bearer)) {
    return json(
      { ok: false, error: 'Rules can only be changed by the signed-in account owner.', code: 'RULES_OWNER_ONLY' },
      403,
    );
  }

  const projectId = decodeProjectId(matched[1] || '');
  if (!projectId) return notFound();

  let user: HostedIdentity;
  if (method === 'GET' && looksLikeAgentToken(bearer)) {
    const tokenIdentity = await identifyReadToken(env, bearer as string);
    if (!tokenIdentity) {
      return json({ ok: false, error: 'Unauthorized', code: 'AUTH_REQUIRED' }, 401);
    }
    const denied = await requireMcpAccess(env, tokenIdentity.user);
    if (denied) return denied;
    // A habitat token reads only the project it is locked to.
    if (tokenIdentity.lockedProjectId && tokenIdentity.lockedProjectId !== projectId) return notFound();
    user = tokenIdentity.user;
  } else {
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401);
    }
    user = who.user;
  }

  const opened = await openProject(env, user, projectId, method === 'PUT');
  if (!opened.ok) return json({ ok: false, error: opened.error }, opened.status);

  if (method === 'GET') {
    const { rules, readFailed } = await readProjectRules(env, projectId);
    if (readFailed) {
      return json({ ok: false, error: 'Rules are not available yet.', code: 'RULES_UNAVAILABLE' }, 503);
    }
    return json({ ok: true, projectId, rules });
  }

  const body = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  const raw = body.value;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return json({ ok: false, error: 'JSON object required.', code: 'BAD_BODY' }, 400);
  }
  const { type, mode } = raw as Record<string, unknown>;
  const written = await writeProjectRule(env, { projectId, type, mode, updatedBy: user.id });
  if (!written.ok) return json({ ok: false, error: written.error, code: written.code }, written.status);

  await recordAuditLogBestEffort(env, {
    org_id: auditOrgIdFor(opened.accountId),
    actor_id: user.id,
    action: 'project_action_rule_change',
    target_id: projectId,
    details: { actionType: written.type, from: written.previous, to: written.mode },
  });
  const { rules } = await readProjectRules(env, projectId);
  return json({ ok: true, projectId, rules, changed: { type: written.type, from: written.previous, to: written.mode } });
}
