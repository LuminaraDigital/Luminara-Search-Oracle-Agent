/**
 * Marketing drafts as prepared assets (Track MK-2). 404 unless MK_DRAFTS_ENABLED is "true".
 *
 *   GET   /marketing/drafts?findingId=|decisionId=   list drafts (also how the app learns the feature is on)
 *   GET   /marketing/drafts/:id                       one draft with its segments and blocks
 *   POST  /marketing/drafts                           write one draft for a finding or a decision
 *   PATCH /marketing/drafts/:id                       edit segment text and/or move it to ready or exported
 *
 * Coherence rule: every draft carries a finding id or a decision id. There is no free-text brief. A request
 * with neither is refused before any quota is spent or any model is called.
 *
 * The model returns structured segments. Code checks them (checkAsset plus the platform format check) and
 * assembles the paste-ready text only after that. A blocked draft is stored with its blocks and an empty body;
 * nothing is fixed behind the owner's back. Facts may cite only the owner's approved claims and the evidence of
 * the finding or decision, and scraped or search evidence reaches the model fenced as untrusted data.
 *
 * Model path: hosted key, or the caller's own key from x-provider-key (never falls back to the hosted key).
 * A local Ollama model runs on the user's device, so the Worker never calls it.
 *
 * Metering: the `draft` quota bucket, separate from `ask`. Free accounts get DRAFT_DAILY_LIMIT per UTC day
 * (default 1). Paid accounts get DRAFT_MONTHLY_BUNDLES drafts and DRAFT_MONTHLY_TOKENS tokens per UTC month,
 * never unlimited. Real token counts from the provider go to marketing_drafts and cost_events.
 *
 * Learning: when the owner edits a draft and then marks it ready or exported, the changed segments are recorded as
 * corrections through the existing RSI corrections path (spec 0022). Nothing is promoted into the constitution.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { billingId, identify, json } from './workerUtils';
import { MAX_SMALL_BODY_BYTES, readBody } from './security';
import { flagEnabled } from './preprodFlags';
import { openProject } from './tenantGate';
import { savedDna } from './brandKitRoutes';
import { checkHostedQuota, refundMeteredQuota, type QuotaStatus } from './quotaMiddleware';
import { BYOK_PAID_CALL_COST_CENTS, HOSTED_PAID_CALL_COST_CENTS, isBudgetHalted, recordCostEvent } from './budgets';
import { recordCorrection } from './rsiCorrections';
import { GROQ_DEFAULT_MODEL } from '../services/llm/nativeModelDefaults';
import { EMPTY_BRAND_KIT, parseBrandKit, type BrandKit } from '../services/marketing/brandKit';
import {
  checkAsset,
  type AssetKind,
  type CheckFinding,
  type CheckStatus,
  type EmailFields,
  type EvidenceItem,
} from '../services/marketing/checkAsset';
import { FORMAT_RULES, channelFor, checkFormat, type DraftChannel, type FormatFinding } from '../services/marketing/platformFormats';
import {
  assembleDraft,
  editedSegments,
  emailFooterSegments,
  parseDraftOutput,
  textHash,
  type DraftSegment,
} from '../services/marketing/draftSegments';
import { DRAFT_PROMPT_VERSION, DRAFT_SYSTEM_PROMPT, buildDraftUserMessage } from '../services/marketing/draftPrompt';

export const DRAFT_KINDS = ['social_post', 'email', 'gbp_post', 'faq_block', 'video_script'] as const satisfies readonly AssetKind[];
type DraftKind = (typeof DRAFT_KINDS)[number];

/** Enough room for a structured script plus the model's own reasoning. */
export const DRAFT_MAX_OUTPUT_TOKENS = 4096;
const MODEL_TIMEOUT_MS = 45_000;
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const MAX_EVIDENCE_ITEMS = 8;
const MAX_CORRECTIONS_PER_EDIT = 3;

export function isMarketingDraftsEnabled(env: Pick<Env, 'MK_DRAFTS_ENABLED'>): boolean {
  return flagEnabled(env.MK_DRAFTS_ENABLED);
}

export function isMarketingDraftsPath(path: string): boolean {
  return path === '/marketing/drafts' || path.startsWith('/marketing/drafts/');
}

export interface DraftDeps {
  fetcher?: typeof fetch;
  now?: () => number;
}

