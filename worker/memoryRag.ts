/**
 * Luminara memory vector adapter + chat→facts pipeline (Workers).
 * Flow inspired by mem0 / oracle-vector-store adapters; Azure + GCP + CF Vectorize.
 * No vendored third-party business code.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { billingId, json, sha256Hex } from './workerUtils';
import type { TrustStamp } from './memoryTrust';
import { NO_ACTIVE_FACT_TWIN } from './memoryTrustedWrites';

export type VectorProvider = 'vectorize' | 'azure' | 'gcp' | 'none';

export type MemoryHistoryEvent = 'ADD' | 'UPDATE' | 'DELETE' | 'NONE';

export type MemoryVectorHit = {
  id: string;
  score: number;
  text: string;
  metadata?: Record<string, unknown>;
};

/** D1 append-only history so vector backends are not the sole record. */
export async function appendMemoryHistory(
  env: Env,
  opts: {
    accountId: string;
    memoryFactId?: string | null;
    event: MemoryHistoryEvent;
    text?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  if (!env.DB) return;
  try {
    await env.DB.prepare(
      `INSERT INTO memory_history (id, account_id, memory_fact_id, event, text_snapshot, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        opts.accountId,
        opts.memoryFactId || null,
        opts.event,
        (opts.text || '').slice(0, 2000),
        JSON.stringify(opts.metadata || {}),
        Date.now(),
      )
      .run();
  } catch {
    /* history must not block memory writes */
  }
}

/** Best-effort remote vector wipe for privacy erasure (fan-out processor). */
export async function deleteAccountMemoryVectors(env: Env, accountId: string): Promise<number> {
  if (!env.DB) return 0;
  const rows = await env.DB.prepare(
    `SELECT id, vector_id, embedding_provider FROM memory_facts WHERE account_id = ? AND vector_id IS NOT NULL`,
  )
    .bind(accountId)
    .all<{ id: string; vector_id: string; embedding_provider: string | null }>();
  let n = 0;
  for (const row of rows.results || []) {
    try {
      if (env.MEMORY_VECTORS && row.vector_id) {
        if (typeof env.MEMORY_VECTORS.deleteByIds === 'function') {
          await env.MEMORY_VECTORS.deleteByIds([row.vector_id]);
        }
      }
      // Azure / GCP: best-effort document delete by id when configured.
      if (row.embedding_provider === 'azure' && env.AZURE_AI_SEARCH_ENDPOINT && env.AZURE_AI_SEARCH_KEY && env.AZURE_AI_SEARCH_INDEX) {
        const endpoint = env.AZURE_AI_SEARCH_ENDPOINT.replace(/\/$/, '');
        const safeId = row.vector_id.replace(/[^a-zA-Z0-9_-]/g, '_');
        await fetch(
          `${endpoint}/indexes/${env.AZURE_AI_SEARCH_INDEX}/docs/index?api-version=2024-07-01`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'api-key': env.AZURE_AI_SEARCH_KEY,
            },
            body: JSON.stringify({ value: [{ '@search.action': 'delete', id: safeId }] }),
          },
        );
      }
      await appendMemoryHistory(env, {
        accountId,
        memoryFactId: row.id,
        event: 'DELETE',
        metadata: { reason: 'privacy_erase', vectorId: row.vector_id },
      });
      n += 1;
    } catch {
      /* continue fan-out */
    }
  }
  return n;
}

export function resolveVectorProvider(env: Env): VectorProvider {
  if (env.MEMORY_VECTORS) return 'vectorize';
  if (env.AZURE_AI_SEARCH_ENDPOINT && env.AZURE_AI_SEARCH_KEY && env.AZURE_AI_SEARCH_INDEX) return 'azure';
  if (env.GCP_VERTEX_VECTOR_ENDPOINT && env.GCP_VERTEX_ACCESS_TOKEN) return 'gcp';
  return 'none';
}

/** Very small local embedding stand-in when no remote embedder is configured. */
export function hashEmbed(text: string, dims = 32): number[] {
  const out = new Array<number>(dims).fill(0);
  const enc = new TextEncoder().encode(text.toLowerCase());
  for (let i = 0; i < enc.length; i++) {
    out[i % dims] += enc[i] / 255;
  }
  const norm = Math.sqrt(out.reduce((s, v) => s + v * v, 0)) || 1;
  return out.map((v) => Number((v / norm).toFixed(6)));
}

async function remoteEmbed(env: Env, text: string): Promise<number[]> {
  // Prefer Cloudflare Workers AI when bound; else hashed local vector.
  const ai = (env as Env & { AI?: { run: (model: string, input: { text: string[] }) => Promise<{ data?: number[][] }> } }).AI;
  if (ai) {
    try {
      const res = await ai.run('@cf/baai/bge-base-en-v1.5', { text: [text.slice(0, 2000)] });
      const vec = res?.data?.[0];
      if (Array.isArray(vec) && vec.length) return vec;
    } catch {
      /* fall through */
    }
  }
  return hashEmbed(text, 64);
}

export async function upsertMemoryVector(
  env: Env,
  accountId: string,
  factId: string,
  text: string,
  metadata: Record<string, unknown> = {},
): Promise<{ provider: VectorProvider; vectorId: string | null }> {
  const provider = resolveVectorProvider(env);
  // Memory embeddings are off until a vector index is configured (V decision 3). Workers AI is
  // bound for the chat fallback only, so with no index nothing is embedded.
  if (provider === 'none') return { provider: 'none', vectorId: null };
  const vectorId = `${accountId}:${factId}`;
  const values = await remoteEmbed(env, text);
  const meta = { accountId, factId, text: text.slice(0, 500), ...metadata };

  if (provider === 'vectorize' && env.MEMORY_VECTORS) {
    await env.MEMORY_VECTORS.upsert([{ id: vectorId, values, metadata: meta }]);
    return { provider, vectorId };
  }

  if (provider === 'azure') {
    const endpoint = env.AZURE_AI_SEARCH_ENDPOINT!.replace(/\/$/, '');
    const index = env.AZURE_AI_SEARCH_INDEX!;
    const url = `${endpoint}/indexes/${index}/docs/index?api-version=2024-07-01`;
    await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'api-key': env.AZURE_AI_SEARCH_KEY!,
      },
      body: JSON.stringify({
        value: [
          {
            '@search.action': 'mergeOrUpload',
            id: vectorId.replace(/[^a-zA-Z0-9_-]/g, '_'),
            content: text,
            accountId,
            embedding: values,
          },
        ],
      }),
    });
    return { provider, vectorId };
  }

  if (provider === 'gcp') {
    await fetch(env.GCP_VERTEX_VECTOR_ENDPOINT!, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${env.GCP_VERTEX_ACCESS_TOKEN}`,
      },
      body: JSON.stringify({
        datapoints: [{ datapointId: vectorId, featureVector: values, restricts: [{ namespace: 'account', allowList: [accountId] }] }],
      }),
    });
    return { provider, vectorId };
  }

  return { provider: 'none', vectorId: null };
}

