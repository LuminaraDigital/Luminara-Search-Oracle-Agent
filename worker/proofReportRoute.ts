/**
 * Client proof report (MK-P). The WDL8 monthly report, assembled from rows already stored.
 *   GET  /projects/:id/proof-report?days=30      the report, plus markdown for the share link
 *   POST /projects/:id/proof-report/gsc          { siteUrl? } read Search Console now (needs GSC_READ_ENABLED)
 * The tenant gate runs first in worker/index.ts (accountForProjectPath), so a client-viewer only reaches
 * their own client's project and cannot POST. Nothing here calls a model.
 */
import type { Env } from './env';
import { json } from './workerUtils';
import { MAX_SMALL_BODY_BYTES, readBody } from './security';
import { getProject } from './projectService';
import { flagEnabled } from './preprodFlags';
import { reportBrandForAccount } from './reportBrand';
import { gscReadEnabled, listGscReadings, readGscTotals } from './gscSearchClient';
import {
  assembleProofReport,
  renderProofReportMarkdown,
  type FollowUpInput,
  type OutcomeInput,
  type ProofAsset,
  type ProofDecision,
} from '../services/reports/proofReport';

const DAY_MS = 86_400_000;
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

export function proofReportEnabled(env: { MK_PROOF_REPORT_ENABLED?: string }): boolean {
  return flagEnabled(env.MK_PROOF_REPORT_ENABLED);
}

function match(path: string): { projectId: string; section: 'report' | 'gsc' } | null {
  const found = path.match(/^\/projects\/([^/]+)\/proof-report(\/gsc)?$/);
  if (!found) return null;
  let projectId = '';
  try {
    projectId = decodeURIComponent(found[1] || '');
  } catch {
    return null;
  }
  if (!ID_RE.test(projectId)) return null;
  return { projectId, section: found[2] ? 'gsc' : 'report' };
}

type DecisionRow = { id: string; title: string; week_key: string; status: string; created_at: number };
type AssetRow = { id: string; weekly_decision_id: string | null; kind: string; title: string; status: string };
type OutcomeRow = {
  id: string; title: string; kind: string; metric: string; status: string;
  before_snapshot_id: string | null; after_snapshot_id: string | null;
  before_value: number | null; after_value: number | null; lift: number | null; data_label: string;
};
type FollowUpRow = {
  id: string; outcome_id: string; horizon_days: number; status: string; due_at: number;
  before_value: number | null; after_value: number | null; delta: number | null;
  baseline_snapshot_id: string | null; followup_snapshot_id: string | null;
  baseline_measured_at: number | null; measured_at: number | null; source_ref: string;
};

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

