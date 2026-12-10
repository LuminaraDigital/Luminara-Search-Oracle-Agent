/**
 * Orbit Home feed (Track TM, plan 7.2): stored rows in, cards out. Pure: no D1, no env, no Worker
 * imports, so it can be tested and type-checked without the Worker. worker/orbitActivity.ts reads the
 * rows (every query filtered by the signed-in account) and calls this.
 *
 * Honesty: every value on a card comes from a stored row. A value that is not stored is null, never 0.
 * Every card is run through validateCard from shared/cards; one that fails is left out.
 */
import { CARD_SCHEMA_VERSION, validateCard, type OrbitCard } from '../shared/cards';

export const ACTIVITY_DEFAULT_LIMIT = 20;
export const ACTIVITY_MAX_LIMIT = 50;
export const ACTIVITY_MAX_SUGGESTIONS = 3;
/** A run that says "running" but has not been touched for this long is not shown as running. */
export const RUNNING_FRESH_MS = 30 * 60 * 1000;

export type ToolRisk = 'read' | 'write' | 'destructive';

/** mcp_action_requests joined to its project's domain. No arguments column: raw arguments never reach a card. */
export type ApprovalRow = {
  id: string;
  tool_name: string;
  status: string;
  expires_at: number;
  created_at: number;
  /** projects.domain through project_id, null when the request names no project. */
  domain: string | null;
};

export type AuditRunRow = {
  id: string;
  domain: string;
  status: string;
  created_at: number;
  updated_at: number | null;
  completed_at: number | null;
  /** The stored result_json's measurementStatus, read by the route; null when it is absent or unreadable. */
  measurement_status: string | null;
};

export type DecisionRow = {
  id: string;
  title: string;
  why_text: string | null;
  status: string;
  week_key: string;
  updated_at: number;
};

export type PreparedAssetRow = {
  id: string;
  kind: string;
  title: string;
  status: string;
  updated_at: number;
};

export type ToolInfo = { risk: ToolRisk; consequence: string };

export type ActivityInput = {
  now: number;
  limit: number;
  approvals: ApprovalRow[];
  runningRuns: AuditRunRow[];
  finishedRuns: AuditRunRow[];
  decisions: DecisionRow[];
  assets: PreparedAssetRow[];
  /** Risk and the owner-facing consequence text for a tool, from the governance catalogue. */
  toolInfo: (toolName: string) => ToolInfo;
};

export type ActivityResponse = { version: typeof CARD_SCHEMA_VERSION; cards: OrbitCard[]; generatedAt: string };

export function clampLimit(raw: string | null): number {
  if (raw === null || raw.trim() === '') return ACTIVITY_DEFAULT_LIMIT;
  const n = Number(raw);
  if (!Number.isFinite(n)) return ACTIVITY_DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(n), 1), ACTIVITY_MAX_LIMIT);
}

