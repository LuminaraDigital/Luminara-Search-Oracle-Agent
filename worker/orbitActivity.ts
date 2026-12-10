/**
 * GET /api/activity?project=<id>&limit=<n>: Orbit Home's cards (Track TM, plan 7.2). Read-only,
 * built from rows that already exist, behind ORBIT_ACTIVITY. At most six queries per request,
 * each filtered by the signed-in account; the card building is in orbitActivityFeed.ts.
 */
import type { Env } from './env';
import { governanceFor } from './mcpGovernance';
import { flagEnabled } from './preprodFlags';
import { getProject } from './projectService';
import { clientIp } from './security';
import { enforceDualRateLimit } from './securityHardening';
import { billingId, identify, json } from './workerUtils';
import { isoWeekKey } from '../services/referrals/rules';
import {
  ACTIVITY_MAX_SUGGESTIONS,
  RUNNING_FRESH_MS,
  buildActivityCards,
  clampLimit,
  type ApprovalRow,
  type ActivityResponse,
  type AuditRunRow,
  type DecisionRow,
  type PreparedAssetRow,
} from './orbitActivityFeed';

/** Project ids are `proj_` plus hex today; any id of this shape is looked up, anything else is rejected. */
const PROJECT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const NO_STORE = { 'cache-control': 'private, no-store' };

/** A project the caller owns. `domains` is the bare host and its www form, used only for rows that name no project. */
export type ActivityScope = { accountId: string; project: { id: string; domains: [string, string] } | null };
type Query = { sql: string; params: unknown[] };

/**
 * Rows match a project by project_id. Only a row whose project_id IS NULL falls back to the domain,
 * so two projects on one domain in one account do not see each other's rows.
 */
const MATCH_PROJECT = (idCol: string, domainCol: string) => `(${idCol} = ? OR (${idCol} IS NULL AND ${domainCol} IN (?, ?)))`;

function approvalsQuery(scope: ActivityScope, now: number, limit: number): Query {
  return {
    sql: `SELECT r.id, r.tool_name, r.status, r.expires_at, r.created_at, p.domain AS domain
          FROM mcp_action_requests r
          LEFT JOIN projects p ON p.id = r.project_id AND p.account_id = r.user_id
          WHERE r.user_id = ? AND r.kind = 'tool' AND r.status = 'pending' AND r.expires_at > ?${scope.project ? ' AND r.project_id = ?' : ''}
          ORDER BY r.created_at DESC LIMIT ?`,
    params: [scope.accountId, now, ...(scope.project ? [scope.project.id] : []), limit],
  };
}

/** `freshSince` set: only runs touched since then (the running query). Unset: any run with one of the statuses. */
function runsQuery(scope: ActivityScope, statuses: string[], limit: number, freshSince?: number): Query {
  const marks = statuses.map(() => '?').join(', ');
  return {
    sql: `SELECT id, domain, status, created_at, updated_at, completed_at,
                 CASE WHEN json_valid(result_json) THEN json_extract(result_json, '$.measurementStatus') END AS measurement_status
          FROM audit_runs
          WHERE account_id = ? AND status IN (${marks})${freshSince === undefined ? '' : ' AND COALESCE(updated_at, created_at) > ?'}${
            scope.project ? ` AND ${MATCH_PROJECT('project_id', 'domain')}` : ''
          }
          ORDER BY created_at DESC LIMIT ?`,
    params: [
      scope.accountId,
      ...statuses,
      ...(freshSince === undefined ? [] : [freshSince]),
      ...(scope.project ? [scope.project.id, ...scope.project.domains] : []),
      limit,
    ],
  };
}

function decisionsQuery(scope: ActivityScope, weekKey: string): Query {
  return {
    sql: `SELECT id, title, why_text, status, week_key, updated_at
          FROM weekly_decisions
          WHERE account_id = ? AND status = 'open' AND week_key = ?${scope.project ? ` AND ${MATCH_PROJECT('project_id', 'domain')}` : ''}
          ORDER BY updated_at DESC LIMIT ${ACTIVITY_MAX_SUGGESTIONS}`,
    params: [scope.accountId, weekKey, ...(scope.project ? [scope.project.id, ...scope.project.domains] : [])],
  };
}

/**
 * prepared_assets has no project: inside a project it is reached through its weekly decision, or, with none,
 * through its finding's audit run. Only a link with no project_id falls back to the domain. Always inside the account.
 */