// ---------------------------------------------------------------------------
// Anchor (finding or decision) and its evidence
// ---------------------------------------------------------------------------

interface Anchor {
  findingId: string | null;
  decisionId: string | null;
  domain: string;
  title: string;
  goal: string;
  evidence: EvidenceItem[];
}

function evidenceTexts(raw: string | null): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed) ? parsed : parsed == null ? [] : [parsed];
  return rows
    .slice(0, MAX_EVIDENCE_ITEMS)
    .map((row) => (typeof row === 'string' ? row : JSON.stringify(row)))
    .map((text) => text.slice(0, 800))
    .filter((text) => text.trim().length > 0 && text !== '{}' && text !== '[]');
}

/** Evidence ids are `finding:<id>` and `finding:<id>:eN` (or `decision:`), so a fact can only cite what the anchor holds. */
export function buildEvidence(prefix: 'finding' | 'decision', id: string, lead: string, evidenceJson: string | null): EvidenceItem[] {
  const items: EvidenceItem[] = [];
  if (lead.trim()) items.push({ id: `${prefix}:${id}`, text: lead.trim().slice(0, 1500) });
  evidenceTexts(evidenceJson).forEach((text, i) => items.push({ id: `${prefix}:${id}:e${i + 1}`, text }));
  return items;
}

async function loadAnchor(env: Env, accountId: string, findingId: string, decisionId: string): Promise<Anchor | null> {
  if (decisionId) {
    const row = await env.DB!.prepare(
      `SELECT id, domain, title, why_text, evidence_json, data_freshness, finding_id FROM weekly_decisions WHERE id = ? AND account_id = ?`,
    )
      .bind(decisionId, accountId)
      .first<{ id: string; domain: string; title: string; why_text: string; evidence_json: string; data_freshness: string; finding_id: string | null }>();
    if (!row) return null;
    // A decision card that still shows sample rows carries no measurement, so its rows are not evidence.
    const evidenceJson = row.data_freshness === 'sample' ? null : row.evidence_json;
    return {
      // Only the decision's own stored finding id: a client-supplied one is never trusted.
      findingId: row.finding_id || null,
      decisionId: row.id,
      domain: row.domain,
      title: row.title,
      goal: `${row.title}. ${row.why_text}`,
      evidence: buildEvidence('decision', row.id, `${row.title}. ${row.why_text}`, evidenceJson),
    };
  }
  const row = await env.DB!.prepare(
    `SELECT id, domain, title, description, evidence_json FROM audit_findings WHERE id = ? AND account_id = ?`,
  )
    .bind(findingId, accountId)
    .first<{ id: string; domain: string; title: string; description: string; evidence_json: string | null }>();
  if (!row) return null;
  return {
    findingId: row.id,
    decisionId: null,
    domain: row.domain,
    title: row.title,
    goal: `${row.title}. ${row.description}`,
    evidence: buildEvidence('finding', row.id, `${row.title}. ${row.description}`, row.evidence_json),
  };
}

async function loadKit(env: Env, accountId: string, projectId: string): Promise<BrandKit> {
  const row = await env.DB!.prepare(`SELECT kit_json FROM brand_kits WHERE account_id = ? AND project_id = ?`)
    .bind(accountId, projectId)
    .first<{ kit_json: string }>()
    .catch(() => null);
  if (!row) return EMPTY_BRAND_KIT;
  try {
    const parsed = parseBrandKit(JSON.parse(row.kit_json));
    // The essence reaches a draft only while the interview flag is on.
    if (parsed.ok) return flagEnabled(env.MK_BRAND_INTERVIEW_ENABLED) ? parsed.kit : { ...parsed.kit, essence: undefined };
  } catch {
    /* fall through */
  }
  return EMPTY_BRAND_KIT;
}

/**
 * Competitors and never-say claims come from the account's saved Business DNA, read the same way as the brand kit
 * check route (`savedDna`: user_workspace payload, storage.luminara_business_dna), never from the request.
 * Banned words live in the stored brand kit and reach checkAsset through it.
 */
