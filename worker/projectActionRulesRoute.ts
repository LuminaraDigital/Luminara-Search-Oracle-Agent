/**
 * GET and PUT /api/projects/:id/action-rules (Track TM3, behind ORBIT_RULES).
 *
 * GET: the signed-in owner (or a workspace member who can open the project), or an agent token
 * (API key, MCP OAuth token, Agent Habitat token) with read access to that project. Read only.
 * PUT: the signed-in owner of the project's account only (not workspace staff). No MCP, API key or
 * habitat token can ever write a rule, so an agent cannot loosen the rules that bind it. A change and
 * its audit entry commit together; a refused write is logged as project_action_rule_denied.
 * Another account's project answers exactly like a missing one.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { billingId, identify, json } from './workerUtils';
import { bearerFromAuthorization } from './firebaseAuth';
import { resolveMcpUser } from './apiAccess';
import { enforceDualRateLimit } from './securityHardening';
import { openProject } from './tenantGate';
import { MAX_SMALL_BODY_BYTES, readBody } from './security';
import { auditOrgIdFor, recordAuditLogBestEffort } from './auditLog';
import { readProjectRules, rulesEnabled, writeProjectRule } from './projectActionRules';
import { defaultRuleMap } from '../services/orbit/actionRules';

const ACTION_RULES_PATH = /^\/projects\/([^/]+)\/action-rules$/;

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

/** Best-effort record of a refused write. Never says anything about the rules themselves. */
async function logDenied(env: Env, user: HostedIdentity, accountId: string, projectId: string, details: Record<string, unknown>) {
  // At most one entry per actor, project and reason per minute; later attempts still get their refusal but write nothing.
  const gate = await enforceDualRateLimit(env, {
    action: 'rule_denied_log',
    accountId: null,
    ip: `${user.id}:${projectId}:${String(details.reason)}`,
    limitPerKey: 1,
    windowSec: 60,
  });
  if (!gate.ok) return;
  await recordAuditLogBestEffort(env, {
    org_id: auditOrgIdFor(accountId),
    actor_id: user.id,
    action: 'project_action_rule_denied',
    target_id: projectId,
    details,
  });
}

export async function handleProjectActionRulesRoute(request: Request, env: Env, path: string): Promise<Response | null> {
  const matched = path.match(ACTION_RULES_PATH);
  if (!matched) return null;
  // Flag off: the route does not exist, so the request falls through to exactly what it did before.
  if (!rulesEnabled(env)) return null;
  const method = request.method;
  if (method !== 'GET' && method !== 'PUT') return json({ error: 'Method not allowed' }, 405);
  const bearer = bearerFromAuthorization(request.headers.get('authorization'));
  const projectId = decodeProjectId(matched[1] || '');

  if (method === 'PUT' && looksLikeAgentToken(bearer)) {
    // Say who tried, when the token is real, and refuse either way.
    const resolved = await resolveMcpUser(request, env);
    if (!('response' in resolved) && projectId) {
      await logDenied(env, resolved.user, billingId(resolved.user), projectId, {
        reason: 'token_cannot_write',
        credential: resolved.credential.kind,
      });
    }
    return json(
      { ok: false, error: 'Rules can only be changed by the signed-in account owner.', code: 'RULES_OWNER_ONLY' },
      403,
    );
  }

  if (!projectId) return notFound();

  let user: HostedIdentity;
  let lockedProjectId: string | null = null;
  if (method === 'GET' && looksLikeAgentToken(bearer)) {
    // The same token resolution the /mcp endpoint uses: audience check, plan check, abuse logging.
    const resolved = await resolveMcpUser(request, env);
    if ('response' in resolved) return resolved.response;
    user = resolved.user;
    // A habitat token reads only the project it is locked to.
    lockedProjectId = resolved.credential.projectId ?? null;
  } else {
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401);
    }
    user = who.user;
  }
  if (lockedProjectId && lockedProjectId !== projectId) return notFound();

  const opened = await openProject(env, user, projectId, method === 'PUT');
  if (!opened.ok) return json({ ok: false, error: opened.error }, opened.status);

  if (method === 'GET') {
    const rules = await readProjectRules(env, projectId);
    if (!rules) {
      return json({ ok: false, error: 'Rules are not available yet.', code: 'RULES_UNAVAILABLE' }, 503);
    }
    return json({ ok: true, projectId, rules });
  }

  // Only the account that owns the project writes its rules; workspace staff and client logins read.
  if (billingId(user) !== opened.project.accountId) {
    await logDenied(env, user, opened.accountId, projectId, { reason: 'not_account_owner' });
    return json(
      { ok: false, error: 'Only the account owner can change rules.', code: 'RULES_OWNER_ONLY' },
      403,
    );
  }

  const body = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  const raw = body.value;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return json({ ok: false, error: 'JSON object required.', code: 'BAD_BODY' }, 400);
  }
  const { type, mode } = raw as Record<string, unknown>;
  const written = await writeProjectRule(env, {
    projectId,
    type,
    mode,
    updatedBy: user.id,
    audit: { orgId: auditOrgIdFor(opened.accountId), actorId: user.id },
  });
  if (!written.ok) {
    if (written.code === 'RULE_CANNOT_ALLOW') {
      await logDenied(env, user, opened.accountId, projectId, { reason: 'allow_not_permitted', actionType: type, attempted: mode });
    }
    return json({ ok: false, error: written.error, code: written.code }, written.status);
  }
  const rules = await readProjectRules(env, projectId);
  return json({ ok: true, projectId, rules: rules ?? { ...defaultRuleMap(), [written.type]: written.mode }, changed: { type: written.type, from: written.previous, to: written.mode } });
}