export async function buildProofReport(
  env: Env,
  args: { accountId: string; projectId: string; days: number; now?: number },
) {
  const db = env.DB!;
  const project = await getProject(env, args.accountId, args.projectId);
  if (!project) return null;
  const now = args.now ?? Date.now();
  const periodStart = now - args.days * DAY_MS;

  const decisionRes = await db.prepare(
    `SELECT id, title, week_key, status, created_at FROM weekly_decisions
     WHERE account_id = ? AND (project_id = ? OR (project_id IS NULL AND domain = ?))
       AND updated_at >= ? AND created_at <= ?
     ORDER BY created_at DESC LIMIT 20`,
  ).bind(args.accountId, project.id, project.domain, periodStart, now).all<DecisionRow>();
  const decisions: ProofDecision[] = (decisionRes.results || []).map((row) => ({
    id: row.id, title: row.title, weekKey: row.week_key, status: row.status, createdAt: row.created_at,
  }));

  let assets: ProofAsset[] = [];
  if (decisions.length > 0) {
    const assetRes = await db.prepare(
      `SELECT id, weekly_decision_id, kind, title, status FROM prepared_assets
       WHERE account_id = ? AND weekly_decision_id IN (${placeholders(decisions.length)})
       ORDER BY updated_at DESC LIMIT 50`,
    ).bind(args.accountId, ...decisions.map((row) => row.id)).all<AssetRow>();
    assets = (assetRes.results || []).map((row) => ({
      id: row.id, decisionId: row.weekly_decision_id, kind: row.kind, title: row.title, status: row.status,
    }));
  }

  const outcomeRes = await db.prepare(
    `SELECT id, title, kind, metric, status, before_snapshot_id, after_snapshot_id, before_value, after_value, lift, data_label
     FROM project_action_outcomes
     WHERE account_id = ? AND project_id = ? AND recommended_at <= ?
       AND (recommended_at >= ? OR (resolved_at IS NOT NULL AND resolved_at >= ?)
            OR id IN (SELECT outcome_id FROM project_outcome_followups
                      WHERE account_id = ? AND project_id = ? AND measured_at >= ?))
     ORDER BY recommended_at DESC LIMIT 30`,
  ).bind(args.accountId, project.id, now, periodStart, periodStart, args.accountId, project.id, periodStart).all<OutcomeRow>();
  const outcomeRows = outcomeRes.results || [];
  const outcomes: OutcomeInput[] = outcomeRows.map((row) => ({
    id: row.id, title: row.title, kind: row.kind, metric: row.metric, status: row.status,
    beforeSnapshotId: row.before_snapshot_id, afterSnapshotId: row.after_snapshot_id,
    beforeValue: row.before_value, afterValue: row.after_value, lift: row.lift, dataLabel: row.data_label,
  }));

  let followUps: FollowUpInput[] = [];
  const snapshotIds = new Set<string>();
  for (const row of outcomeRows) {
    if (row.before_snapshot_id) snapshotIds.add(row.before_snapshot_id);
    if (row.after_snapshot_id) snapshotIds.add(row.after_snapshot_id);
  }
  if (outcomeRows.length > 0) {
    const followRes = await db.prepare(
      `SELECT id, outcome_id, horizon_days, status, due_at, before_value, after_value, delta,
              baseline_snapshot_id, followup_snapshot_id, baseline_measured_at, measured_at, source_ref
       FROM project_outcome_followups
       WHERE account_id = ? AND project_id = ? AND outcome_id IN (${placeholders(outcomeRows.length)})
       ORDER BY horizon_days ASC`,
    ).bind(args.accountId, project.id, ...outcomeRows.map((row) => row.id)).all<FollowUpRow>();
    followUps = (followRes.results || []).map((row) => ({
      id: row.id, outcomeId: row.outcome_id, horizonDays: row.horizon_days, status: row.status, dueAt: row.due_at,
      beforeValue: row.before_value, afterValue: row.after_value, delta: row.delta,
      baselineSnapshotId: row.baseline_snapshot_id, followupSnapshotId: row.followup_snapshot_id,
      baselineMeasuredAt: row.baseline_measured_at, measuredAt: row.measured_at, sourceRef: row.source_ref,
    }));
  }

  const snapshotTimes: Record<string, number> = {};
  if (snapshotIds.size > 0) {
    const ids = [...snapshotIds];
    const snapRes = await db.prepare(
      `SELECT id, measured_at FROM project_measurement_snapshots
       WHERE account_id = ? AND project_id = ? AND id IN (${placeholders(ids.length)})`,
    ).bind(args.accountId, project.id, ...ids).all<{ id: string; measured_at: number }>();
    for (const row of snapRes.results || []) snapshotTimes[row.id] = row.measured_at;
  }

  const gscEnabled = gscReadEnabled(env);
  const gscRows = gscEnabled ? await listGscReadings(env, args.accountId, project.id) : [];

  return assembleProofReport({
    project: { id: project.id, name: project.name, domain: project.domain },
    periodStart,
    periodEnd: now,
    generatedAt: now,
    decisions,
    assets,
    outcomes,
    followUps,
    snapshotTimes,
    gscEnabled,
    gscRows,
  });
}

export async function handleProofReportRoute(
  request: Request,
  env: Env,
  path: string,
  accountId: string,
): Promise<Response | null> {
  const matched = match(path);
  if (!matched) return null;

  if (matched.section === 'report') {
    if (request.method !== 'GET') return json({ ok: false, error: 'Method not allowed' }, 405);
    if (!proofReportEnabled(env)) return json({ ok: true, enabled: false });
    if (!env.DB) return json({ ok: false, error: 'Database unavailable' }, 503);
    const requested = Number(new URL(request.url).searchParams.get('days') || 30);
    const days = Number.isFinite(requested) ? Math.min(92, Math.max(7, Math.floor(requested))) : 30;
    const report = await buildProofReport(env, { accountId, projectId: matched.projectId, days });
    if (!report) return json({ ok: false, error: 'Project not found' }, 404);
    const brand = await reportBrandForAccount(env, accountId);
    return json({
      ok: true,
      enabled: true,
      report,
      brandName: brand.brand.displayName,
      markdownText: renderProofReportMarkdown(report, brand.brand.displayName),
    });
  }

  if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);
  if (!gscReadEnabled(env)) {
    return json({ ok: false, error: 'Search Console read is off.', code: 'GSC_READ_DISABLED' }, 404);
  }
  if (!env.DB) return json({ ok: false, error: 'Database unavailable' }, 503);
  const read = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!read.ok) return json({ ok: false, error: read.error }, read.status);
  const body = read.value && typeof read.value === 'object' ? (read.value as Record<string, unknown>) : {};
  const project = await getProject(env, accountId, matched.projectId);
  if (!project) return json({ ok: false, error: 'Project not found' }, 404);
  const result = await readGscTotals(env, {
    accountId,
    projectId: project.id,
    domain: project.domain,
    siteUrl: typeof body.siteUrl === 'string' ? body.siteUrl : undefined,
  });
  if (!result.ok) return json({ ok: false, error: result.error, code: result.code }, result.status as 400);
  return json({ ok: true, cached: result.cached, reading: result.reading });
}
