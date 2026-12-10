/**
 * GET /api/activity?project=<id>&limit=<n>: Orbit Home's cards (Track TM, plan 7.2). Read-only,
 * built from rows that already exist, behind ORBIT_ACTIVITY. At most six queries per request,
 * each filtered by the signed-in account; the card building is in orbitActivityFeed.ts.
 */
import type { Env } from './env';
import { approvalConsequence, governanceFor } from './mcpGovernance';
import { flagEnabled } from './preprodFlags';
import { getProject } from './projectService';
import { billingId, identify, json } from './workerUtils';
import {
  ACTIVITY_MAX_SUGGESTIONS,
  buildActivityCards,
  clampLimit,
  isoWeekKey,
  type ApprovalRow,
  type ActivityResponse,
  type AuditRunRow,
  type DecisionRow,
  type PreparedAssetRow,
} from './orbitActivityFeed';

/** Project ids are `proj_` plus hex today; any id of this shape is looked up, anything else is rejected. */
const PROJECT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const NO_STORE = { 'cache-control': 'private, no-store' };

export type ActivityScope = { accountId: string; projectId: string | null; domains: [string, string] | null };

function approvalsQuery(scope: ActivityScope, now: number, limit: number): { sql: string; params: unknown[] } {
  const byProject = scope.projectId ? ' AND r.project_id = ?' : '';
  return {
    sql: `SELECT r.id, r.tool_name, r.status, r.expires_at, r.created_at, p.domain AS domain
          FROM mcp_action_requests r
          LEFT JOIN projects p ON p.id = r.project_id AND p.account_id = r.user_id
          WHERE r.user_id = ? AND r.kind = 'tool' AND r.status = 'pending' AND r.expires_at > ?${byProject}
          ORDER BY r.created_at DESC LIMIT ?`,
    params: [scope.accountId, now, ...(scope.projectId ? [scope.projectId] : []), limit],
  };
}

function runsQuery(scope: ActivityScope, statuses: string[], limit: number): { sql: string; params: unknown[] } {
  const marks = statuses.map(() => '?').join(', ');
  const byProject = scope.projectId && scope.domains ? ' AND (project_id = ? OR domain IN (?, ?))' : '';
  return {
    sql: `SELECT id, domain, status, created_at, updated_at, completed_at,
                 CASE WHEN json_valid(result_json) THEN json_extract(result_json, '$.measurementStatus') END AS measurement_status
          FROM audit_runs
          WHERE account_id = ? AND status IN (${marks})${byProject}
          ORDER BY created_at DESC LIMIT ?`,
    params: [scope.accountId, ...statuses, ...(byProject ? [scope.projectId, ...scope.domains!] : []), limit],
  };
}

function decisionsQuery(scope: ActivityScope, weekKey: string): { sql: string; params: unknown[] } {
  const byProject = scope.projectId && scope.domains ? ' AND (project_id = ? OR domain IN (?, ?))' : '';
  return {
    sql: `SELECT id, title, why_text, status, week_key, updated_at
          FROM weekly_decisions
          WHERE account_id = ? AND status = 'open' AND week_key = ?${byProject}
          ORDER BY updated_at DESC LIMIT ${ACTIVITY_MAX_SUGGESTIONS}`,
    params: [scope.accountId, weekKey, ...(byProject ? [scope.projectId, ...scope.domains!] : [])],
  };
}

/** prepared_assets has no domain: inside a project it is reached through its finding or its weekly decision, always in the account. */
function assetsQuery(scope: ActivityScope): { sql: string; params: unknown[] } {
  const scoped = scope.projectId && scope.domains;
  return {
    sql: `SELECT pa.id, pa.kind, pa.title, pa.status, pa.updated_at
          FROM prepared_assets pa${
            scoped
              ? `
          LEFT JOIN audit_findings f ON f.id = pa.finding_id AND f.account_id = pa.account_id
          LEFT JOIN weekly_decisions w ON w.id = pa.weekly_decision_id AND w.account_id = pa.account_id`
              : ''
          }
          WHERE pa.account_id = ? AND pa.status IN ('draft', 'ready')${
            scoped ? ' AND (f.domain IN (?, ?) OR w.domain IN (?, ?) OR w.project_id = ?)' : ''
          }
          ORDER BY pa.updated_at DESC LIMIT ${ACTIVITY_MAX_SUGGESTIONS}`,
    params: [scope.accountId, ...(scoped ? [...scope.domains!, ...scope.domains!, scope.projectId] : [])],
  };
}

async function rows<T>(db: D1Database, q: { sql: string; params: unknown[] }): Promise<T[]> {
  const res = await db.prepare(q.sql).bind(...q.params).all<T>();
  return res.results ?? [];
}

/**
 * The account's cards, newest first: at most five queries, every one filtered by `scope.accountId`.
 * Shared by GET /api/activity and the bot's /home, so both show the same rows.
 */
export async function readActivityCards(db: D1Database, scope: ActivityScope, limit: number, now = Date.now()): Promise<ActivityResponse> {
  const [approvals, runningRuns, finishedRuns, decisions, assets] = await Promise.all([
    rows<ApprovalRow>(db, approvalsQuery(scope, now, limit)),
    rows<AuditRunRow>(db, runsQuery(scope, ['running'], limit)),
    rows<AuditRunRow>(db, runsQuery(scope, ['completed', 'failed'], limit)),
    rows<DecisionRow>(db, decisionsQuery(scope, isoWeekKey(now))),
    rows<PreparedAssetRow>(db, assetsQuery(scope)),
  ]);

  return buildActivityCards({
    now,
    limit,
    approvals,
    runningRuns,
    finishedRuns,
    decisions,
    assets,
    toolInfo: (toolName) => ({ risk: governanceFor(toolName).risk, consequence: approvalConsequence(toolName) }),
  });
}

function fail(status: number, error: string, code: string) {
  return json({ ok: false, error, code }, status, NO_STORE);
}

/** Null when the path is not this route or the flag is off, so the Worker answers like an unknown route. */
export async function handleActivityRoute(request: Request, env: Env, path: string): Promise<Response | null> {
  if (path !== '/activity' || !flagEnabled(env.ORBIT_ACTIVITY)) return null;
  if (request.method !== 'GET') return fail(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');

  const who = await identify(request, env);
  if (who.error || !who.user) return fail(401, who.error || 'Unauthorized', 'AUTH_REQUIRED');
  if (!env.DB) return fail(503, 'Database unavailable', 'NO_DB');
  const accountId = billingId(who.user);

  const params = new URL(request.url).searchParams;
  const limit = clampLimit(params.get('limit'));
  const rawProject = params.get('project');
  let scope: ActivityScope = { accountId, projectId: null, domains: null };
  if (rawProject !== null) {
    if (!PROJECT_ID_RE.test(rawProject)) {
      return fail(400, 'project must be a project id (letters, digits, - and _, up to 64 characters)', 'BAD_REQUEST');
    }
    // Another account's project answers exactly like a missing one.
    const project = await getProject(env, accountId, rawProject);
    if (!project) return fail(404, 'Project not found', 'PROJECT_NOT_FOUND');
    const bare = project.domain.toLowerCase().replace(/^www\./, '');
    scope = { accountId, projectId: project.id, domains: [bare, `www.${bare}`] };
  }

  const body = await readActivityCards(env.DB, scope, limit);
  return json(body, 200, NO_STORE);
}
