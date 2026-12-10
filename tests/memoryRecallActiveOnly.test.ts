/**
 * Recall paths outside MEMORY_RECALL_V2 use only live facts: the keyword fallback, the vector
 * search behind the old chat block and POST /memory/search, and the unified and vault readers
 * when their query fails.
 */
import { describe, expect, it, vi } from 'vitest';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';
import { recallBlock } from '../worker/memoryRecall';
import { handleMemoryRagRoute, searchActiveMemory } from '../worker/memoryRag';
import { recallUnifiedContext } from '../worker/unifiedMemoryRouter';
import { assembleMemoryVaultBundle } from '../worker/memoryVaultService';
import type { Env } from '../worker/env';
import type { HostedIdentity } from '../worker/userTypes';

type Row = { id: string; text: string; status?: string; expiresAt?: number | null; projectId?: string | null; account?: string };

function seed(rows: Row[]): SqliteD1 {
  const db = createSqliteD1();
  const insert = db.sqlite.prepare(
    `INSERT INTO memory_facts (id, account_id, text, kind, status, project_id, expires_at, created_at)
     VALUES (?, ?, ?, 'fact', ?, ?, ?, ?)`,
  );
  rows.forEach((r, i) => insert.run(r.id, r.account ?? 'acc_a', r.text, r.status ?? 'active', r.projectId ?? null, r.expiresAt ?? null, i + 1));
  return db;
}

const rows: Row[] = [
  { id: 'live', text: 'Candle shop opens at nine' },
  { id: 'gone', status: 'deleted', text: 'Candle shop old supplier Acme' },
  { id: 'replaced', status: 'superseded', text: 'Candle shop opens at ten' },
  { id: 'expired', expiresAt: 1, text: 'Candle shop sale ends Friday' },
  { id: 'project', projectId: 'p_x', text: 'Candle shop project targets Leeds' },
  { id: 'theirs', account: 'acc_b', text: 'Candle shop in Paris' },
];

const vectorEnv = (db: D1Database | null, ids: string[]) => {
  const query = vi.fn(async () => ({
    matches: ids.map((id, i) => ({ id: `acc_a:${id}`, score: 1 - i / 100, metadata: { text: 'stale index text' } })),
  }));
  const env = { DB: db, MEMORY_VECTORS: { query, upsert: async () => ({}) } } as unknown as Env;
  return { env, query };
};

describe('keyword fallback (no vector index)', () => {
  it('flag off: the chat block holds only live facts', async () => {
    const env = { DB: seed(rows) } as unknown as Env;
    const out = await recallBlock(env, 'acc_a', 'candle shop');
    expect(out.facts.sort()).toEqual(['Candle shop opens at nine', 'Candle shop project targets Leeds']);
  });
});