export async function loadBrandData(env: Env, accountId: string): Promise<{ competitors: string[]; bannedClaims: string[] }> {
  return savedDna(env, accountId);
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

interface DraftContext {
  email?: EmailFields;
  competitors: string[];
  bannedClaims: string[];
}

export interface DraftEvaluation {
  status: CheckStatus;
  findings: CheckFinding[];
  format: FormatFinding[];
  /** Empty when blocked: a blocked draft is shown with its blocks and never as paste-ready text. */
  body: string;
}

export function evaluateDraft(input: {
  kind: DraftKind;
  channel: DraftChannel;
  segments: DraftSegment[];
  kit: BrandKit;
  evidence: EvidenceItem[];
  context: DraftContext;
  now?: number;
}): DraftEvaluation {
  // The sender block is built by code from the owner's own details, so its address digits are not an invented
  // number. Trust is granted here, only while the text still equals what code built, and is never stored.
  const builtFooter = emailFooterSegments(input.context.email)[0]?.text;
  const trusted = input.segments.map((s) =>
    s.part === 'footer' && s.kind === 'disclosure' && builtFooter !== undefined && s.text === builtFooter ? { ...s, trustedFor: ['invented_number'] as const } : s,
  );
  const result = checkAsset({
    kind: input.kind,
    segments: trusted,
    kit: input.kit,
    bannedClaims: input.context.bannedClaims,
    competitors: input.context.competitors,
    evidence: input.evidence,
    email: input.context.email,
    now: input.now,
  });
  const text = assembleDraft(input.kind, input.segments);
  const format = checkFormat({ kind: input.kind, channel: input.channel, segments: input.segments, text });
  const blocked = result.status === 'blocked' || format.some((f) => f.severity === 'block');
  const review = result.status === 'needs_review' || format.some((f) => f.severity === 'review');
  const status: CheckStatus = blocked ? 'blocked' : review ? 'needs_review' : 'pass';
  return { status, findings: result.findings, format, body: blocked ? '' : text };
}

// ---------------------------------------------------------------------------
// Model call
// ---------------------------------------------------------------------------

type ModelResult =
  | { ok: true; text: string; model: string; tokensIn: number; tokensOut: number }
  | { ok: false; error: string };

export async function callDraftModel(
  env: Env,
  prompt: { system: string; user: string },
  byokKey: string | null,
  fetcher: typeof fetch,
): Promise<ModelResult> {
  const key = byokKey || env.GROQ_API_KEY || env.GROQ_API_KEY_FALLBACK;
  if (!key) return { ok: false, error: 'No model is configured for drafts.' };
  try {
    const res = await fetcher(GROQ_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: GROQ_DEFAULT_MODEL,
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
        temperature: 0.6,
        reasoning_effort: 'low',
        max_completion_tokens: DRAFT_MAX_OUTPUT_TOKENS,
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, error: `The model answered with an error (${res.status}).` };
    const data = (await res.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    } | null;
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'The model returned nothing.' };
    return {
      ok: true,
      text,
      model: GROQ_DEFAULT_MODEL,
      tokensIn: Math.max(0, Math.floor(Number(data?.usage?.prompt_tokens)) || 0),
      tokensOut: Math.max(0, Math.floor(Number(data?.usage?.completion_tokens)) || 0),
    };
  } catch {
    return { ok: false, error: 'The model did not answer in time.' };
  }
}

// ---------------------------------------------------------------------------
// Quota
// ---------------------------------------------------------------------------

