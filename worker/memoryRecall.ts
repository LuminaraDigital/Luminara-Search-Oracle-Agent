/**
 * Account-memory recall: the one place that builds the memory block for a chat prompt.
 *
 * With MEMORY_RECALL_V2 on, recall is full-text search (FTS5, bm25) over the account's active
 * facts. If a vector index is configured, its hits are checked against D1 with the same filter
 * and merged by Reciprocal Rank Fusion. The result is capped by item count, characters and time,
 * so memory never crowds out the prompt or holds up a reply. Owner rules (kind 'constraint') are
 * left out because scopedMemory.ts puts them in the prompt on their own.
 *
 * The layered-memory approach (typed facts, hybrid retrieval, RRF, recall budgets) follows ideas
 * published in TencentDB Agent Memory (MIT). This file is written from scratch for Luminara.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { factIdFromVectorId, resolveVectorProvider, searchActiveMemory, searchMemoryVectors } from './memoryRag';
import { memoryLlmExtractEnabled } from './memoryExtract';
import {
  RECALL_GUIDANCE,
  isOwnerTier,
  keepInProactiveRecall,
  renderRecallLine,
  toTrustTier,
  trustLabelsEnabled,
  type TrustTier,
} from './memoryTrust';
import { flagEnabled } from './preprodFlags';
import { billingId, json, withinBudget } from './workerUtils';
import { wrapUntrustedContent } from '../utils/untrustedContent';

export type RecallBudget = { maxItems: number; maxChars: number; timeoutMs: number };
export type RecallHit = { id: string; text: string; kind: string; score: number; trustTier?: TrustTier; origin?: string };
/**
 * `facts` are the recalled texts. `honestyFacts` are the ones the reply's number check may treat
 * as the owner's: with MEMORY_TRUST_LABELS on, only facts at `chat_extracted` or above (T10).
 */
export type RecallBlock = { block: string; facts: string[]; honestyFacts: string[] };

export const DEFAULT_RECALL_BUDGET: RecallBudget = { maxItems: 5, maxChars: 1200, timeoutMs: 400 };
export const NO_RECALL: RecallBlock = { block: '', facts: [], honestyFacts: [] };

/** Standard RRF constant: higher k flattens the weight between ranks. */
export const RRF_K = 60;

const CANDIDATES_PER_LIST = 20;
/** Vector candidates with MEMORY_TRUST_LABELS on, asked for without metadata (T9). */
const VECTOR_CANDIDATES_BY_TIER = 40;
/** Share of the item cap reserved for the owner's facts: 3 of the default 5 (T9). */
const OWNER_SLOT_SHARE = 0.6;
const MAX_QUERY_TERMS = 12;
const BLOCK_HEADING = '## Account memory (retrieved)';

export function memoryRecallV2Enabled(env: Pick<Env, 'MEMORY_RECALL_V2'>): boolean {
  return flagEnabled(env.MEMORY_RECALL_V2);
}

const STOP_WORDS = new Set([
  'is', 'it', 'we', 'do', 'to', 'in', 'on', 'at', 'of', 'an', 'or', 'be', 'by', 'my', 'me', 'us',
  'so', 'if', 'no', 'up', 'as', 'go', 'am', 'he',
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'your', 'our', 'with', 'this', 'that', 'from',
  'have', 'has', 'was', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'how', 'can',
  'could', 'should', 'would', 'will', 'about', 'into', 'than', 'then', 'them', 'they', 'their',
  'there', 'these', 'those', 'does', 'did', 'just', 'like', 'also', 'any', 'all', 'some', 'get',
  'please', 'tell', 'show', 'give', 'make', 'want', 'need',
]);

/**
 * Turns free text into a safe FTS5 query: each word is a quoted string joined with OR, so user
 * text can never inject FTS operators (NEAR, *, -, column filters, parentheses). Two-letter
 * words count ("AI", "PR"). Returns null when nothing searchable is left.
 */
