/**
 * Removed facts stay out of recall, end to end through the real Worker. The owner signs in
 * (Telegram initData), saves facts, replaces one and deletes one through the app's own routes,
 * then searches and recalls. No environment binds a vector index today, so the keyword path is
 * the live one; a second run adds a stand-in index that still holds replaced facts.
 * Set PROOF_OUT to a file path to write every request and response there.
 */
import { createHmac } from 'node:crypto';
import { appendFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import worker from '../worker/index';
import type { Env } from '../worker/index';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';

const botToken = '123456:MEMORY_RECALL_E2E';
const OWNER = 99101;
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
const proofOut = process.env.PROOF_OUT;

function signInitData(userId: number): string {
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: userId, first_name: 'Owner' }),
  };
  const dcs = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const p = new URLSearchParams(fields);
  p.set('hash', createHmac('sha256', secret).update(dcs).digest('hex'));
  return p.toString();
}

/** Vectorize stand-in: keeps every vector until deleteByIds, and returns all of an account's. */
function fakeVectorIndex() {
  const vectors = new Map<string, { id: string; metadata: Record<string, unknown> }>();
  return {
    upsert: async (items: Array<{ id: string; metadata?: Record<string, unknown> }>) => {
      for (const item of items) vectors.set(item.id, { id: item.id, metadata: item.metadata || {} });
      return {};
    },
    deleteByIds: async (ids: string[]) => {
      for (const id of ids) vectors.delete(id);
      return {};
    },
    query: async (_values: number[], opts: { topK: number; filter?: { accountId?: string } }) => ({
      matches: [...vectors.values()]
        .filter((v) => !opts.filter?.accountId || v.id.startsWith(`${opts.filter.accountId}:`))
        .slice(0, opts.topK)
        .map((v, i) => ({ id: v.id, score: 1 - i / 100, metadata: v.metadata })),
    }),
  };
}

function makeEnv(withIndex: boolean): Env & { DB: SqliteD1 } {
  const store = new Map<string, string>([[`sub:${OWNER}`, JSON.stringify({ plan: 'growth', expiresAt: Date.now() + 86400_000 })]]);
  const kv = {
    get: async (key: string, type?: string) => {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === 'json' ? JSON.parse(v) : v;
    },
    put: async (key: string, value: string) => void store.set(key, value),
    delete: async (key: string) => void store.delete(key),
    list: async () => ({ keys: [] as { name: string }[], list_complete: true, cacheStatus: null }),
  };
  return {
    ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
    LUMINARA_KV: kv as unknown as KVNamespace,
    DB: createSqliteD1(),
    WEBAPP_URL: 'https://luminarasuite.com/',
    ALLOWED_ORIGINS: 'https://luminarasuite.com',
    BOT_TOKEN: botToken,
    ...(withIndex ? { MEMORY_VECTORS: fakeVectorIndex() } : {}),
  } as unknown as Env & { DB: SqliteD1 };
}

async function owner(env: Env, label: string, path: string, body: unknown) {
  const res = await worker.fetch(
    new Request(`https://luminarasuite.com/api${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-init-data': signInitData(OWNER), 'cf-connecting-ip': '10.6.6.1' },
      body: JSON.stringify(body),
    }),
    env,
    ctx,
  );
  const json = (await res.json()) as any;
  if (proofOut) appendFileSync(proofOut, `\n### ${label}\nPOST /api${path}\n${JSON.stringify(body)}\n-> ${res.status} ${JSON.stringify(json).slice(0, 600)}\n`);
  return { status: res.status, body: json };
}

const LIVE = ['Our shop opens at nine on weekdays', 'Our shop sells beeswax candles'];

async function ownerJourney(env: Env & { DB: SqliteD1 }, title: string) {
  if (proofOut) appendFileSync(proofOut, `\n## ${title}\n`);
  const id = async (text: string, extra: Record<string, unknown> = {}) =>
    (await owner(env, `Owner saves "${text}"`, '/memory/unified/remember', { text, kind: 'fact', ...extra })).body.fact.id as string;

  const oldHours = await id('Our shop opens at ten on weekdays');
  await id(LIVE[0], { supersedesFactId: oldHours });
  const supplier = await id('Our shop old supplier was Acme Wax');
  await id(LIVE[1]);
  await id('Our shop summer sale ends Friday');
  await owner(env, 'Owner deletes the supplier fact', '/memory/unified/forget', { factId: supplier });
  // Time passing cannot be sent as a request: the sale fact's expiry is moved into the past.
  env.DB.sqlite.prepare(`UPDATE memory_facts SET expires_at = 1 WHERE text = 'Our shop summer sale ends Friday'`).run();
  if (proofOut) appendFileSync(proofOut, `\n(The "summer sale" fact's expiry was set in the past in the database.)\n`);

  const search = await owner(env, 'Owner searches memory', '/memory/search', { query: 'our shop', topK: 10 });
  const recall = await owner(env, 'Owner recalls memory', '/memory/unified/recall', { query: 'our shop' });
  const listRes = await worker.fetch(
    new Request('https://luminarasuite.com/api/memory/facts', {
      headers: { 'x-telegram-init-data': signInitData(OWNER), 'cf-connecting-ip': '10.6.6.1' },
    }),
    env,
    ctx,
  );
  const list = (await listRes.json()) as { facts: Array<{ text: string }> };
  if (proofOut) appendFileSync(proofOut, `
### Owner opens the memory list
GET /api/memory/facts
-> ${listRes.status} ${JSON.stringify(list.facts.map((f) => f.text))}
`);
  return {
    listTexts: list.facts.map((f) => f.text),
    searchTexts: (search.body.hits as Array<{ text: string }>).map((h) => h.text).sort(),
    recallTexts: (recall.body.facts as Array<{ text: string }>).map((f) => f.text).sort(),
    rows: env.DB.sqlite.prepare(`SELECT text, status, expires_at FROM memory_facts ORDER BY created_at`).all().map((r: any) => ({ ...r })),
  };
}

describe('removed facts stay out of recall, through the real Worker', () => {
  it('keyword path (what every environment runs today)', async () => {
    if (proofOut) writeFileSync(proofOut, '# Memory recall through the Worker: requests and responses\n');
    const out = await ownerJourney(makeEnv(false), 'No vector index (production and staging today)');
    if (proofOut) appendFileSync(proofOut, `\nDatabase rows: ${JSON.stringify(out.rows)}\n`);
    expect(out.rows).toHaveLength(5);
    expect(out.searchTexts).toEqual([...LIVE].sort());
    expect(out.recallTexts).toEqual([...LIVE].sort());
    // The owner's list hides the deleted fact. Replaced and expired facts stay listed until MT2-4.
    expect(out.listTexts).not.toContain('Our shop old supplier was Acme Wax');
    expect(out.listTexts).toHaveLength(4);
  });

  it('with a vector index that still holds the replaced fact', async () => {
    const out = await ownerJourney(makeEnv(true), 'With a vector index');
    expect(out.searchTexts).toEqual([...LIVE].sort());
    expect(out.recallTexts).toEqual([...LIVE].sort());
  });
});