function monthStartUtc(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

/** Paid plans: a monthly allowance in drafts and tokens. Never unlimited, so a bad env value means the default. */
export async function paidMonthlyAllowance(
  env: Env,
  billedAccountId: string,
  now: number,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const maxBundles = positiveInt(env.DRAFT_MONTHLY_BUNDLES, 30);
  const maxTokens = positiveInt(env.DRAFT_MONTHLY_TOKENS, 400_000);
  const row = await env.DB!.prepare(
    `SELECT COUNT(*) AS bundles, COALESCE(SUM(tokens_in + tokens_out), 0) AS tokens
     FROM marketing_drafts WHERE billed_account_id = ? AND byok = 0 AND created_at >= ?`,
  )
    .bind(billedAccountId, monthStartUtc(now))
    .first<{ bundles: number; tokens: number }>();
  if ((row?.bundles ?? 0) >= maxBundles) {
    return { ok: false, error: `You have used this month's ${maxBundles} drafts. They reset on the first of the month (UTC). Your own provider key still works.` };
  }
  if ((row?.tokens ?? 0) >= maxTokens) {
    return { ok: false, error: `You have used this month's draft allowance. It resets on the first of the month (UTC). Your own provider key still works.` };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Rows and views
// ---------------------------------------------------------------------------

interface DraftRow {
  asset_id: string;
  account_id: string;
  billed_account_id: string;
  project_id: string;
  kind: string;
  channel: string;
  finding_id: string | null;
  decision_id: string | null;
  segments_json: string;
  original_segments_json: string;
  check_status: string;
  check_json: string;
  model: string;
  prompt_version: string;
  tokens_in: number;
  tokens_out: number;
  byok: number;
  corrected_hash: string | null;
  created_at: number;
  updated_at: number;
  title: string;
  body_md: string;
  status: string;
}

const SELECT_DRAFT = `SELECT d.*, p.title, p.body_md, p.status
  FROM marketing_drafts d JOIN prepared_assets p ON p.id = d.asset_id AND p.account_id = d.account_id`;

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface StoredCheck {
  findings: CheckFinding[];
  format: FormatFinding[];
  /** Only the email sender details are kept. Competitors and never-say claims are read fresh from Business DNA. */
  context: { email?: EmailFields };
}

function view(row: DraftRow) {
  const check = parseJson<StoredCheck>(row.check_json, { findings: [], format: [], context: {} });
  return {
    id: row.asset_id,
    kind: row.kind,
    channel: row.channel,
    title: row.title,
    status: row.status,
    checkStatus: row.check_status,
    blocks: check.findings,
    formatFindings: check.format,
    segments: parseJson<DraftSegment[]>(row.segments_json, []),
    bodyMd: row.body_md,
    findingId: row.finding_id,
    decisionId: row.decision_id,
    provenance: { model: row.model, promptVersion: row.prompt_version, byok: row.byok === 1, tokensIn: row.tokens_in, tokensOut: row.tokens_out },
    edited: row.corrected_hash !== null || row.segments_json !== row.original_segments_json,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function cleanList(value: unknown, max: number, maxChars: number): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).slice(0, max).map((v) => v.trim().slice(0, maxChars));
}

function cleanEmail(value: unknown): EmailFields | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const row = value as Record<string, unknown>;
  const pick = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : undefined);
  const out = { senderName: pick(row.senderName), unsubscribeUrl: pick(row.unsubscribeUrl), postalAddress: pick(row.postalAddress) };
  return out.senderName || out.unsubscribeUrl || out.postalAddress ? out : undefined;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export async function handleMarketingDraftsRoute(
  request: Request,
  env: Env,
  path: string,
  deps: DraftDeps = {},
): Promise<Response | null> {
  if (!isMarketingDraftsPath(path)) return null;
  if (!isMarketingDraftsEnabled(env)) return json({ ok: false, error: 'Not found' }, 404);
  const who = await identify(request, env);
  if (who.error || !who.user) return json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401);
  if (!env.DB) return json({ ok: false, error: 'Database unavailable' }, 503);
  const user = who.user;
  const now = deps.now ? deps.now() : Date.now();
  const idMatch = path.match(/^\/marketing\/drafts\/([^/]+)$/);

  if (path === '/marketing/drafts' && request.method === 'GET') return listDrafts(request, env, user);
  if (idMatch && request.method === 'GET') return getDraft(env, user, decodeURIComponent(idMatch[1]));
  if (path === '/marketing/drafts' && request.method === 'POST') return createDraft(request, env, user, now, deps);
  if (idMatch && request.method === 'PATCH') return patchDraft(request, env, user, decodeURIComponent(idMatch[1]), now);
  return json({ ok: false, error: 'Method not allowed' }, 405);
}

/**
 * The account a draft's data lives under. A client workspace project resolves through openProject (staff and the
 * client's own viewer), exactly as create does; no project means the signed-in account.
 */
async function resolveAccount(env: Env, user: HostedIdentity, projectId: string, write: boolean): Promise<{ ok: true; accountId: string } | { ok: false; status: number; error: string }> {
  if (!projectId) return { ok: true, accountId: billingId(user) };
  const opened = await openProject(env, user, projectId, write);
  return opened.ok ? { ok: true, accountId: opened.accountId } : { ok: false, status: opened.status, error: opened.error };
}

/** Load one draft the caller may reach: found by id, then authorised through its own project. */
async function reachableDraft(env: Env, user: HostedIdentity, id: string, write: boolean): Promise<{ ok: true; row: DraftRow } | { ok: false; status: number; error: string }> {
  const row = await env.DB!.prepare(`${SELECT_DRAFT} WHERE d.asset_id = ?`).bind(id).first<DraftRow>();
  if (!row) return { ok: false, status: 404, error: 'Not found' };
  const access = await resolveAccount(env, user, row.project_id, write);
  if (!access.ok || access.accountId !== row.account_id) return { ok: false, status: access.ok ? 404 : access.status === 403 ? 403 : 404, error: access.ok ? 'Not found' : access.error };
  return { ok: true, row };
}

async function listDrafts(request: Request, env: Env, user: HostedIdentity): Promise<Response> {
  const url = new URL(request.url);
  const findingId = (url.searchParams.get('findingId') || '').trim();
  const decisionId = (url.searchParams.get('decisionId') || '').trim();
  const projectId = (url.searchParams.get('projectId') || '').trim();
  const access = await resolveAccount(env, user, projectId, false);
  if (!access.ok) return json({ ok: false, error: access.error }, access.status);
  const filters: string[] = ['d.account_id = ?', 'd.project_id = ?'];
  const binds: unknown[] = [access.accountId, projectId];
  if (findingId) {
    filters.push('d.finding_id = ?');
    binds.push(findingId);
  }
  if (decisionId) {
    filters.push('d.decision_id = ?');
    binds.push(decisionId);
  }
  const rows = await env.DB!.prepare(`${SELECT_DRAFT} WHERE ${filters.join(' AND ')} ORDER BY d.created_at DESC LIMIT 20`)
    .bind(...binds)
    .all<DraftRow>();
  return json({ ok: true, drafts: (rows.results ?? []).map(view) });
}

async function getDraft(env: Env, user: HostedIdentity, id: string): Promise<Response> {
  const found = await reachableDraft(env, user, id, false);
  if (!found.ok) return json({ ok: false, error: found.error }, found.status);
  return json({ ok: true, draft: view(found.row) });
}

async function createDraft(request: Request, env: Env, user: HostedIdentity, now: number, deps: DraftDeps): Promise<Response> {
  const read = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!read.ok) return json({ ok: false, error: read.error }, read.status);
  if (!read.value || typeof read.value !== 'object' || Array.isArray(read.value)) return json({ ok: false, error: 'Send a JSON object.' }, 400);
  const body = read.value as Record<string, unknown>;

  // Coherence rule first: no anchor, no draft, and nothing is spent.
  const findingId = typeof body.findingId === 'string' ? body.findingId.trim().slice(0, 120) : '';
  const decisionId = typeof body.decisionId === 'string' ? body.decisionId.trim().slice(0, 120) : '';
  if (!findingId && !decisionId) {
    return json(
      { ok: false, code: 'ANCHOR_REQUIRED', error: 'A draft starts from a finding or this week\'s decision. Pick one and try again.' },
      400,
    );
  }
  const kind = body.kind as DraftKind;
  if (!DRAFT_KINDS.includes(kind)) return json({ ok: false, error: `kind must be one of ${DRAFT_KINDS.join(', ')}.` }, 400);
  const channel = channelFor(kind, body.channel);
  if (!channel) return json({ ok: false, error: `Pick a channel for a ${kind.replace('_', ' ')}.`, code: 'CHANNEL_REQUIRED' }, 400);

  const byokKey = request.headers.get('x-provider-key')?.trim() || '';
  if (byokKey.length > 512) return json({ ok: false, error: 'Provider key is too long.', code: 'BAD_BYOK' }, 400);
  const byok = byokKey.length > 0;

  const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
  const billedAccountId = billingId(user);
  const access = await resolveAccount(env, user, projectId, true);
  if (!access.ok) return json({ ok: false, error: access.error }, access.status);
  const accountId = access.accountId;

  const anchor = await loadAnchor(env, accountId, findingId, decisionId);
  if (!anchor) return json({ ok: false, error: 'That finding or decision was not found.', code: 'ANCHOR_NOT_FOUND' }, 404);

  if (await isBudgetHalted(env, billedAccountId, now)) {
    return json({ ok: false, error: 'Your spending limit is reached. Raise it or wait for the next month.', code: 'BUDGET_EXHAUSTED' }, 402);
  }

  // Meter before the model runs. Only a call that never reached the model gives the free unit back.
  let quota: QuotaStatus | null = null;
  if (!byok) {
    quota = await checkHostedQuota(env, user, { bucket: 'draft' });
    if (!quota.ok) return json({ ok: false, error: quota.error || 'Draft limit reached.', code: 'DRAFT_QUOTA', limit: quota.limit, resetSec: quota.resetSec }, 429);
  }

  // Reserve the draft row before the model call. For a paid account the monthly caps are part of the same
  // INSERT ... SELECT, so parallel requests cannot all pass a check-then-insert. The row also carries the tokens
  // when the model answers with unusable text, so that call still counts.
  const id = crypto.randomUUID();
  const paid = quota?.paid === true;
  const reserved = await env.DB!.prepare(
    `INSERT INTO marketing_drafts
      (asset_id, account_id, billed_account_id, project_id, kind, channel, finding_id, decision_id, segments_json, original_segments_json,
       check_status, check_json, model, prompt_version, tokens_in, tokens_out, byok, created_at, updated_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', 'pending', '{}', '', ?, 0, 0, ?, ?, ?
     WHERE ? = 0 OR (
       (SELECT COUNT(*) FROM marketing_drafts WHERE billed_account_id = ? AND byok = 0 AND created_at >= ?) < ?
       AND (SELECT COALESCE(SUM(tokens_in + tokens_out), 0) FROM marketing_drafts WHERE billed_account_id = ? AND byok = 0 AND created_at >= ?) < ?
     )`,
  )
    .bind(
      id, accountId, billedAccountId, projectId, kind, channel, anchor.findingId, anchor.decisionId, DRAFT_PROMPT_VERSION, byok ? 1 : 0, now, now,
      paid ? 1 : 0, billedAccountId, monthStartUtc(now), positiveInt(env.DRAFT_MONTHLY_BUNDLES, 30),
      billedAccountId, monthStartUtc(now), positiveInt(env.DRAFT_MONTHLY_TOKENS, 400_000),
    )
    .run();
  if (paid && (reserved.meta?.changes ?? 0) === 0) {
    const month = await paidMonthlyAllowance(env, billedAccountId, now);
    return json({ ok: false, error: month.ok ? 'You have used this month\'s draft allowance.' : month.error, code: 'DRAFT_QUOTA_MONTHLY' }, 429);
  }

  const kit = await loadKit(env, accountId, projectId);
  const brand = await loadBrandData(env, accountId);
  const context: DraftContext = {
    email: kind === 'email' ? cleanEmail(body.email) : undefined,
    competitors: brand.competitors,
    bannedClaims: brand.bannedClaims,
  };

  const model = await callDraftModel(
    env,
    { system: DRAFT_SYSTEM_PROMPT, user: buildDraftUserMessage({ kind, channel, goal: anchor.goal, kit, bannedClaims: context.bannedClaims, evidence: anchor.evidence, now }) },
    byok ? byokKey : null,
    deps.fetcher ?? fetch,
  );
  if (!model.ok) {
    // Transport failure: no tokens were spent, so the reservation and the free unit both go back.
    await env.DB!.prepare(`DELETE FROM marketing_drafts WHERE asset_id = ?`).bind(id).run();
    await refundMeteredQuota(env, quota).catch(() => undefined);
    return json({ ok: false, error: model.error, code: 'MODEL_FAILED' }, 502);
  }
  await recordUsage(env, billedAccountId, projectId, byok, model, now);
  const parsed = parseDraftOutput(model.text, kind);
  if (!parsed.ok) {
    // Tokens were spent, so this call counts toward the quota and the monthly tokens; nothing is refunded.
    await env.DB!.prepare(`UPDATE marketing_drafts SET check_status = 'failed', model = ?, tokens_in = ?, tokens_out = ? WHERE asset_id = ?`)
      .bind(model.model, model.tokensIn, model.tokensOut, id)
      .run();
    return json({ ok: false, error: parsed.reason, code: 'MODEL_BAD_OUTPUT' }, 502);
  }

  const segments = kind === 'email' ? [...parsed.segments, ...emailFooterSegments(context.email)] : parsed.segments;
  const evaluation = evaluateDraft({ kind, channel, segments, kit, evidence: anchor.evidence, context, now });
  const title = `${FORMAT_RULES[channel].label}: ${anchor.title}`.slice(0, 300);
  const stored = JSON.stringify(segments);
  await env.DB!.batch([
    env.DB!.prepare(
      `INSERT INTO prepared_assets (id, account_id, finding_id, weekly_decision_id, kind, title, body_md, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
    ).bind(id, accountId, anchor.findingId, anchor.decisionId, kind, title, evaluation.body, now, now),
    env.DB!.prepare(
      `UPDATE marketing_drafts SET segments_json = ?, original_segments_json = ?, check_status = ?, check_json = ?, model = ?, tokens_in = ?, tokens_out = ?
       WHERE asset_id = ?`,
    ).bind(
      stored, stored, evaluation.status, JSON.stringify({ findings: evaluation.findings, format: evaluation.format, context: { email: context.email } }),
      model.model, model.tokensIn, model.tokensOut, id,
    ),
  ]);
  const row = await env.DB!.prepare(`${SELECT_DRAFT} WHERE d.asset_id = ?`).bind(id).first<DraftRow>();
  return json({ ok: true, draft: row ? view(row) : null }, 201);
}

async function recordUsage(
  env: Env,
  accountId: string,
  projectId: string,
  byok: boolean,
  model: { ok: true; tokensIn: number; tokensOut: number },
  now: number,
): Promise<void> {
  try {
    await recordCostEvent(env, {
      accountId,
      projectId: projectId || null,
      toolName: 'marketing_draft',
      provider: 'groq',
      billedCents: byok ? BYOK_PAID_CALL_COST_CENTS : HOSTED_PAID_CALL_COST_CENTS,
      creditClass: 'paid',
      source: byok ? 'byok_tokens' : 'provider_usage',
      tokensIn: model.tokensIn > 0 || model.tokensOut > 0 ? model.tokensIn : null,
      tokensOut: model.tokensIn > 0 || model.tokensOut > 0 ? model.tokensOut : null,
      now,
    });
  } catch (err) {
    console.error('[marketing-drafts] cost event failed', err instanceof Error ? err.name : 'error');
  }
}

async function patchDraft(request: Request, env: Env, user: HostedIdentity, id: string, now: number): Promise<Response> {
  const read = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!read.ok) return json({ ok: false, error: read.error }, read.status);
  const body = (read.value && typeof read.value === 'object' ? read.value : {}) as Record<string, unknown>;
  const found = await reachableDraft(env, user, id, true);
  if (!found.ok) return json({ ok: false, error: found.error }, found.status);
  const row = found.row;
  const accountId = row.account_id;

  const nextStatus = body.status;
  if (nextStatus !== undefined && nextStatus !== 'draft' && nextStatus !== 'ready' && nextStatus !== 'exported') {
    return json({ ok: false, error: 'status must be draft, ready or exported.' }, 400);
  }

  const original = parseJson<DraftSegment[]>(row.original_segments_json, []);
  let segments = parseJson<DraftSegment[]>(row.segments_json, []);
  if (body.texts !== undefined) {
    const texts = body.texts;
    if (!Array.isArray(texts) || texts.length !== segments.length || texts.some((t) => typeof t !== 'string')) {
      return json({ ok: false, error: `texts must be a list of ${segments.length} strings, one per segment.` }, 400);
    }
    const cleaned = texts.map((t) => String(t).replace(/\s+/g, ' ').trim().slice(0, 1500));
    // Segments keep their place, so edits compare against the right original. A blank one is refused, not dropped.
    if (cleaned.some((t) => t.length === 0)) return json({ ok: false, error: 'A segment cannot be blank. Edit it or leave it as written.', code: 'BLANK_SEGMENT' }, 400);
    // Only the words change. Kind, part and source stay as generated, so an edit cannot add a fact source.
    segments = segments.map((s, i) => ({ ...s, text: cleaned[i] }));
  }

  const kind = row.kind as DraftKind;
  const channel = row.channel as DraftChannel;
  const stored = parseJson<StoredCheck>(row.check_json, { findings: [], format: [], context: {} });
  const anchor = await loadAnchor(env, accountId, row.finding_id ?? '', row.decision_id ?? '');
  const kit = await loadKit(env, accountId, row.project_id);
  const brand = await loadBrandData(env, accountId);
  const context: DraftContext = { email: stored.context?.email, competitors: brand.competitors, bannedClaims: brand.bannedClaims };
  const evaluation = evaluateDraft({ kind, channel, segments, kit, evidence: anchor?.evidence ?? [], context, now });

  if ((nextStatus === 'ready' || nextStatus === 'exported') && evaluation.status === 'blocked') {
    await saveDraft(env, id, accountId, row, segments, evaluation, row.status, null, now);
    return json({ ok: false, code: 'DRAFT_BLOCKED', error: 'This draft still has blocks. Fix them or write it again.', draft: await reread(env, id) }, 409);
  }

  const status = nextStatus ?? row.status;
  let correctedHash: string | null = null;
  let corrections = 0;
  if (status === 'ready' || status === 'exported') {
    const hash = await textHash(segments);
    const changed = editedSegments(original, segments);
    if (changed.length > 0 && hash !== row.corrected_hash) {
      corrections = await recordEdits(env, accountId, anchor, kind, channel, id, changed);
      correctedHash = hash;
    }
  }
  await saveDraft(env, id, accountId, row, segments, evaluation, status, correctedHash, now);
  return json({ ok: true, corrections, draft: await reread(env, id) });
}

async function reread(env: Env, id: string) {
  const row = await env.DB!.prepare(`${SELECT_DRAFT} WHERE d.asset_id = ?`).bind(id).first<DraftRow>();
  return row ? view(row) : null;
}

async function saveDraft(
  env: Env,
  id: string,
  accountId: string,
  row: DraftRow,
  segments: DraftSegment[],
  evaluation: DraftEvaluation,
  status: string,
  correctedHash: string | null,
  now: number,
): Promise<void> {
  const stored = parseJson<StoredCheck>(row.check_json, { findings: [], format: [], context: {} });
  await env.DB!.batch([
    env.DB!.prepare(`UPDATE prepared_assets SET body_md = ?, status = ?, updated_at = ? WHERE id = ? AND account_id = ?`)
      .bind(evaluation.body, status, now, id, accountId),
    env.DB!.prepare(
      `UPDATE marketing_drafts SET segments_json = ?, check_status = ?, check_json = ?, corrected_hash = COALESCE(?, corrected_hash), updated_at = ?
       WHERE asset_id = ? AND account_id = ?`,
    ).bind(
      JSON.stringify(segments), evaluation.status,
      JSON.stringify({ findings: evaluation.findings, format: evaluation.format, context: { email: stored.context?.email } }),
      correctedHash, now, id, accountId,
    ),
  ]);
}

/**
 * Record what the owner changed as corrections (spec 0022). A correction only trains the check cases and
 * the owner's own playbook; it is never written into the constitution. A failure here never fails the edit.
 */
async function recordEdits(
  env: Env,
  accountId: string,
  anchor: Anchor | null,
  kind: DraftKind,
  channel: DraftChannel,
  assetId: string,
  changed: Array<{ before: string; after: string }>,
): Promise<number> {
  const domain = anchor?.domain || 'unknown';
  const prompt = `Marketing draft ${kind} for ${channel}: ${anchor?.title ?? 'untitled'}`;
  const sourceRefs = [`asset:${assetId}`, anchor?.findingId ? `finding:${anchor.findingId}` : '', anchor?.decisionId ? `decision:${anchor.decisionId}` : ''].filter(Boolean);
  const pairs = changed.filter((c) => c.before.trim().length >= 12 && c.after.trim().length >= 12).slice(0, MAX_CORRECTIONS_PER_EDIT);
  const candidates = pairs.length > 0 ? pairs : [{ before: changed.map((c) => c.before).join(' '), after: changed.map((c) => c.after).join(' ') }];
  let recorded = 0;
  for (const pair of candidates) {
    try {
      await recordCorrection(env, accountId, { domain, prompt, badExcerpt: pair.before, goodExcerpt: pair.after, sourceRefs }, Date.now());
      recorded += 1;
    } catch {
      /* too short, unchanged, or the corrections tables are missing: the edit still stands */
    }
  }
  return recorded;
}