/** ISO week key as weekly_decisions.week_key is written (YYYY-Www), computed in UTC. */
export function isoWeekKey(now: number): string {
  const d = new Date(now);
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/**
 * Stored text, made to satisfy the card text rule: no control or format characters, no angle brackets,
 * no "://" and no "www.". Whitespace collapsed, cut to `max` characters. Empty in, fallback out.
 */
export function cardText(raw: unknown, max: number, fallback: string): string {
  const flat = String(raw ?? '')
    .slice(0, 4000)
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/[<>]/g, ' ')
    .replace(/:\/\//g, ' ')
    .replace(/www\./gi, 'www ')
    .replace(/\s+/g, ' ')
    .trim();
  const cut = [...flat].slice(0, max).join('').trim();
  return cut || fallback;
}

function iso(ms: unknown): string | null {
  return typeof ms === 'number' && Number.isFinite(ms) && Math.abs(ms) < 8.64e15 ? new Date(ms).toISOString() : null;
}

function day(ms: unknown): string | null {
  return iso(ms)?.slice(0, 10) ?? null;
}

/** Fixer for CMS changes, Auditor for site checks and the hosted browser, Coach for memory and decisions, otherwise Luminara. */
export function teammateForTool(toolName: string): string {
  if (toolName === 'prepare_cms_mcp_call') return 'Fixer';
  if (toolName.startsWith('browse_') || toolName.startsWith('browser_')) return 'Auditor';
  if (toolName === 'review_dream_proposal') return 'Coach';
  return 'Luminara';
}

const RISK_OF: Record<ToolRisk, 'low' | 'medium' | 'high'> = { read: 'low', write: 'medium', destructive: 'high' };

function approvalCard(row: ApprovalRow, now: number, toolInfo: ActivityInput['toolInfo']): unknown {
  const createdAt = iso(row.created_at);
  if (!createdAt || row.status !== 'pending' || !(row.expires_at > now)) return null;
  const info = toolInfo(row.tool_name);
  return {
    version: CARD_SCHEMA_VERSION,
    kind: 'approval',
    id: `appr_${row.id}`,
    createdAt,
    requestId: row.id,
    teammate: teammateForTool(row.tool_name),
    action: cardText(`run ${row.tool_name.replace(/_/g, ' ')}`, 400, 'run a tool'),
    target: cardText(row.domain, 400, 'no project'),
    why: cardText(info.consequence, 400, 'The agent asked to run this action once.'),
    // mcp_action_requests stores no cost.
    cost: null,
    risk: RISK_OF[info.risk] ?? 'medium',
    expires: iso(row.expires_at),
  };
}

function progressCard(row: AuditRunRow, now: number): unknown {
  const createdAt = iso(row.created_at);
  const touched = row.updated_at ?? row.created_at;
  // Only a stored "running" counts, and only while the row is still being touched.
  if (!createdAt || row.status !== 'running' || !(now - touched < RUNNING_FRESH_MS)) return null;
  return {
    version: CARD_SCHEMA_VERSION,
    kind: 'progress',
    id: `prog_${row.id}`,
    createdAt,
    teammate: 'Auditor',
    project: cardText(row.domain, 400, 'your site'),
    step: 'Running the audit',
    // No step counts are stored for an audit run.
    done: null,
    total: null,
    started: createdAt,
  };
}

function resultCard(row: AuditRunRow): unknown {
  if (row.status !== 'completed' && row.status !== 'failed') return null;
  const finished = row.completed_at ?? row.updated_at ?? row.created_at;
  const createdAt = iso(finished);
  if (!createdAt) return null;
  const domain = cardText(row.domain, 120, 'your site');
  let verdict: string;
  if (row.status === 'failed') verdict = `The audit of ${domain} did not finish`;
  else if (row.measurement_status === 'measured') verdict = `The audit of ${domain} finished and its domain overview was measured`;
  else verdict = `The audit of ${domain} finished, but its domain overview was not measured`;
  return {
    version: CARD_SCHEMA_VERSION,
    kind: 'result',
    id: `result_${row.id}`,
    createdAt,
    teammate: 'Auditor',
    verdict,
    // No stored report or share link belongs to an audit run (report_ref is never written, share tokens are stored hashed).
    evidence: [],
    checked: day(row.completed_at),
  };
}

function decisionCard(row: DecisionRow, thisWeek: string): unknown {
  const createdAt = iso(row.updated_at);
  if (!createdAt || row.status !== 'open' || row.week_key !== thisWeek) return null;
  return {
    version: CARD_SCHEMA_VERSION,
    kind: 'suggestion',
    id: `dec_${row.id}`,
    createdAt,
    teammate: 'Coach',
    action: cardText(row.title, 400, "do this week's decision"),
    reason: cardText(row.why_text, 400, 'It is this week’s decision and no reason was stored'),
  };
}

function assetCard(row: PreparedAssetRow): unknown {
  const createdAt = iso(row.updated_at);
  if (!createdAt || (row.status !== 'draft' && row.status !== 'ready')) return null;
  const title = cardText(row.title, 200, 'untitled');
  const kind = cardText(row.kind, 60, 'draft');
  return {
    version: CARD_SCHEMA_VERSION,
    kind: 'suggestion',
    id: `asset_${row.id}`,
    createdAt,
    teammate: 'Fixer',
    action: cardText(`review "${title}", a prepared ${kind}`, 400, 'review a prepared draft'),
    reason: row.status === 'ready' ? 'It is marked ready and has not been exported' : 'It is stored as a draft and has not been exported',
  };
}

function valid(candidates: unknown[]): OrbitCard[] {
  const out: OrbitCard[] = [];
  for (const c of candidates) {
    if (c === null) continue;
    const checked = validateCard(c);
    if (checked.ok) out.push(checked.card);
  }
  return out;
}

/** Newest first; the card id breaks ties so the order is the same on every call. */
function newestFirst(a: OrbitCard, b: OrbitCard): number {
  return a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function buildActivityCards(input: ActivityInput): ActivityResponse {
  const { now, toolInfo } = input;
  const thisWeek = isoWeekKey(now);
  const suggestions = valid([
    ...input.decisions.map((r) => decisionCard(r, thisWeek)),
    ...input.assets.map((r) => assetCard(r)),
  ])
    .sort(newestFirst)
    .slice(0, ACTIVITY_MAX_SUGGESTIONS);
  const cards = [
    ...valid(input.approvals.map((r) => approvalCard(r, now, toolInfo))),
    ...valid(input.runningRuns.map((r) => progressCard(r, now))),
    ...valid(input.finishedRuns.map((r) => resultCard(r))),
    ...suggestions,
  ]
    .sort(newestFirst)
    .slice(0, Math.min(Math.max(1, input.limit), ACTIVITY_MAX_LIMIT));
  return { version: CARD_SCHEMA_VERSION, cards, generatedAt: new Date(now).toISOString() };
}