/**
 * Writes the vector after the row is saved and records it on the row. A vector error leaves the
 * row saved (still found by keyword search) and is logged.
 */
export async function attachMemoryVector(
  env: Env,
  accountId: string,
  factId: string,
  text: string,
  meta: Record<string, unknown>,
): Promise<string> {
  try {
    const vector = await upsertMemoryVector(env, accountId, factId, text, meta);
    if (vector.provider !== 'none' && env.DB) {
      await env.DB.prepare(
        `UPDATE memory_facts SET embedding_provider = ?, vector_id = ? WHERE id = ? AND account_id = ?`,
      )
        .bind(vector.provider, vector.vectorId, factId, accountId)
        .run();
    }
    return vector.provider;
  } catch (err) {
    console.warn(JSON.stringify({ event: 'memory_vector_write_failed', error: String(err) }));
    return 'none';
  }
}

/** Most hits a memory search returns, and most a Vectorize query with metadata may ask for. */
export const MAX_SEARCH_TOP_K = 20;

/** A fact that is still live: not deleted or replaced, and not expired. Binds `now`. */
const ACTIVE_FACT = `(status IS NULL OR status = 'active') AND (expires_at IS NULL OR expires_at > ?)`;

/** Vector ids are `${accountId}:${factId}` (Azure stores ':' as '_'). */
export function factIdFromVectorId(accountId: string, vectorId: string): string {
  for (const prefix of [`${accountId}:`, `${accountId.replace(/[^a-zA-Z0-9_-]/g, '_')}_`]) {
    if (vectorId.startsWith(prefix)) return vectorId.slice(prefix.length);
  }
  return vectorId;
}