describe('searchActiveMemory with a vector index', () => {
  it('drops vector hits for deleted, replaced, expired and missing facts, and reads text from D1', async () => {
    const { env } = vectorEnv(seed(rows), ['gone', 'replaced', 'expired', 'missing', 'live', 'theirs']);
    const hits = await searchActiveMemory(env, 'acc_a', 'candle shop', 5);
    expect(hits.map((h) => h.id)).toEqual(['acc_a:live']);
    expect(hits[0].text).toBe('Candle shop opens at nine');
  });

  it('keeps a project fact when no project is given', async () => {
    const { env } = vectorEnv(seed(rows), ['project']);
    expect((await searchActiveMemory(env, 'acc_a', 'leeds', 5)).map((h) => h.text)).toEqual(['Candle shop project targets Leeds']);
  });

  it('asks the index for three times topK and returns at most topK, in index order', async () => {
    const many: Row[] = Array.from({ length: 12 }, (_, i) => ({ id: `f${i}`, text: `Fact ${i}`, status: i % 2 ? 'deleted' : 'active' }));
    const { env, query } = vectorEnv(seed(many), many.map((r) => r.id));
    const hits = await searchActiveMemory(env, 'acc_a', 'fact', 5);
    expect(query.mock.calls[0][1]).toMatchObject({ topK: 15 });
    expect(hits.map((h) => h.text)).toEqual(['Fact 0', 'Fact 2', 'Fact 4', 'Fact 6', 'Fact 8']);
  });

  it('never asks the index for more than 20, and POST /memory/search clamps topK to 1-20', async () => {
    const many: Row[] = Array.from({ length: 40 }, (_, i) => ({ id: `g${i}`, text: `Fact ${i}` }));
    const { env, query } = vectorEnv(seed(many), many.map((r) => r.id));
    expect(await searchActiveMemory(env, 'acc_a', 'fact', 10)).toHaveLength(10);
    expect(query.mock.calls[0][1]).toMatchObject({ topK: 20 });
    for (const [topK, expected] of [[40, 20], [0, 5], [-3, 1], ['7', 7]] as const) {
      const req = new Request('https://x/api/memory/search', { method: 'POST', body: JSON.stringify({ query: 'fact', topK }) });
      const res = await handleMemoryRagRoute(req, env, { id: 'acc_a', accountId: 'acc_a' } as HostedIdentity, '/memory/search');
      expect(res!.status).toBe(200);
      expect(((await res!.json()) as { hits: unknown[] }).hits, `topK ${topK}`).toHaveLength(expected);
    }
    expect(Math.max(...query.mock.calls.map((c) => (c[1] as { topK: number }).topK))).toBe(20);
  });

  it('leaves owner rules out of vector hits, as the keyword fallback does', async () => {
    const db = seed(rows);
    db.sqlite.prepare(`INSERT INTO memory_facts (id, account_id, text, kind, status, created_at) VALUES ('rule', 'acc_a', 'Never mention the candle recall', 'constraint', 'active', 99)`).run();
    const { env } = vectorEnv(db, ['rule', 'live']);
    expect((await searchActiveMemory(env, 'acc_a', 'candle', 5)).map((h) => h.id)).toEqual(['acc_a:live']);
  });

  it('returns nothing when there is no database to check against', async () => {
    const { env } = vectorEnv(null, ['live']);
    expect(await searchActiveMemory(env, 'acc_a', 'candle', 5)).toEqual([]);
  });

  it('flag off: the chat block uses the checked hits', async () => {
    const { env } = vectorEnv(seed(rows), ['gone', 'live']);
    const out = await recallBlock(env, 'acc_a', 'candle shop');
    expect(out.facts).toEqual(['Candle shop opens at nine']);
    expect(out.block).not.toContain('stale index text');
  });

  it('POST /memory/search returns only live facts', async () => {
    const { env } = vectorEnv(seed(rows), ['replaced', 'live']);
    const req = new Request('https://x/api/memory/search', { method: 'POST', body: JSON.stringify({ query: 'candle shop' }) });
    const res = await handleMemoryRagRoute(req, env, { id: 'acc_a', accountId: 'acc_a' } as HostedIdentity, '/memory/search');
    const body = (await res!.json()) as { hits: Array<{ text: string }> };
    expect(body.hits.map((h) => h.text)).toEqual(['Candle shop opens at nine']);
  });
});

/** The real database, except the given readers' first memory_facts query throws. */
function failingFactsQuery(db: SqliteD1, marker: RegExp): D1Database {
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === 'prepare') {
        return (sql: string) => {
          if (marker.test(sql)) throw new Error('no such column: status');
          return target.prepare(sql);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as D1Database;
}

describe('no unfiltered retry when the filtered query fails', () => {
  it('recallUnifiedContext returns no facts', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = failingFactsQuery(seed(rows), /FROM memory_facts\s+WHERE account_id = \?\s+AND \(status IS NULL/);
    const out = await recallUnifiedContext({ DB: db } as unknown as Env, { accountId: 'acc_a', query: 'candle shop' });
    expect(out.facts).toEqual([]);
    expect(warn.mock.calls.map((c) => String(c[0])).some((m) => m.includes('memory_unified_facts_failed'))).toBe(true);
    warn.mockRestore();
  });

  it('the vault bundle holds no fact leaves', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = failingFactsQuery(seed(rows), /FROM memory_facts\s+WHERE account_id = \? AND \(status IS NULL/);
    const bundle = await assembleMemoryVaultBundle({ DB: db } as unknown as Env, { accountId: 'acc_a' });
    expect(bundle.leaves.filter((l) => l.leafType === 'fact')).toEqual([]);
    expect(warn.mock.calls.map((c) => String(c[0])).some((m) => m.includes('memory_vault_facts_failed'))).toBe(true);
    warn.mockRestore();
  });

  it('without a failure both still return the live facts only', async () => {
    const db = seed(rows);
    const out = await recallUnifiedContext({ DB: db } as unknown as Env, { accountId: 'acc_a', query: 'candle shop' });
    expect(out.facts.map((f) => f.id).sort()).toEqual(['live', 'project']);
    const bundle = await assembleMemoryVaultBundle({ DB: db } as unknown as Env, { accountId: 'acc_a' });
    expect(bundle.leaves.filter((l) => l.leafType === 'fact').map((l) => l.id).sort()).toEqual(['live', 'project']);
  });
});