export function ftsQueryFromText(text: string): string | null {
  const words = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  const unique = [...new Set(words)].slice(0, MAX_QUERY_TERMS);
  if (!unique.length) return null;
  return unique.map((w) => `"${w}"`).join(' OR ');
}

/** Each item scores the sum over lists of 1 / (k + rank + 1). An item found by both lists rises. */
export function rrfMerge<T>(lists: T[][], getId: (item: T) => string, k = RRF_K): Array<T & { rrfScore: number }> {
  const merged = new Map<string, { item: T; rrfScore: number }>();
  for (const list of lists) {
    list.forEach((item, rank) => {
      const id = getId(item);
      const score = 1 / (k + rank + 1);
      const seen = merged.get(id);
      if (seen) seen.rrfScore += score;
      else merged.set(id, { item, rrfScore: score });
    });
  }
  return [...merged.values()]
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .map(({ item, rrfScore }) => ({ ...item, rrfScore }));
}

/** Keeps whole items in rank order until the item or character cap is reached. */
export function applyRecallBudget<T extends { text: string }>(hits: T[], budget: Pick<RecallBudget, 'maxItems' | 'maxChars'>): T[] {
  const out: T[] = [];
  let chars = 0;
  for (const hit of hits) {
    if (out.length >= budget.maxItems) break;
    if (chars + hit.text.length > budget.maxChars) continue;
    out.push(hit);
    chars += hit.text.length;
  }
  return out;
}

/** Which facts recall may use: this account, active, unexpired, not an owner rule, this project or none. */
const RECALLABLE = `f.account_id = ? AND f.status = 'active' AND f.kind <> 'constraint'
       AND (f.expires_at IS NULL OR f.expires_at > ?) AND (f.project_id IS NULL OR f.project_id = ?)`;

type FactRow = { id: string; text: string; kind: string | null; trust_tier?: string | null; origin?: string | null };

const OWNER_TIERS_SQL = `'owner_stated', 'owner_approved', 'chat_extracted'`;

function toHit(r: FactRow, score: number, withTrust: boolean): RecallHit {
  const hit: RecallHit = { id: r.id, text: r.text, kind: r.kind || 'fact', score };
  if (withTrust) {
    hit.trustTier = toTrustTier(r.trust_tier);
    hit.origin = r.origin ?? undefined;
  }
  return hit;
}

/** `tiers` 'owner' or 'other' splits the search by tier, so each group gets its own candidates (T9). */
async function ftsHits(
  db: D1Database,
  accountId: string,
  query: string,
  projectId: string | null,
  tiers?: 'owner' | 'other',
): Promise<RecallHit[]> {
  const match = ftsQueryFromText(query);
  if (!match) return [];
  const tierFilter = tiers ? ` AND f.trust_tier ${tiers === 'owner' ? 'IN' : 'NOT IN'} (${OWNER_TIERS_SQL})` : '';
  const trustColumns = tiers ? ', f.trust_tier AS trust_tier, f.origin AS origin' : '';
  const rows = await db
    .prepare(
      `SELECT f.id AS id, f.text AS text, f.kind AS kind${trustColumns}, bm25(memory_facts_fts) AS rank
       FROM memory_facts_fts
       JOIN memory_facts f ON f.id = memory_facts_fts.fact_id
       WHERE memory_facts_fts MATCH ? AND ${RECALLABLE}${tierFilter}
       ORDER BY rank
       LIMIT ?`,
    )
    .bind(match, accountId, Date.now(), projectId, CANDIDATES_PER_LIST)
    .all<FactRow & { rank: number }>();
  // bm25 is lower-is-better; flip the sign so a bigger score means a better match.
  return (rows.results || []).map((r) => toHit(r, -r.rank, Boolean(tiers)));
}

/**
 * Vector hits, kept only if the fact is still recallable in D1 (same filter as full-text search),
 * with text and kind read from D1 rather than from index metadata. Empty without a vector index.
 */