/**
 * Memory search for prompts and the search API: only live facts. A vector index can still hold
 * a fact after it was deleted, replaced or expired, so each vector hit is checked in D1 and its
 * text read from D1. Owner rules are left out, as in the keyword fallback. Asks the index for
 * extra hits, up to Vectorize's limit of 20 when metadata is returned, so `topK` can remain.
 */
export async function searchActiveMemory(
  env: Env,
  accountId: string,
  query: string,
  topK = 5,
): Promise<MemoryVectorHit[]> {
  if (resolveVectorProvider(env) === 'none') return searchMemoryVectors(env, accountId, query, topK);
  if (!env.DB) return [];
  const hits = await searchMemoryVectors(env, accountId, query, Math.min(MAX_SEARCH_TOP_K, topK * 3));
  const ids = hits.map((h) => factIdFromVectorId(accountId, h.id));
  if (!ids.length) return [];
  const rows = await env.DB.prepare(
    `SELECT id, text FROM memory_facts
     WHERE id IN (${ids.map(() => '?').join(',')}) AND account_id = ? AND kind <> 'constraint' AND ${ACTIVE_FACT}`,
  )
    .bind(...ids, accountId, Date.now())
    .all<{ id: string; text: string }>();
  const textById = new Map((rows.results || []).map((r) => [r.id, r.text]));
  const out: MemoryVectorHit[] = [];
  hits.forEach((hit, i) => {
    const text = textById.get(ids[i]);
    if (text !== undefined && out.length < topK) out.push({ id: hit.id, score: hit.score, text });
  });
  return out;
}

