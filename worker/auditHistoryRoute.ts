/**
 * Instant Audit history (D1). The browser keeps a cache; this table is the durable copy.
 *   GET /audits/history?limit=&domain=   newest first, whole entries, with the caller's accountId
 *   PUT /audits/history { entry }        upsert by (account, entry id); first measuredAt is kept
 */
import type { Env } from './env';
import { MAX_BODY_BYTES, readBody } from './security';
import { identify, json, billingId } from './workerUtils';
import { DataPlaneConfigError, readPlane, type DataPlaneDeps } from './dataPlane';
import { openAuditHistoryStore } from './auditHistoryRepo';
import { mirrorSnapshotForDomain } from './projectHistoryService';
import { instantAuditSnapshot } from '../services/history/snapshotCapture';
import { parseSavedView, type SavedAuditView } from '../services/audit/savedAuditView';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_EXCERPT = 80_000;
const ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

export type StoredAuditEntry = {
  id: string;
  domain: string;
  focus: string;
  measuredAt: number;
  healthScore: number | null;
  citationRatePercent: number | null;
  schemaGapCount: number | null;
  topCompetitor: string | null;
  competitorsMentioned: string[];
  title: string;
  summary: string;
  reportExcerpt: string;
  clientId: string | null;
  tags: string[];
  savedView?: SavedAuditView;
};

function normalizeDomain(raw: string): string {
  return raw
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .split('/')[0]
    .toLowerCase()
    .trim()
    .slice(0, 253);
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function boundedScore(
  value: unknown,
  label: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (value == null) return { ok: true, value: null };
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
    return { ok: false, error: `${label} must be a number from 0 to 100, or null` };
  }
  return { ok: true, value };
}

function gapCount(value: unknown): { ok: true; value: number | null } | { ok: false; error: string } {
  if (value == null) return { ok: true, value: null };
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 500) {
    return { ok: false, error: 'entry.schemaGapCount must be a whole number from 0 to 500, or null' };
  }
  return { ok: true, value };
}

function strings(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string').slice(0, maxItems).map((v) => v.slice(0, maxLength));
}

/** Rebuilds the entry field by field, so the row never stores keys the client made up. */
export function sanitizeAuditEntry(raw: unknown): { ok: true; entry: StoredAuditEntry } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'entry object required' };
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id : '';
  if (!ID_RE.test(id)) return { ok: false, error: 'entry.id must be 1-128 letters, digits, or _ . : -' };
  const domain = normalizeDomain(text(r.domain, 2048));
  if (!domain) return { ok: false, error: 'entry.domain required' };
  const measuredAt = numberOrNull(r.measuredAt);
  if (measuredAt === null || measuredAt <= 0) return { ok: false, error: 'entry.measuredAt must be a timestamp in ms' };
  if (typeof r.reportExcerpt === 'string' && r.reportExcerpt.length > MAX_EXCERPT) {
    return { ok: false, error: `entry.reportExcerpt is over ${MAX_EXCERPT} characters` };
  }
  const healthScore = boundedScore(r.healthScore, 'entry.healthScore');
  if (!healthScore.ok) return healthScore;
  const citationRatePercent = boundedScore(r.citationRatePercent, 'entry.citationRatePercent');
  if (!citationRatePercent.ok) return citationRatePercent;
  const schemaGapCount = gapCount(r.schemaGapCount);
  if (!schemaGapCount.ok) return schemaGapCount;
  const savedView = parseSavedView(r.savedView);
  return {
    ok: true,
    entry: {
      id,
      domain,
      focus: text(r.focus, 120),
      measuredAt: Math.round(measuredAt),
      healthScore: healthScore.value,
      citationRatePercent: citationRatePercent.value,
      schemaGapCount: schemaGapCount.value,
      topCompetitor: typeof r.topCompetitor === 'string' ? r.topCompetitor.slice(0, 200) : null,
      competitorsMentioned: strings(r.competitorsMentioned, 20, 200),
      title: text(r.title, 300),
      summary: text(r.summary, 400),
      reportExcerpt: text(r.reportExcerpt, MAX_EXCERPT),
      clientId: typeof r.clientId === 'string' && r.clientId ? r.clientId.slice(0, 128) : null,
      tags: strings(r.tags, 10, 120),
      ...(savedView ? { savedView } : {}),
    },
  };
}

export async function handleAuditHistoryRoute(request: Request, env: Env, deps?: DataPlaneDeps): Promise<Response> {
  const plane = readPlane(env, deps?.log);
  if (plane !== 'firestore' && !env.DB) return json({ ok: false, error: 'Database unavailable' }, 503);
  const who = await identify(request, env);
  if (who.error || !who.user) {
    return json({ ok: false, error: who.error || 'Sign in required', code: 'AUTH_REQUIRED' }, 401);
  }
  const accountId = billingId(who.user);
  let store;
  try {
    store = openAuditHistoryStore(env, deps, plane);
  } catch (err) {
    if (err instanceof DataPlaneConfigError) return json({ ok: false, error: err.message }, 503);
    throw err;
  }

  if (request.method === 'GET') {
    const url = new URL(request.url);
    const requested = Number(url.searchParams.get('limit') || DEFAULT_LIMIT);
    const limit = Number.isFinite(requested) ? Math.min(Math.max(Math.floor(requested), 1), MAX_LIMIT) : DEFAULT_LIMIT;
    const domain = normalizeDomain(url.searchParams.get('domain') || '');
    const entries = await store.list({ accountId, domain, limit });
    return json({ ok: true, accountId, entries });
  }

  if (request.method === 'PUT') {
    const read = await readBody(request, MAX_BODY_BYTES);
    if (!read.ok) return json({ ok: false, error: read.error }, read.status);
    const checked = sanitizeAuditEntry((read.value as { entry?: unknown } | null)?.entry);
    if (!checked.ok) return json({ ok: false, error: checked.error, code: 'INVALID_ENTRY' }, 400);
    // A re-save of the same audit keeps the time it was first measured, as the browser list does.
    const entry = await store.upsert({ accountId, entry: checked.entry, now: Date.now() });
    if (entry && env.DB) {
      await mirrorSnapshotForDomain(
        env,
        accountId,
        entry.domain,
        (projectId) =>
          instantAuditSnapshot({
            projectId,
            entryId: entry.id,
            measuredAt: entry.measuredAt,
            citationRatePercent: entry.citationRatePercent,
            schemaGapCount: entry.schemaGapCount,
          }),
        { clientId: entry.clientId, replace: true },
      );
    }
    return json({ ok: true, entry });
  }

  return json({ ok: false, error: 'Method not allowed' }, 405);
}
