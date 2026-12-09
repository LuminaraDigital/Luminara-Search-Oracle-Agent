/**
 * MK-2b: competitor content gaps as findings.
 * Reads stored AI answer samples (ai_answer_samples) and the competitors saved in Business DNA,
 * applies the rules in services/audit/competitorGapRules.ts, and upserts category competitor_gap
 * findings into the existing findings board. No model and no search engine is called here.
 */
import type { Env } from './env';
import { flagEnabled } from './preprodFlags';
import { identify, json } from './workerUtils';
import { openProject } from './tenantGate';
import { getWorkspace } from './userStore';
import { sampleHost } from './aiAnswerSampleStore';
import { randomId, rowToPublic, upsertAuditFinding, type FindingRow } from './findingsService';
import { findingStableKey } from '../services/audit/findingStableKey';
import {
  deriveGaps,
  gapSummary,
  gapTitle,
  type CompetitorGap,
  type GapSample,
} from '../services/audit/competitorGapRules';
import type { SeoProject } from '../services/projects/types';

const SAMPLE_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_SAMPLES = 300;
const MAX_GAPS = 20;

type SampleDbRow = {
  id: string;
  query: string;
  provider: string;
  business_cited: number;
  cited_domains_json: string;
  answered_at: number;
};

/** Competitors from the account's saved Business DNA, never from the request. */
async function savedCompetitors(env: Env, accountId: string): Promise<string[]> {
  try {
    const record = await getWorkspace(env, accountId);
    const raw = record?.payload.storage?.luminara_business_dna;
    if (!raw) return [];
    const dna = JSON.parse(raw) as { competitors?: unknown };
    if (!Array.isArray(dna.competitors)) return [];
    return dna.competitors
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .slice(0, 50)
      .map((item) => item.trim().slice(0, 200));
  } catch {
    return [];
  }
}

function parseDomains(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

async function storedSamples(env: Env, accountId: string, domain: string, now: number): Promise<GapSample[]> {
  const res = await env.DB!.prepare(
    `SELECT id, query, provider, business_cited, cited_domains_json, answered_at
       FROM ai_answer_samples
      WHERE account_id = ? AND domain = ? AND answered_at >= ?
      ORDER BY answered_at DESC, id ASC LIMIT ?`,
  )
    .bind(accountId, domain, now - SAMPLE_WINDOW_MS, MAX_SAMPLES)
    .all<SampleDbRow>();
  return (res.results || []).map((row) => ({
    id: row.id,
    query: row.query,
    provider: row.provider,
    businessCited: row.business_cited === 1,
    citedDomains: parseDomains(row.cited_domains_json),
    answeredAt: row.answered_at,
  }));
}

function evidenceFor(gap: CompetitorGap, domain: string) {
  return {
    kind: 'competitor_gap',
    source: 'ai_answer_samples',
    query: gap.query,
    sampleIds: gap.sampleIds,
    citedDomains: [...gap.competitors, ...gap.frequentSites],
    competitors: gap.competitors,
    frequentSites: gap.frequentSites,
    sampleDate: new Date(gap.latestAt).toISOString().slice(0, 10),
    evidenceCount: gap.evidenceCount,
    provider: gap.provider,
    summary: gapSummary(gap, domain),
  };
}

export async function refreshCompetitorGaps(
  env: Env,
  project: SeoProject,
): Promise<{ created: number; updated: number; samples: number; findings: ReturnType<typeof rowToPublic>[] }> {
  const domain = sampleHost(project.domain);
  const now = Date.now();
  const samples = await storedSamples(env, project.accountId, domain, now);
  const gaps = deriveGaps({
    samples,
    ownDomain: domain,
    competitors: await savedCompetitors(env, project.accountId),
  }).slice(0, MAX_GAPS);

  const runId = `gap_${new Date(now).toISOString().slice(0, 10)}`;
  const findings: ReturnType<typeof rowToPublic>[] = [];
  let created = 0;
  for (const gap of gaps) {
    const stableKey = findingStableKey(domain, 'competitor_gap', `topic ${gap.topicKey}`);
    const before = await env.DB!.prepare(
      `SELECT id FROM audit_findings WHERE account_id = ? AND domain = ? AND stable_key = ?`,
    )
      .bind(project.accountId, domain, stableKey)
      .first<{ id: string }>();
    const row: FindingRow | null = await upsertAuditFinding(env, {
      id: randomId('fnd'),
      auditRunId: runId,
      accountId: project.accountId,
      clientId: project.clientId || null,
      domain,
      stableKey,
      category: 'competitor_gap',
      severity: gap.severity,
      title: gapTitle(gap),
      description: gapSummary(gap, domain),
      evidenceJson: JSON.stringify(evidenceFor(gap, domain)),
      status: 'open',
      owner: null,
      dueAt: null,
      now,
    });
    if (!row) continue;
    if (!before) created += 1;
    findings.push(rowToPublic(row));
  }
  return { created, updated: findings.length - created, samples: samples.length, findings };
}

async function listGapFindings(env: Env, project: SeoProject) {
  const res = await env.DB!.prepare(
    `SELECT * FROM audit_findings
      WHERE account_id = ? AND domain = ? AND category = 'competitor_gap'
      ORDER BY updated_at DESC LIMIT 100`,
  )
    .bind(project.accountId, sampleHost(project.domain))
    .all<FindingRow>();
  return (res.results || []).map(rowToPublic);
}

/**
 * GET  /projects/:id/competitor-gaps          the saved gap findings (any role that can open the project)
 * POST /projects/:id/competitor-gaps/refresh  recompute from stored samples (staff and owner only)
 * Flag off: GET says enabled false, POST answers 404.
 */
export async function handleCompetitorGapRoute(request: Request, env: Env, path: string): Promise<Response | null> {
  const matched = path.match(/^\/projects\/([^/]+)\/competitor-gaps(\/refresh)?$/);
  if (!matched) return null;
  const refresh = matched[2] === '/refresh';
  if (refresh ? request.method !== 'POST' : request.method !== 'GET') {
    return json({ ok: false, error: 'Method not allowed' }, 405);
  }
  if (!env.DB) return json({ ok: false, error: 'Database unavailable' }, 503);
  const who = await identify(request, env);
  if (who.error || !who.user) {
    return json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401);
  }
  const enabled = flagEnabled(env.MK_COMPETITOR_GAPS_ENABLED);
  if (!enabled) {
    return refresh ? json({ ok: false, error: 'Not found' }, 404) : json({ ok: true, enabled: false, gaps: [] });
  }
  let projectId = '';
  try {
    projectId = decodeURIComponent(matched[1] || '');
  } catch {
    return json({ ok: false, error: 'Project not found' }, 404);
  }
  const opened = await openProject(env, who.user, projectId, refresh);
  if (!opened.ok) return json({ ok: false, error: opened.error }, opened.status);
  if (!refresh) return json({ ok: true, enabled: true, gaps: await listGapFindings(env, opened.project) });
  const result = await refreshCompetitorGaps(env, opened.project);
  return json({ ok: true, enabled: true, ...result });
}