/** Raw search of the vector index, or a keyword search of live D1 facts with no index. */
export async function searchMemoryVectors(
  env: Env,
  accountId: string,
  query: string,
  topK = 5,
  opts: { idsOnly?: boolean } = {},
): Promise<MemoryVectorHit[]> {
  const provider = resolveVectorProvider(env);
  // With no vector index the keyword search at the end needs no vector, so nothing is embedded.
  const values = provider === 'none' ? [] : await remoteEmbed(env, query);

  if (provider === 'vectorize' && env.MEMORY_VECTORS) {
    const res = await env.MEMORY_VECTORS.query(values, {
      topK,
      // Vectorize returns at most 20 matches with metadata and more without it; a caller that
      // re-reads the text from D1 asks for ids only.
      returnMetadata: opts.idsOnly ? 'none' : 'all',
      filter: { accountId },
    });
    return (res.matches || []).map((m) => ({
      id: m.id,
      score: m.score,
      text: String((m.metadata as { text?: string } | null)?.text || ''),
      metadata: (m.metadata as Record<string, unknown>) || {},
    }));
  }

  if (provider === 'azure') {
    const endpoint = env.AZURE_AI_SEARCH_ENDPOINT!.replace(/\/$/, '');
    const index = env.AZURE_AI_SEARCH_INDEX!;
    const url = `${endpoint}/indexes/${index}/docs/search?api-version=2024-07-01`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'api-key': env.AZURE_AI_SEARCH_KEY!,
      },
      body: JSON.stringify({
        vectorQueries: [{ kind: 'vector', vector: values, fields: 'embedding', k: topK }],
        filter: `accountId eq '${accountId.replace(/'/g, '')}'`,
        select: 'id,content',
      }),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { value?: Array<{ id: string; content?: string; '@search.score'?: number }> };
    return (data.value || []).map((v) => ({
      id: v.id,
      score: v['@search.score'] || 0,
      text: v.content || '',
    }));
  }

  if (provider === 'gcp') {
    const res = await fetch(env.GCP_VERTEX_VECTOR_ENDPOINT!, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${env.GCP_VERTEX_ACCESS_TOKEN}`,
      },
      body: JSON.stringify({
        query: {
          datapoint: {
            featureVector: values,
            restricts: [{ namespace: 'account', allowList: [accountId] }],
          },
        },
        neighborCount: topK,
      }),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { nearestNeighbors?: Array<{ datapoint?: { datapointId?: string }; distance?: number }> };
    const prefix = `${accountId}:`;
    return (data.nearestNeighbors || [])
      .map((n) => ({
        id: n.datapoint?.datapointId || '',
        score: 1 - (n.distance || 0),
        text: '',
      }))
      .filter((hit) => hit.id.startsWith(prefix));
  }

  // Fallback: recent active D1 facts, keyword overlap.
  if (!env.DB) return [];
  const rows = await env.DB.prepare(
    `SELECT id, text FROM memory_facts
     WHERE account_id = ? AND kind <> 'constraint' AND ${ACTIVE_FACT}
     ORDER BY created_at DESC LIMIT 50`,
  )
    .bind(accountId, Date.now())
    .all<{ id: string; text: string }>();
  const q = query.toLowerCase();
  return (rows.results || [])
    .map((r) => {
      const t = r.text.toLowerCase();
      const score = q.split(/\s+/).filter(Boolean).reduce((s, w) => s + (t.includes(w) ? 1 : 0), 0);
      return { id: r.id, score, text: r.text };
    })
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

export type ChatFactCandidate = { kind: string; text: string; confidence: number };

export type StoreChatFactsResult = { extractionIds: string[]; stored: number; duplicates: number };

/** Auto-stored chat facts per account per day. Anything over this waits as pending. */
export const CHAT_FACTS_DAILY_CAP = 50;
const AUTO_STORE_CONFIDENCE = 0.7;
const EVENT_FACT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Dedupe key for a fact in a scope: project | domain | normalised text. Owner rules
 * (scopedMemory.rememberConstraint) and chat facts use this same key, so they dedupe together.
 */
export function memoryContentKey(scope: { projectId?: string | null; domain?: string | null }, text: string): Promise<string> {
  return sha256Hex(`${scope.projectId || ''}|${scope.domain || ''}|${text.toLowerCase().replace(/\s+/g, ' ')}`);
}

/**
 * The one write path for facts taken from a chat message, used by the regex extractor here and
 * the model extractor (memoryExtract.ts). For each candidate:
 * - the same text in the same scope is logged as NONE and not stored again;
 * - a confident one is stored, and its fact, history and extraction rows go in one batch;
 * - anything else, or anything over the daily cap, is filed as pending.
 * An `event` fact expires after 30 days.
 */
export async function storeChatFacts(
  env: Env,
  accountId: string,
  candidates: ChatFactCandidate[],
  opts: {
    sessionId?: string;
    turnId?: string;
    projectId?: string | null;
    autoStore?: boolean;
    extractor: 'regex' | 'model';
    trust: TrustStamp;
  },
): Promise<StoreChatFactsResult> {
  const result: StoreChatFactsResult = { extractionIds: [], stored: 0, duplicates: 0 };
  if (!env.DB || !candidates.length) return result;
  const db = env.DB;
  const projectId = opts.projectId ?? null;
  const now = Date.now();
  const keys = await Promise.all(candidates.map((c) => memoryContentKey({ projectId }, c.text)));
  const storedToday = opts.autoStore
    ? ((await db
        .prepare(`SELECT COUNT(*) AS n FROM memory_facts WHERE account_id = ? AND source = 'chat' AND created_at >= ?`)
        .bind(accountId, now - DAY_MS)
        .first<{ n: number }>())?.n ?? 0)
    : 0;
  let room = Math.max(0, CHAT_FACTS_DAILY_CAP - storedToday);

  for (const [i, c] of candidates.entries()) {
    const contentSha256 = keys[i];
    const existing = await db
      .prepare(`SELECT id FROM memory_facts WHERE account_id = ? AND content_sha256 = ? AND status = 'active' LIMIT 1`)
      .bind(accountId, contentSha256)
      .first<{ id: string }>();
    if (existing) {
      result.duplicates += 1;
      await appendMemoryHistory(env, {
        accountId,
        memoryFactId: existing.id,
        event: 'NONE',
        text: c.text,
        metadata: { source: 'chat', extractor: opts.extractor, reason: 'duplicate' },
      });
      continue;
    }

    const extractionId = crypto.randomUUID();
    const store = Boolean(opts.autoStore) && c.confidence >= AUTO_STORE_CONFIDENCE && room > 0;
    if (!store) {
      await db
        .prepare(
          `INSERT INTO memory_chat_extractions
            (id, account_id, session_id, source_turn_id, fact_text, confidence, status, memory_fact_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?)`,
        )
        .bind(extractionId, accountId, opts.sessionId || null, opts.turnId || null, c.text, c.confidence, now)
        .run();
      result.extractionIds.push(extractionId);
      continue;
    }

    const factId = `mem_${now.toString(36)}_${crypto.randomUUID().slice(0, 8)}`;
    // The duplicate check sits inside the INSERT, so the same fact extracted twice at the same
    // moment is stored once (MT3b). The vector follows the row, so a lost race leaves no vector.
    const inserted = await db
      .prepare(
        `INSERT INTO memory_facts (
          id, account_id, project_id, kind, text, source, importance, confidence, content_sha256,
          status, expires_at, created_at, updated_at, embedding_provider, vector_id, metadata_json,
          trust_tier, origin
        ) SELECT ?, ?, ?, ?, ?, 'chat', 0.5, ?, ?, 'active', ?, ?, ?, NULL, NULL, ?, ?, ?
          WHERE ${NO_ACTIVE_FACT_TWIN}`,
      )
      .bind(
        factId,
        accountId,
        projectId,
        c.kind,
        c.text,
        c.confidence,
        contentSha256,
        c.kind === 'event' ? now + EVENT_FACT_TTL_MS : null,
        now,
        now,
        JSON.stringify({ sessionId: opts.sessionId || null, extractor: opts.extractor }),
        opts.trust.tier,
        opts.trust.origin,
        accountId,
        contentSha256,
      )
      .run();
    if (Number(inserted.meta?.changes ?? 0) === 0) {
      result.duplicates += 1;
      continue;
    }
    room -= 1;
    const provider = await attachMemoryVector(env, accountId, factId, c.text, { source: 'chat', kind: c.kind });
    await db.batch([
      db
        .prepare(
          `INSERT INTO memory_history (id, account_id, memory_fact_id, event, text_snapshot, metadata_json, created_at)
           VALUES (?, ?, ?, 'ADD', ?, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          accountId,
          factId,
          c.text.slice(0, 2000),
          JSON.stringify({ source: 'chat', extractor: opts.extractor, kind: c.kind, confidence: c.confidence, provider }),
          now,
        ),
      db
        .prepare(
          `INSERT INTO memory_chat_extractions
            (id, account_id, session_id, source_turn_id, fact_text, confidence, status, memory_fact_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'stored', ?, ?)`,
        )
        .bind(extractionId, accountId, opts.sessionId || null, opts.turnId || null, c.text, c.confidence, factId, now),
    ]);
    result.stored += 1;
    result.extractionIds.push(extractionId);
  }
  return result;
}

