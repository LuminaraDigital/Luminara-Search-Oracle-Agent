/**
 * Track MK-4: who has to approve a publish for one client.
 *
 * Kept apart from agencyService.ts so publishService.ts can ask "does this client need a different
 * sign-off?" without importing the service that imports it back.
 *
 *   staff   the account owner, or staff the owner allowed (MK-3 behaviour, and the default)
 *   client  only the client's own approver
 *   both    staff first, then the client's approver; every edit voids both
 */
import type { Env } from './env';
import { flagEnabled } from './preprodFlags';

export type ApprovalMode = 'staff' | 'client' | 'both';
export type ApprovalStep = 'staff' | 'client';

export const APPROVAL_MODES: readonly ApprovalMode[] = ['staff', 'client', 'both'];

export function agencyEnabled(env: Env): boolean {
  return flagEnabled(env.MK_AGENCY_ENABLED);
}

export function requiredSteps(mode: ApprovalMode): ApprovalStep[] {
  return mode === 'staff' ? ['staff'] : mode === 'client' ? ['client'] : ['staff', 'client'];
}

function isNoTable(err: unknown): boolean {
  return /no such (?:table|column)/i.test(err instanceof Error ? err.message : String(err));
}

/**
 * The saved rule for the client that owns this project. It is read whatever the flag says: with the
 * flag off the agency routes refuse, so a rule that wants the client's sign-off leaves a request
 * unapprovable instead of letting staff approve alone. No workspace, no rule, or an unmigrated database
 * all mean `staff`, which is how MK-3 already behaves.
 */
export async function approvalModeFor(env: Env, accountId: string, projectId: string | null): Promise<ApprovalMode> {
  if (!env.DB || !projectId) return 'staff';
  try {
    const project = await env.DB.prepare(`SELECT client_id FROM projects WHERE id = ? AND account_id = ?`)
      .bind(projectId, accountId)
      .first<{ client_id: string | null }>();
    if (!project?.client_id) return 'staff';
    // Direct read: importing clientWorkspace here would pull the quota code into the browser type-check.
    const workspace = await env.DB.prepare(`SELECT id FROM client_workspaces WHERE account_id = ?`)
      .bind(accountId)
      .first<{ id: string }>();
    if (!workspace) return 'staff';
    const row = await env.DB.prepare(
      `SELECT mode FROM client_approval_policies WHERE workspace_id = ? AND client_id = ?`,
    )
      .bind(workspace.id, project.client_id)
      .first<{ mode: string }>();
    return row?.mode === 'client' || row?.mode === 'both' ? row.mode : 'staff';
  } catch (err) {
    if (isNoTable(err)) return 'staff';
    throw err;
  }
}

/**
 * Re-checked when a request is spent (MK-4). Under a client or both rule, every required step needs an
 * approved row for the live body hash from someone who is still allowed to give it. This catches a rule
 * changed, or an approver revoked, after the approval was given. Under `staff` nothing extra is needed.
 */
export async function signoffSatisfied(
  env: Env,
  p: { accountId: string; projectId: string; requestId: string; bodyHash: string },
): Promise<boolean> {
  const mode = await approvalModeFor(env, p.accountId, p.projectId);
  if (mode === 'staff') return true;
  const project = await env.DB!.prepare(`SELECT client_id FROM projects WHERE id = ? AND account_id = ?`)
    .bind(p.projectId, p.accountId)
    .first<{ client_id: string | null }>();
  const steps = await env.DB!.prepare(
    `SELECT step, decided_by FROM publish_approval_steps
     WHERE request_id = ? AND account_id = ? AND decision = 'approved' AND body_hash = ?`,
  )
    .bind(p.requestId, p.accountId, p.bodyHash)
    .all<{ step: string; decided_by: string }>();
  for (const step of requiredSteps(mode)) {
    const hit = (steps.results ?? []).find((s) => s.step === step);
    if (!hit) return false;
    const allowed =
      step === 'client'
        ? await env.DB!.prepare(
            `SELECT 1 AS ok FROM client_workspace_members m JOIN client_workspaces w ON w.id = m.workspace_id
             WHERE m.user_id = ? AND w.account_id = ? AND m.role = 'client_viewer' AND m.status = 'active'
               AND m.client_approver = 1 AND m.client_id = ? LIMIT 1`,
          )
            .bind(hit.decided_by, p.accountId, project?.client_id ?? '')
            .first()
        : await env.DB!.prepare(
            `SELECT 1 AS ok FROM client_workspace_members m JOIN client_workspaces w ON w.id = m.workspace_id
             WHERE m.user_id = ? AND w.account_id = ? AND m.status = 'active'
               AND (m.role = 'owner' OR (m.role = 'staff' AND m.publish_approver = 1)) LIMIT 1`,
          )
            .bind(hit.decided_by, p.accountId)
            .first();
    if (!allowed) return false;
  }
  return true;
}

/** Removes step approvals still waiting on a pending request for one client (all approvers, or one person). */
export async function voidPendingSteps(env: Env, accountId: string, clientId: string, decidedBy?: string): Promise<void> {
  await env.DB!.prepare(
    `DELETE FROM publish_approval_steps
     WHERE account_id = ? AND decision = 'approved'${decidedBy ? ' AND decided_by = ?' : ''}
       AND request_id IN (
         SELECT id FROM mcp_action_requests
         WHERE user_id = ? AND kind = 'publish' AND status = 'pending'
           AND project_id IN (SELECT id FROM projects WHERE account_id = ? AND client_id = ?))`,
  )
    .bind(...(decidedBy ? [accountId, decidedBy, accountId, accountId, clientId] : [accountId, accountId, accountId, clientId]))
    .run();
}