function assetsQuery(scope: ActivityScope): Query {
  const p = scope.project;
  return {
    sql: `SELECT pa.id, pa.kind, pa.title, pa.status, pa.updated_at
          FROM prepared_assets pa${
            p
              ? `
          LEFT JOIN weekly_decisions w ON w.id = pa.weekly_decision_id AND w.account_id = pa.account_id
          LEFT JOIN audit_findings f ON f.id = pa.finding_id AND f.account_id = pa.account_id
          LEFT JOIN audit_runs ar ON ar.id = f.audit_run_id AND ar.account_id = pa.account_id`
              : ''
          }
          WHERE pa.account_id = ? AND pa.status IN ('draft', 'ready')${
            p
              ? ` AND (${MATCH_PROJECT('w.project_id', 'w.domain')}
                  OR (pa.weekly_decision_id IS NULL AND ${MATCH_PROJECT('ar.project_id', 'f.domain')}))`
              : ''
          }
          ORDER BY pa.updated_at DESC LIMIT ${ACTIVITY_MAX_SUGGESTIONS}`,
    params: [scope.accountId, ...(p ? [p.id, ...p.domains, p.id, ...p.domains] : [])],
  };
}

async function rows<T>(db: D1Database, q: Query): Promise<T[]> {
  const res = await db.prepare(q.sql).bind(...q.params).all<T>();
  return res.results ?? [];
}

/** One failing source must not fail the feed: it counts as empty and only its table name is logged. */
async function settled<T>(table: string, work: Promise<T[]>): Promise<T[]> {
  try {
    return await work;
  } catch {
    console.warn(JSON.stringify({ event: 'orbit_activity_source_failed', table }));
    return [];
  }
}

/**
 * The account's cards, newest first: at most five queries, every one filtered by `scope.accountId`.
 * Shared by GET /api/activity and the bot's /home, so both show the same rows. It does no rate limiting:
 * each caller applies the per-account limit once.
 */
export async function readActivityCards(db: D1Database, scope: ActivityScope, limit: number, now = Date.now()): Promise<ActivityResponse> {
  const [approvals, runningRuns, finishedRuns, decisions, assets] = await Promise.all([
    settled('mcp_action_requests', rows<ApprovalRow>(db, approvalsQuery(scope, now, limit))),
    settled('audit_runs', rows<AuditRunRow>(db, runsQuery(scope, ['running'], limit, now - RUNNING_FRESH_MS))),
    settled('audit_runs', rows<AuditRunRow>(db, runsQuery(scope, ['completed', 'failed'], limit))),
    settled('weekly_decisions', rows<DecisionRow>(db, decisionsQuery(scope, isoWeekKey(new Date(now))))),
    settled('prepared_assets', rows<PreparedAssetRow>(db, assetsQuery(scope))),
  ]);

  return buildActivityCards({
    now,
    limit,
    approvals,
    runningRuns,
    finishedRuns,
    decisions,
    assets,
    toolInfo: (toolName) => ({ risk: governanceFor(toolName).risk }),
  });
}

function fail(status: number, error: string, code: string) {
  return json({ ok: false, error, code }, status, NO_STORE);
}

/** Null when the path is not this route or the flag is off, so the Worker answers like an unknown route. */
export async function handleActivityRoute(request: Request, env: Env, path: string): Promise<Response | null> {
  if (path !== '/activity' || !flagEnabled(env.ORBIT_ACTIVITY)) return null;
  if (request.method !== 'GET') return fail(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');

  // Deliberately not in PROTECTED_API_ROUTES: that guard answers 401 before the flag is read, and a flag that is off must be a plain 404.
  const who = await identify(request, env);
  if (who.error || !who.user) return fail(401, who.error || 'Unauthorized', 'AUTH_REQUIRED');
  const accountId = billingId(who.user);
  const dual = await enforceDualRateLimit(env, { action: 'orbit_activity', accountId, ip: clientIp(request), limitPerKey: 60, windowSec: 60 });
  if (!dual.ok) return dual.response;
  if (!env.DB) return fail(503, 'Database unavailable', 'NO_DB');

  const params = new URL(request.url).searchParams;
  const limit = clampLimit(params.get('limit'));
  const rawProject = params.get('project');
  let scope: ActivityScope = { accountId, project: null };
  if (rawProject !== null) {
    if (!PROJECT_ID_RE.test(rawProject)) {
      return fail(400, 'project must be a project id (letters, digits, - and _, up to 64 characters)', 'BAD_REQUEST');
    }
    // The caller's own projects only. Another account's project answers exactly like a missing one.
    const project = await getProject(env, accountId, rawProject);
    if (!project) return fail(404, 'Project not found', 'PROJECT_NOT_FOUND');
    const bare = project.domain.toLowerCase().replace(/^www\./, '');
    scope = { accountId, project: { id: project.id, domains: [bare, `www.${bare}`] } };
  }

  const body = await readActivityCards(env.DB, scope, limit);
  return json(body, 200, NO_STORE);
}
