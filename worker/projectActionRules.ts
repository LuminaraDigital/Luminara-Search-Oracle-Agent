/**
 * Per-project approval rules (Track TM3, behind ORBIT_RULES). One row per project and action type
 * in project_action_rules (migration 0073). Rules only tighten: publish, spend, send and delete
 * cannot be Allow, checked on write (here) and again on read (effectiveMode), so a bad row can
 * never open anything. A read that fails gives the defaults, which are Ask for those four.
 */
import type { Env } from './env';
import {
  ACTION_TYPES,
  DEFAULT_RULE_MODES,
  effectiveMode,
  isActionType,
  isRuleMode,
  modeIsAllowed,
  type ActionType,
  type RuleMode,
} from '../services/orbit/actionRules';
import { flagEnabled } from './preprodFlags';

export type ProjectRules = Record<ActionType, RuleMode>;

export function rulesEnabled(env: Pick<Env, 'ORBIT_RULES'>): boolean {
  return flagEnabled(env.ORBIT_RULES);
}

/** What applies when nothing could be read: the defaults, which are Ask for the four risky types. */
export function defaultRules(): ProjectRules {
  return { ...DEFAULT_RULE_MODES };
}

/** Effective modes for every type from raw rows. A row with an unknown type or a forbidden mode is ignored or tightened. */
export function rulesFromRows(rows: ReadonlyArray<{ action_type: unknown; mode: unknown }>): ProjectRules {
  const out = defaultRules();
  for (const row of rows) {
    if (!isActionType(row.action_type)) continue;
    out[row.action_type] = effectiveMode(row.action_type, row.mode);
  }
  return out;
}

/** The stored rules for a project, or null when the table or database could not be read. */
async function readRows(
  env: Pick<Env, 'DB'>,
  projectId: string,
): Promise<Array<{ action_type: unknown; mode: unknown }> | null> {
  if (!env.DB) return null;
  try {
    const res = await env.DB.prepare('SELECT action_type, mode FROM project_action_rules WHERE project_id = ?')
      .bind(projectId)
      .all<{ action_type: unknown; mode: unknown }>();
    return res.results ?? [];
  } catch {
    return null;
  }
}

/**
 * The effective rules for a project. `readFailed` is true when the table or database could not be
 * read; the rules are then the defaults, so the four risky types still ask and nothing opens.
 */
export async function readProjectRules(
  env: Pick<Env, 'DB'>,
  projectId: string,
): Promise<{ rules: ProjectRules; readFailed: boolean }> {
  const rows = await readRows(env, projectId);
  if (rows === null) return { rules: defaultRules(), readFailed: true };
  return { rules: rulesFromRows(rows), readFailed: false };
}

/** The mode for one tool call. With no project the defaults apply. */
export async function ruleModeForCall(
  env: Pick<Env, 'DB'>,
  projectId: string | null,
  type: ActionType,
): Promise<RuleMode> {
  if (!projectId) return DEFAULT_RULE_MODES[type];
  const { rules } = await readProjectRules(env, projectId);
  return rules[type];
}

export type RuleWrite =
  | { ok: true; type: ActionType; previous: RuleMode; mode: RuleMode }
  | { ok: false; status: number; error: string; code: string };

/**
 * Saves one rule. Refuses an unknown type or mode, and Allow for publish, spend, send and delete.
 * `previous` is the mode that applied before the write, for the audit entry.
 */
export async function writeProjectRule(
  env: Pick<Env, 'DB'>,
  params: { projectId: string; type: unknown; mode: unknown; updatedBy: string },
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
  if (!env.DB) return { ok: false, status: 503, error: 'Database unavailable', code: 'UNAVAILABLE' };
  const type = params.type;
  const mode = params.mode;
  let previous: RuleMode;
  try {
    const row = await env.DB.prepare('SELECT mode FROM project_action_rules WHERE project_id = ? AND action_type = ?')
      .bind(params.projectId, type)
      .first<{ mode: unknown }>();
    previous = effectiveMode(type, row?.mode);
    await env.DB.prepare(
      `INSERT INTO project_action_rules (project_id, action_type, mode, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(project_id, action_type) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
      .bind(params.projectId, type, mode, Date.now(), params.updatedBy)
      .run();
  } catch {
    return { ok: false, status: 503, error: 'Rules are not available yet.', code: 'UNAVAILABLE' };
  }
  return { ok: true, type, previous, mode };
}
