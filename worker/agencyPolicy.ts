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
