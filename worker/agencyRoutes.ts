/**
 * HTTP routes for Track MK-4 agency approvals. Every route here needs a signed-in web or Mini App
 * session (identify() in worker/index.ts). None accepts an API key or an MCP token.
 *
 *   GET  /agency/portfolio                      one list across the clients this person may see
 *   GET  /agency/approvals?projectId=           pending publish requests and who has signed off
 *   POST /agency/approvals/:id/decide           { projectId, decision: approve|reject, bodyHash, note? }
 *   POST /agency/policy                         owner only: { clientId, mode: staff|client|both }
 *   POST /agency/approvers                      owner only: { email, allowed } for a client login
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { billingId, json } from './workerUtils';
import { MAX_SMALL_BODY_BYTES, readBody } from './security';
import { auditOrgIdFor, recordAuditLogBestEffort } from './auditLog';
import { agencyEnabled } from './agencyPolicy';
import {
  decideAgencyApproval,
  listPendingApprovals,
  portfolioFor,
  setApprovalPolicy,
  setClientApprover,
} from './agencyService';
import type { PublishDeps } from './publishService';

export function isAgencyPath(path: string): boolean {
  return path === '/agency' || path.startsWith('/agency/');
}

const str = (value: unknown, max = 500): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

function failure(f: { status: number; code: string; error: string; reasons?: string[] }): Response {
  return json({ ok: false, code: f.code, error: f.error, ...(f.reasons ? { reasons: f.reasons } : {}) }, f.status);
}

async function bodyOf(request: Request): Promise<Record<string, unknown> | Response> {
  const body = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  return body.value && typeof body.value === 'object' ? (body.value as Record<string, unknown>) : {};
}

export async function handleAgencyRoute(
  request: Request,
  env: Env,
  user: HostedIdentity,
  path: string,
  deps: PublishDeps = {},
): Promise<Response | null> {
  if (!isAgencyPath(path)) return null;
  const method = request.method;
  const audit = (accountId: string, action: string, targetId: string, details: Record<string, unknown> = {}) =>
    recordAuditLogBestEffort(env, { org_id: auditOrgIdFor(accountId), actor_id: user.id, action, target_id: targetId, details });

  if (path === '/agency/portfolio' && method === 'GET') {
    // The flag off is a plain "not enabled" so the screen renders nothing.
    if (!agencyEnabled(env)) return json({ ok: true, enabled: false, clients: [] });
    const result = await portfolioFor(env, user);
    if (!result.ok) return failure(result);
    return json({ ok: true, enabled: true, clients: result.clients });
  }

  if (path === '/agency/approvals' && method === 'GET') {
    if (!agencyEnabled(env)) return json({ ok: true, enabled: false, pending: [] });
    const result = await listPendingApprovals(env, user, str(new URL(request.url).searchParams.get('projectId'), 80));
    if (!result.ok) return failure(result);
    return json({ ok: true, enabled: true, yourStep: result.yourStep, mode: result.mode, pending: result.pending });
  }

  const decideMatch = path.match(/^\/agency\/approvals\/([^/]+)\/decide$/);
  if (decideMatch && method === 'POST') {
    const body = await bodyOf(request);
    if (body instanceof Response) return body;
    const decision = body.decision === 'approve' || body.decision === 'reject' ? body.decision : null;
    if (!decision) return json({ ok: false, error: 'decision must be approve or reject' }, 400);
    const projectId = str(body.projectId, 80);
    const result = await decideAgencyApproval(env, deps, {
      user,
      projectId,
      requestId: decideMatch[1]!,
      decision,
      seenBodyHash: str(body.bodyHash, 100),
      note: str(body.note, 500),
    });
    if (!result.ok) return failure(result);
    await audit(result.accountId, `agency_${result.status}`, decideMatch[1]!, { project_id: projectId });
    return json({ ok: true, status: result.status, ...(result.waitingFor ? { waitingFor: result.waitingFor } : {}) });
  }

  if (path === '/agency/policy' && method === 'POST') {
    const body = await bodyOf(request);
    if (body instanceof Response) return body;
    const result = await setApprovalPolicy(env, user, { clientId: str(body.clientId, 80), mode: str(body.mode, 20) });
    if (!result.ok) return failure(result);
    await audit(billingId(user), 'agency_policy_change', str(body.clientId, 80), { mode: result.mode });
    return json({ ok: true, mode: result.mode });
  }

  if (path === '/agency/approvers' && method === 'POST') {
    const body = await bodyOf(request);
    if (body instanceof Response) return body;
    const result = await setClientApprover(env, user, { email: str(body.email, 200), allowed: body.allowed === true });
    if (!result.ok) return failure(result);
    await audit(billingId(user), 'agency_client_approver_change', billingId(user), { allowed: body.allowed === true });
    return json({ ok: true });
  }

  return json({ ok: false, error: 'Not found' }, 404);
}
