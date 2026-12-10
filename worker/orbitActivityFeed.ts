/**
 * Orbit Home feed (Track TM, plan 7.2): stored rows in, cards out. Pure: no D1, no env, no Worker
 * imports, so it can be tested and type-checked without the Worker. worker/orbitActivity.ts reads the
 * rows (every query filtered by the signed-in account) and calls this.
 *
 * Honesty: every value on a card comes from a stored row. A value that is not stored is null, never 0.
 * Every card is run through validateCard from shared/cards; one that fails is left out.
 * An Approval card is a pointer: nobody approves from it. The client opens the signed-in approval view.
 */
import { CARD_SCHEMA_VERSION, validateCard, type OrbitCard } from '../shared/cards';
import { isoWeekKey } from '../services/referrals/rules';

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

export type ToolInfo = { risk: ToolRisk };

export type ActivityInput = {
  now: number;
  /** Already clamped by clampLimit. */
  limit: number;
  approvals: ApprovalRow[];
  runningRuns: AuditRunRow[];
  finishedRuns: AuditRunRow[];
  decisions: DecisionRow[];
  assets: PreparedAssetRow[];
  /** Risk class of a tool, from the governance catalogue. */
  toolInfo: (toolName: string) => ToolInfo;
};

export type ActivityResponse = { version: typeof CARD_SCHEMA_VERSION; cards: OrbitCard[]; generatedAt: string };

export function clampLimit(raw: string | null): number {
  if (raw === null || raw.trim() === '') return ACTIVITY_DEFAULT_LIMIT;
  const n = Number(raw);
  if (!Number.isFinite(n)) return ACTIVITY_DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(n), 1), ACTIVITY_MAX_LIMIT);
}

/**
 * Stored text, made to satisfy the card text rule: no control or format characters, no angle brackets,
 * no "://" and no "www.". Also no Markdown link or code syntax and no mailto: or javascript: scheme, because
 * a client may render card text as Markdown. Bare hosts such as robots.txt stay. Whitespace collapsed, cut to
 * `max` characters. Empty in, fallback out. Clients still escape card text for their own surface.
 */
export function cardText(raw: unknown, max: number, fallback: string): string {
  const flat = String(raw ?? '')
    .slice(0, 4000)
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/[<>]/g, ' ')
    .replace(/:\/\//g, ' ')
    .replace(/\b(?:mailto|javascript):/gi, ' ')
    .replace(/\]\(([^)]*)\)/g, ' $1 ')
    .replace(/[[\]`]/g, ' ')
    .replace(/www\./gi, 'www ')
    .replace(/\s+/g, ' ')
    .trim();
  const cut = [...flat].slice(0, max).join('').trim();
  return cut || fallback;
}

const HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** A stored hostname, bare: a leading www. is dropped because the card text rule forbids "www.". Anything that is not a hostname gets the fallback. */
export function cardHost(raw: unknown, fallback: string): string {
  const host = String(raw ?? '').trim().toLowerCase().replace(/^www\./, '');
  return HOST_RE.test(host) && !host.includes('www.') ? host : fallback;
}

function iso(ms: unknown): string | null {
  return typeof ms === 'number' && Number.isFinite(ms) && Math.abs(ms) < 8.64e15 ? new Date(ms).toISOString() : null;
}

function day(ms: unknown): string | null {
  return iso(ms)?.slice(0, 10) ?? null;
}

const isBrowserTool = (toolName: string) => toolName.startsWith('browse_') || toolName.startsWith('browser_');

/** Fixer for CMS changes, Auditor for site checks and the hosted browser, Coach for memory and decisions, otherwise Luminara. */
export function teammateForTool(toolName: string): string {
  if (toolName === 'prepare_cms_mcp_call') return 'Fixer';
  if (isBrowserTool(toolName)) return 'Auditor';
  if (toolName === 'review_dream_proposal') return 'Coach';
  return 'Luminara';
}

/** Plain-words labels with the meaning of the web's (components/orbit/useActionRequests.ts); other tools fall back to their name. */
const ACTION_LABELS: Record<string, string> = {
  prepare_cms_mcp_call: 'prepare a change to your website',
  browse_goal: 'let the hosted browser carry out a goal',
  browse_act: 'let the hosted browser act on a page',
  browse_close: 'close a hosted browser session',
  decide_booking_signoff: 'decide on a proposed appointment',
  review_dream_proposal: 'decide on a memory proposal',
  crm_bridge_push_record: 'push a record to your connected CRM',
};

const KIND_OF_ACTION: Record<ToolRisk, string> = {
  read: 'A read-only action.',
  write: 'An action that can change something.',
  destructive: 'An action that needs your approval first.',
};

const RISK_OF: Record<ToolRisk, 'low' | 'medium' | 'high'> = { read: 'low', write: 'medium', destructive: 'high' };

function approvalCard(row: ApprovalRow, now: number, toolInfo: ActivityInput['toolInfo']): unknown {
  const createdAt = iso(row.created_at);
  if (!createdAt || row.status !== 'pending' || !(row.expires_at > now)) return null;
  const risk = toolInfo(row.tool_name).risk;
  const host = cardHost(row.domain, '');
  // The project is where the request was filed. A hosted browser may visit another site, so it is never named as the target.
  const target = isBrowserTool(row.tool_name) ? (host ? `for your project ${host}` : 'for no project') : host || 'no project';
  return {
    version: CARD_SCHEMA_VERSION,
    kind: 'approval',
    id: `appr_${row.id}`,
    createdAt,
    requestId: row.id,
    teammate: teammateForTool(row.tool_name),
    action: ACTION_LABELS[row.tool_name] ?? cardText(`run ${row.tool_name.replace(/_/g, ' ')}`, 400, 'run a tool'),
    target,
    why: `${KIND_OF_ACTION[risk] ?? KIND_OF_ACTION.write} Open it to see the details before you decide.`,
    // mcp_action_requests stores no cost.
    cost: null,
    risk: RISK_OF[risk] ?? 'medium',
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
    project: cardHost(row.domain, 'your site'),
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
  const domain = cardHost(row.domain, 'your site');
  let verdict: string;
  if (row.status === 'failed') verdict = `The audit of ${domain} could not finish.`;
  else if (row.measurement_status === 'measured') verdict = `The audit of ${domain} finished and its domain overview was measured`;
  else if (row.measurement_status === 'estimated') verdict = `The audit of ${domain} finished and its domain overview was estimated`;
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
  const thisWeek = isoWeekKey(new Date(now));
  // Suggestions sort by their row's last update.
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
    .slice(0, input.limit);
  return { version: CARD_SCHEMA_VERSION, cards, generatedAt: new Date(now).toISOString() };
}
