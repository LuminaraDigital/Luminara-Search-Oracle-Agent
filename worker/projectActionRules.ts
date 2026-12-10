/**
 * Per-project approval rules (Track TM3, behind ORBIT_RULES). One row per project and action type
 * in project_action_rules (migration 0073). Rules only tighten: publish, spend, send and delete
 * cannot be Allow, checked on write (here) and again on read (effectiveMode), so a bad row can
 * never open anything. A read that fails returns null and the caller refuses the call.
 */
import type { Env } from './env';
import {
  ACTION_TYPES,
  DEFAULT_RULE_MODES,
  effectiveMode,
  isActionType,
  isRuleMode,
  modeIsAllowed,
  modesFromEntries,
  stricterMode,
  type ActionType,
  type RuleMap,
  type RuleMode,
} from '../services/orbit/actionRules';
import { flagEnabled } from './preprodFlags';
import { prepareAuditInsert } from './auditLog';
import type { UserStoreEnv } from './userStore';

export function rulesEnabled(env: Pick<Env, 'ORBIT_RULES'>): boolean {
  return flagEnabled(env.ORBIT_RULES);
}

/** The effective rules for a project, or null when the table or database could not be read. */
export async function readProjectRules(env: Pick<Env, 'DB'>, projectId: string): Promise<RuleMap | null> {
  if (!env.DB) return null;
  try {
    const res = await env.DB.prepare('SELECT action_type, mode FROM project_action_rules WHERE project_id = ?')
      .bind(projectId)
      .all<{ action_type: unknown; mode: unknown }>();
    return modesFromEntries((res.results ?? []).map((row) => [row.action_type, row.mode] as const));
  } catch {
    return null;
  }
}

/**
 * The strictest mode stored for a type across one account's own projects, for a call that names
 * no project (an account-wide action). With no rows the default applies. Null when the rules
 * cannot be read (no database, a missing table, a D1 error): the caller then refuses the call
 * instead of guessing. One bounded query, scoped to the account.
 */
export async function strictestAccountMode(
  env: Pick<Env, 'DB'>,
  accountId: string,
  type: ActionType,
): Promise<RuleMode | null> {
  let mode: RuleMode = DEFAULT_RULE_MODES[type];
  if (!env.DB) return null;
  try {
    const res = await env.DB.prepare(
      `SELECT DISTINCT r.mode AS mode FROM project_action_rules r
       JOIN projects p ON p.id = r.project_id
       WHERE p.account_id = ? AND r.action_type = ? LIMIT 8`,
    )
      .bind(accountId, type)
      .all<{ mode: unknown }>();
    for (const row of res.results ?? []) mode = stricterMode(mode, effectiveMode(type, row.mode));
  } catch {
    return null;
  }
  return mode;
}

/**
 * The mode for one tool call: the named project's rule, else (no project) the strictest rule across
 * the account's projects. Null when the rules could not be read: the call is refused with a retryable error.
 */
export async function ruleModeForCall(
  env: Pick<Env, 'DB'>,
  projectId: string | null,
  type: ActionType,
  accountId: string,
): Promise<RuleMode | null> {
  if (projectId) {
    return (await readProjectRules(env, projectId))?.[type] ?? null;
  }
  return strictestAccountMode(env, accountId, type);
}

type RuleWrite =
  | { ok: true; type: ActionType; previous: RuleMode; mode: RuleMode; changed: boolean }
  | { ok: false; status: number; error: string; code: string };

const AUDIT_ATTEMPTS = 12;

/**
 * Saves one rule and its audit entry in one D1 batch, so a change can never land unlogged: the rule
 * is written only if the audit row it belongs to was written, and a moved audit chain head means
 * both are retried. Refuses an unknown type or mode, and Allow for publish, spend, send and delete.
 * A write that leaves the effective mode as it was changes nothing and logs nothing (`changed: false`).
 * `previous` is the mode that applied before the write.
 */
export async function writeProjectRule(
  env: Pick<Env, 'DB'> & UserStoreEnv,
  params: { projectId: string; type: unknown; mode: unknown; updatedBy: string; audit: { orgId: string; actorId: string } },
): Promise<RuleWrite> {
  if (!isActionType(params.type)) {
    return { ok: false, status: 400, error: `type must be one of ${ACTION_TYPES.join(', ')}.`, code: 'BAD_RULE_TYPE' };
  }
  if (!isRuleMode(params.mode)) {
    return { ok: false, status: 400, error: 'mode must be allow, ask or block.', code: 'BAD_RULE_MODE' };
  }
  if (!modeIsAllowed(params.type, params.mode)) {
    return {
      ok: false,
      status: 400,
      error: `${params.type} can be set to ask or block, not allow.`,
      code: 'RULE_CANNOT_ALLOW',
    };
  }
  const db = env.DB;
  if (!db) return { ok: false, status: 503, error: 'Database unavailable', code: 'UNAVAILABLE' };
  const type = params.type;
  const mode = params.mode;
  try {
    for (let attempt = 0; attempt < AUDIT_ATTEMPTS; attempt++) {
      if (attempt > 0) await new Promise<void>((done) => setTimeout(done, Math.floor(Math.random() * 10 * (attempt + 1))));
      // Read inside the loop so the logged "from" is what the batch replaces, not what was there before a retry.
      const row = await db.prepare('SELECT mode FROM project_action_rules WHERE project_id = ? AND action_type = ?')
        .bind(params.projectId, type)
        .first<{ mode: unknown }>();
      const previous = effectiveMode(type, row?.mode);
      if (previous === mode) return { ok: true, type, previous, mode, changed: false };
      const audit = await prepareAuditInsert(env, {
        org_id: params.audit.orgId,
        actor_id: params.audit.actorId,
        action: 'project_action_rule_change',
        target_id: params.projectId,
        details: { actionType: type, from: previous, to: mode },
      });
      if (!audit) return { ok: false, status: 503, error: 'Database unavailable', code: 'UNAVAILABLE' };
      const results = await db.batch([
        audit.statement,
        db.prepare(
          `INSERT INTO project_action_rules (project_id, action_type, mode, updated_at, updated_by)
           SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM org_audit_logs WHERE id = ?)
           ON CONFLICT(project_id, action_type) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        ).bind(params.projectId, type, mode, Date.now(), params.updatedBy, audit.entry.id),
      ]);
      if (Number(results[1]?.meta?.changes ?? 0) > 0) return { ok: true, type, previous, mode, changed: true };
    }
    return { ok: false, status: 503, error: 'The change could not be recorded. Try again.', code: 'AUDIT_BUSY' };
  } catch {
    return { ok: false, status: 503, error: 'Rules are not available yet.', code: 'UNAVAILABLE' };
  }
}