async function vectorHits(
  env: Env,
  db: D1Database,
  accountId: string,
  query: string,
  projectId: string | null,
  withTrust = false,
): Promise<RecallHit[]> {
  if (resolveVectorProvider(env) === 'none') return [];
  const wanted = withTrust ? VECTOR_CANDIDATES_BY_TIER : CANDIDATES_PER_LIST;
  const found = await searchMemoryVectors(env, accountId, query, wanted, { idsOnly: withTrust });
  const ids = found.map((h) => factIdFromVectorId(accountId, h.id));
  if (!ids.length) return [];
  const trustColumns = withTrust ? ', f.trust_tier AS trust_tier, f.origin AS origin' : '';
  const rows = await db
    .prepare(`SELECT f.id AS id, f.text AS text, f.kind AS kind${trustColumns} FROM memory_facts f WHERE f.id IN (${ids.map(() => '?').join(',')}) AND ${RECALLABLE}`)
    .bind(...ids, accountId, Date.now(), projectId)
    .all<FactRow>();
  const byId = new Map((rows.results || []).map((r) => [r.id, r]));
  return ids.flatMap((id, rank) => {
    const row = byId.get(id);
    return row ? [toHit({ ...row, id }, withTrust ? found[rank].score : wanted - rank, withTrust)] : [];
  });
}

/**
 * T9: up to 60% of the item cap goes to owner-tier facts, the rest to other tiers, and a
 * slot one group cannot fill goes to the other. An owner fact found only by vector search must
 * score at or above that search's median to take a slot. Returns the chosen hits in RRF order.
 */
export function fillTrustSlots(
  ranked: Array<RecallHit & { rrfScore: number }>,
  relevant: (hit: RecallHit) => boolean,
  maxItems: number,
): Array<RecallHit & { rrfScore: number }> {
  const owner = ranked.filter((h) => h.trustTier && isOwnerTier(h.trustTier) && relevant(h));
  const other = ranked.filter((h) => !(h.trustTier && isOwnerTier(h.trustTier)));
  const ownerSlots = Math.ceil(maxItems * OWNER_SLOT_SHARE);
  let ownerCount = Math.min(ownerSlots, owner.length);
  let otherCount = Math.min(Math.max(0, maxItems - ownerSlots), other.length);
  const spare = () => maxItems - ownerCount - otherCount;
  ownerCount += Math.min(spare(), owner.length - ownerCount);
  otherCount += Math.min(spare(), other.length - otherCount);
  const chosen = new Set([...owner.slice(0, ownerCount), ...other.slice(0, otherCount)]);
  return ranked.filter((h) => chosen.has(h));
}