/**
 * The message's sentences, with questions left out: only these can become facts. A sentence ends
 * at . ! or ? followed by a space, or at a line break, so "£1.50" and "v2.0" stay whole.
 */
export function assertedSentences(message: string): string[] {
  return message
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s && !s.endsWith('?'));
}

/** Regex extractor: durable preference and brand lines. The fallback when no model answers. */
export function regexFactCandidates(message: string): ChatFactCandidate[] {
  const candidates: ChatFactCandidate[] = [];
  const lines = assertedSentences(message)
    .map((s) => s.replace(/[.!]+$/, '').trim())
    .filter((s) => s.length > 12);
  for (const line of lines.slice(0, 8)) {
    if (/\b(prefer|always|never|our brand|we are|competitor|located|serves)\b/.test(line.toLowerCase())) {
      candidates.push({ kind: 'fact', text: line.slice(0, 500), confidence: 0.72 });
    }
  }
  return candidates;
}

export async function handleMemoryRagRoute(
  request: Request,
  env: Env,
  user: HostedIdentity,
  path: string,
): Promise<Response | null> {
  if (path === '/memory/search' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { query?: string; topK?: number };
    if (!body.query) return json({ ok: false, error: 'query required' }, 400);
    const requested = Math.floor(Number(body.topK) || 5);
    const topK = Math.min(MAX_SEARCH_TOP_K, Math.max(1, requested));
    const hits = await searchActiveMemory(env, billingId(user), body.query, topK);
    return json({ ok: true, provider: resolveVectorProvider(env), hits });
  }
  return null;
}
