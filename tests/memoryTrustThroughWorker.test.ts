/**
 * Memory trust through the real Worker (MT2-MT3a): the owner signs in with Telegram initData and
 * uses the app's own routes. The memory list says where each fact came from and pages; Confirm
 * makes an agent's fact the owner's and is refused to anyone but the signed-in owner; with
 * MEMORY_TRUST_WRITES on, the owner restating an agent fact makes it theirs.
 */
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import worker from '../worker/index';
import type { Env } from '../worker/index';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';

const botToken = '123456:MEMORY_TRUST_E2E';
const OWNER = 99201;
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;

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

function makeEnv(flags: Record<string, string> = {}): Env & { DB: SqliteD1 } {
  const store = new Map<string, string>();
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
    ...flags,
  } as unknown as Env & { DB: SqliteD1 };
}

async function call(env: Env, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await worker.fetch(
    new Request(`https://luminarasuite.com/api${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-telegram-init-data': signInitData(OWNER),
        'cf-connecting-ip': '10.6.6.2',
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    ctx,
  );
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

/** The account id the Worker files the owner's facts under, read from the first saved fact. */
async function ownerAccount(env: Env & { DB: SqliteD1 }): Promise<string> {
  await call(env, 'POST', '/memory/facts', { text: 'Account probe fact' });
  return (env.DB.sqlite.prepare(`SELECT account_id FROM memory_facts WHERE text = 'Account probe fact'`).get() as { account_id: string }).account_id;
}

function agentFact(env: Env & { DB: SqliteD1 }, account: string, id: string, text: string, createdAt = Date.now()) {
  env.DB.sqlite
    .prepare(
      `INSERT INTO memory_facts (id, account_id, text, kind, status, created_at, trust_tier, origin, content_sha256)
       VALUES (?, ?, ?, 'fact', 'active', ?, 'agent_written', 'mcp:api_key', NULL)`,
    )
    .run(id, account, text, createdAt);
}

describe('memory trust through the Worker', () => {
  it('the list says who saved each fact, and Confirm makes an agent fact the owner’s', async () => {
    const env = makeEnv();
    const account = await ownerAccount(env);
    agentFact(env, account, 'mem_agent_1', 'Competitor charges forty pounds');

    const before = await call(env, 'GET', '/memory/facts');
    expect(before.status).toBe(200);
    const listed = before.body.facts.find((f: any) => f.id === 'mem_agent_1');
    expect(listed).toMatchObject({ trustTier: 'agent_written', origin: 'mcp:api_key', status: 'active' });

    const confirm = await call(env, 'POST', '/memory/facts/mem_agent_1/confirm');
    expect(confirm).toEqual({ status: 200, body: { ok: true, factId: 'mem_agent_1', trustTier: 'owner_stated', origin: 'app:confirm' } });
    const after = await call(env, 'GET', '/memory/facts');
    expect(after.body.facts.find((f: any) => f.id === 'mem_agent_1')).toMatchObject({ trustTier: 'owner_stated', origin: 'app:confirm' });
  });

  it('Confirm is refused without the owner’s sign-in, for another account, and for a malformed id', async () => {
    const env = makeEnv();
    const account = await ownerAccount(env);
    agentFact(env, account, 'mem_agent_2', 'Competitor opens at ten');
    agentFact(env, 'some_other_account', 'mem_other', 'Not yours');

    const agentKey = await call(env, 'POST', '/memory/facts/mem_agent_2/confirm', undefined, {
      'x-telegram-init-data': '',
      authorization: 'Bearer lsk_test_agent_key_not_a_session',
    });
    expect(agentKey.status).toBe(401);
    expect((await call(env, 'POST', '/memory/facts/mem_other/confirm')).status).toBe(404);
    expect((await call(env, 'POST', '/memory/facts/%E0%A4%A/confirm')).status).toBe(400);
    const row = env.DB.sqlite.prepare(`SELECT trust_tier FROM memory_facts WHERE id = 'mem_agent_2'`).get() as { trust_tier: string };
    expect(row.trust_tier).toBe('agent_written');
  });

  it('the list pages with nextBefore and refuses a malformed cursor', async () => {
    const env = makeEnv();
    const account = await ownerAccount(env);
    for (let i = 0; i < 120; i++) agentFact(env, account, `mem_p${String(i).padStart(3, '0')}`, `Fact ${i}`, 1000 + i);
    const first = await call(env, 'GET', '/memory/facts');
    expect(first.body.facts).toHaveLength(100);
    expect(typeof first.body.nextBefore).toBe('string');
    const second = await call(env, 'GET', `/memory/facts?before=${encodeURIComponent(first.body.nextBefore)}`);
    expect(second.body.facts).toHaveLength(21);
    expect(second.body.nextBefore).toBeNull();
    const ids = new Set([...first.body.facts, ...second.body.facts].map((f: any) => f.id));
    expect(ids.size).toBe(121);
    expect((await call(env, 'GET', '/memory/facts?before=1;DROP')).status).toBe(400);
  });

  it('with trust writes on, the owner typing an agent fact’s text makes it theirs', async () => {
    const env = makeEnv({ MEMORY_TRUST_WRITES: 'true' });
    const first = await call(env, 'POST', '/memory/facts', { text: 'We deliver across Leeds' });
    expect(first.status).toBe(200);
    env.DB.sqlite.prepare(`UPDATE memory_facts SET trust_tier = 'agent_written', origin = 'mcp:api_key'`).run();
    const again = await call(env, 'POST', '/memory/facts', { text: 'We deliver across Leeds' });
    expect(again.body.fact.id).toBe(first.body.fact.id);
    expect(env.DB.sqlite.prepare(`SELECT trust_tier, origin FROM memory_facts`).all()).toEqual([
      { trust_tier: 'owner_stated', origin: 'app:memory_facts' },
    ]);
  });
});