function median(values: number[]): number {
  if (!values.length) return Number.POSITIVE_INFINITY;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Labelled recall (MEMORY_TRUST_LABELS): tier-split candidates, T8 filters and T9 slots. */
async function recallWithTrust(env: Env, db: D1Database, accountId: string, query: string, projectId: string | null, budget: RecallBudget) {
  const logged = (event: string) => (err: unknown): RecallHit[] => {
    console.warn(JSON.stringify({ event, error: String(err) }));
    return [];
  };
  const [ftsOwner, ftsOther, vec] = await Promise.all([
    ftsHits(db, accountId, query, projectId, 'owner').catch(logged('memory_recall_fts_failed')),
    ftsHits(db, accountId, query, projectId, 'other').catch(logged('memory_recall_fts_failed')),
    vectorHits(env, db, accountId, query, projectId, true).catch(logged('memory_recall_vector_failed')),
  ]);
  const keep = (hits: RecallHit[]) => hits.filter((h) => keepInProactiveRecall({ text: h.text, trustTier: h.trustTier ?? 'unknown', origin: h.origin }));
  const [owned, others, vectors] = [keep(ftsOwner), keep(ftsOther), keep(vec)];
  const ftsIds = new Set([...owned, ...others].map((h) => h.id));
  const floor = median(vectors.map((h) => h.score));
  const vectorScore = new Map(vectors.map((h) => [h.id, h.score]));
  const relevant = (h: RecallHit) => ftsIds.has(h.id) || (vectorScore.get(h.id) ?? Number.NEGATIVE_INFINITY) >= floor;
  // The two full-text lists are ranked separately, so each is its own RRF list.
  const ranked = rrfMerge([owned, others, vectors], (h) => h.id);
  const chosen = fillTrustSlots(ranked, relevant, budget.maxItems).map(({ rrfScore, ...hit }) => ({ ...hit, score: rrfScore }));
  // The character cap takes the owner's facts first, so long agent facts cannot push them out;
  // the kept lines are then shown in rank order.
  const isOwner = (h: RecallHit) => Boolean(h.trustTier && isOwnerTier(h.trustTier));
  const kept = new Set(applyRecallBudget([...chosen.filter(isOwner), ...chosen.filter((h) => !isOwner(h))], budget));
  return chosen.filter((h) => kept.has(h));
}

/**
 * Ranked memory for one account and, when given, one project. Facts with no project apply to
 * every project. Never throws: an error or a timeout gives an empty list, and both are logged.
 */
export async function recallMemory(
  env: Env,
  accountId: string,
  query: string,
  opts: { projectId?: string | null; budget?: Partial<RecallBudget> } = {},
): Promise<RecallHit[]> {
  const db = env.DB;
  if (!db) return [];
  const budget = { ...DEFAULT_RECALL_BUDGET, ...opts.budget };
  const projectId = opts.projectId ?? null;
  const logged = (event: string) => (err: unknown): RecallHit[] => {
    console.warn(JSON.stringify({ event, error: String(err) }));
    return [];
  };
  const work = trustLabelsEnabled(env)
    ? recallWithTrust(env, db, accountId, query, projectId, budget)
    : Promise.all([
    ftsHits(db, accountId, query, projectId).catch(logged('memory_recall_fts_failed')),
    vectorHits(env, db, accountId, query, projectId).catch(logged('memory_recall_vector_failed')),
      ]).then(([fts, vec]) =>
        applyRecallBudget(
          rrfMerge([fts, vec], (h) => h.id).map(({ rrfScore, ...hit }) => ({ ...hit, score: rrfScore })),
          budget,
        ),
      );
  const hits = await withinBudget<RecallHit[] | null>(work, budget.timeoutMs, null);
  if (hits === null) {
    console.warn(JSON.stringify({ event: 'memory_recall_timeout', timeoutMs: budget.timeoutMs }));
    return [];
  }
  return hits;
}

/** The labelled memory block (MEMORY_TRUST_LABELS): one label per line, guidance above the fence (T7, T11). */
function labelledBlock(hits: Array<{ text: string; kind: string; trustTier: TrustTier; origin?: string | null }>, fence?: { nonce: true; maxChars: number }): RecallBlock {
  if (!hits.length) return NO_RECALL;
  const lines = hits.map((h, i) => renderRecallLine(i + 1, h)).join('\n');
  return {
    block: `${BLOCK_HEADING}\n${RECALL_GUIDANCE}\n${wrapUntrustedContent('ACCOUNT_MEMORY', lines, fence)}`,
    facts: hits.map((h) => h.text),
    honestyFacts: hits.filter((h) => isOwnerTier(h.trustTier)).map((h) => h.text),
  };
}

/** Trust columns for keyword or vector hits from the V2-off path; a hit with no live row is dropped. */
async function withTrustColumns(
  env: Env,
  accountId: string,
  hits: Array<{ id: string; text: string }>,
): Promise<Array<{ text: string; kind: string; trustTier: TrustTier; origin: string | null }>> {
  if (!env.DB || !hits.length) return [];
  const ids = hits.map((h) => factIdFromVectorId(accountId, h.id));
  const rows = await env.DB.prepare(
    `SELECT id, kind, trust_tier, origin FROM memory_facts WHERE account_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
  )
    .bind(accountId, ...ids)
    .all<{ id: string; kind: string | null; trust_tier: string | null; origin: string | null }>();
  const byId = new Map((rows.results || []).map((r) => [r.id, r]));
  return hits.flatMap((h, i) => {
    const row = byId.get(ids[i]);
    return row ? [{ text: h.text, kind: row.kind || 'fact', trustTier: toTrustTier(row.trust_tier), origin: row.origin }] : [];
  });
}

/**
 * The memory block for a chat prompt and the facts in it. Recall V2 on: ranked lines
 * `N. [kind] text`, no scores, in a nonce fence because the stored text came from users. V2 off:
 * the earlier keyword path. With MEMORY_TRUST_LABELS on, each line also says where the fact came
 * from, web and audit text and outside agents' instructions are left out, and `honestyFacts`
 * holds only the owner's facts. With it off, the block is exactly as before.
 */
export async function recallBlock(
  env: Env,
  accountId: string,
  query: string,
  opts: { projectId?: string | null } = {},
): Promise<RecallBlock> {
  const labels = trustLabelsEnabled(env);
  if (memoryRecallV2Enabled(env)) {
    const hits = await recallMemory(env, accountId, query, opts);
    // Success counts, so logs show recall working (no text, no account id).
    console.log(JSON.stringify({ event: 'memory_recall', hits: hits.length }));
    if (!hits.length) return NO_RECALL;
    const fence = { nonce: true as const, maxChars: DEFAULT_RECALL_BUDGET.maxChars + 200 };
    if (labels) {
      return labelledBlock(hits.map((h) => ({ ...h, trustTier: h.trustTier ?? 'unknown' })), fence);
    }
    const lines = hits.map((h, i) => `${i + 1}. [${h.kind}] ${h.text}`).join('\n');
    const facts = hits.map((h) => h.text);
    return {
      block: `${BLOCK_HEADING}\n${wrapUntrustedContent('ACCOUNT_MEMORY', lines, fence)}`,
      facts,
      honestyFacts: facts,
    };
  }
  const hits = await searchActiveMemory(env, accountId, query, 5);
  if (!hits.length) return NO_RECALL;
  if (labels) {
    const labelled = (await withTrustColumns(env, accountId, hits)).filter(keepInProactiveRecall);
    const block = labelledBlock(labelled);
    return block.block ? { ...block, block: block.block.trim() } : NO_RECALL;
  }
  const lines = hits.map((h, i) => `${i + 1}. (${h.score.toFixed(2)}) ${h.text}`).join('\n');
  const facts = hits.map((h) => h.text);
  // Memory may contain attacker-influenced chat extracts; fence before system prompt merge.
  return { block: `${BLOCK_HEADING}\n${wrapUntrustedContent('ACCOUNT_MEMORY', lines)}`.trim(), facts, honestyFacts: facts };
}

/**
 * POST /api/memory/context for any signed-in plan: the memory block the web app's own chat adds
 * to its prompt (the server Oracle chat adds it itself), and whether the app should send the
 * user's message to /api/memory/extract afterwards. With MEMORY_RECALL_V2 off the block is
 * empty, so nothing changes; `recall` and `extract` report the two flags, so the app can stop
 * asking while both are off.
 */
export async function handleMemoryContextRoute(request: Request, env: Env, user: HostedIdentity): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as { query?: unknown };
  const query = typeof body.query === 'string' ? body.query.trim().slice(0, 2000) : '';
  if (!query) return json({ ok: false, error: 'query required' }, 400);
  const recall = memoryRecallV2Enabled(env);
  const { block, facts } = recall ? await recallBlock(env, billingId(user), query) : NO_RECALL;
  return json({ ok: true, block, facts, recall, extract: memoryLlmExtractEnabled(env) });
}
