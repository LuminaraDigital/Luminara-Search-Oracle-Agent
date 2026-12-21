import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../worker/index';
import type { Env } from '../worker/env';
import { recordCostEvent, recordTokenUsageCost, reserveBudgetForCall, upsertBudgetPolicy } from '../worker/budgets';
import { createSqliteD1 } from './helpers/sqliteD1';
import { memoryDailyQuotaNamespace } from './helpers/memoryDailyQuota';

const BOT_TOKEN = '123456:LUMINARA_RELAY_TEST';
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function signInitData(userId: number, firstName = 'Tester'): string {
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: userId, first_name: firstName }),
  };
  const dcs = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const hash = createHmac('sha256', secret).update(dcs).digest('hex');
  const p = new URLSearchParams(fields);
  p.set('hash', hash);
  return p.toString();
}

function mockKv(store = new Map<string, string>()): KVNamespace {
  return {
    get: async (key: string, type?: string) => {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === 'json' ? JSON.parse(v) : v;
    },
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
    list: async () => ({ keys: [] as { name: string }[], list_complete: true, cacheStatus: null }),
  } as unknown as KVNamespace;
}

function makeEnv(extra: Partial<Env> = {}) {
  const store = new Map<string, string>();
  const DB = createSqliteD1();
  const env: Env = {
    ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
    LUMINARA_KV: mockKv(store),
    DAILY_QUOTA: memoryDailyQuotaNamespace(),
    DB,
    FREE_DAILY_LIMIT: '10',
    WEBAPP_URL: 'https://luminarasuite.com/',
    ALLOWED_ORIGINS: 'https://luminarasuite.com',
    BOT_TOKEN,
    REQUIRE_TG_AUTH: 'true',
    BUDGET_ENFORCEMENT: 'hard',
    LUMINARA_EDGE_URL: 'https://edge.luminara.example',
    LUMINARA_EDGE_SERVICE_TOKEN: 'svc_edge_token_1',
    ...extra,
  } as Env;
  return { env, DB, store };
}

async function mintKey(
  env: Env,
  userId: number,
  body: Record<string, unknown>,
  ip = '10.88.0.1',
): Promise<string> {
  const res = await worker.fetch(
    new Request('https://luminarasuite.com/api/api-keys', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-telegram-init-data': signInitData(userId),
        'cf-connecting-ip': ip,
      },
      body: JSON.stringify(body),
    }),
    env,
    ctx,
  );
  if (res.status !== 200) {
    throw new Error(`mintKey failed (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as { key: string };
  return data.key;
}

describe('Luminara Edge Gateway relay & token metering', () => {
  it('isolates simultaneous streamed replies and usage across accounts', async () => {
    const { env, DB } = makeEnv({ GROQ_API_KEY: 'gsk_test_load' });
    const accounts = Array.from({ length: 8 }, (_, i) => 89001 + i);
    const keys = await Promise.all(accounts.map((id, i) =>
      mintKey(env, id, { name: 'Stream isolation', scopes: ['inference:free'] }, `10.89.0.${i + 1}`),
    ));
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const { messages } = JSON.parse(String(init.body)) as { messages: { content: string }[] };
      const content = messages[0].content;
      const account = Number(content.split('-')[1]);
      const chunk = {
        choices: [{ delta: { content } }],
        usage: { prompt_tokens: 10, completion_tokens: account - 89000 },
      };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const durations: number[] = [];
    const started = performance.now();
    for (let round = 0; round < 8; round++) {
      await Promise.all(keys.map(async (key, i) => {
        const content = `account-${accounts[i]}-request-${round}`;
        const start = performance.now();
        const res = await worker.fetch(new Request('https://luminarasuite.com/api/providers/groq/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, 'cf-connecting-ip': `10.89.1.${i + 1}` },
          body: JSON.stringify({ model: 'openai/gpt-oss-120b', stream: true, messages: [{ role: 'user', content }] }),
        }), env, ctx);
        const reply = await res.text();
        expect(res.status).toBe(200);
        expect(reply.match(/account-\d+-request-\d+/g)).toEqual([content]);
        durations.push(performance.now() - start);
      }));
    }
    const elapsed = performance.now() - started;
    durations.sort((a, b) => a - b);
    if (process.env.RELAY_BENCHMARK) {
      console.info('Local relay load', { count: durations.length, elapsed, p50: durations[31], p95: durations[60] });
    }
    for (const account of accounts) {
      const row = await DB.prepare('SELECT COUNT(*) AS n, SUM(completion_tokens) AS tokens FROM cost_events WHERE account_id = ?')
        .bind(String(account)).first();
      expect(row).toMatchObject({ n: 8, tokens: 8 * (account - 89000) });
    }
  }, 30_000);

  it('routes Bearer lm_live_* free inference to luminara-code and meters token usage in D1', async () => {
    const { env, DB } = makeEnv();
    const key = await mintKey(env, 88001, { name: 'Free CLI', scopes: ['inference:free'] });

    const upstreamMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'chatcmpl-1',
          model: 'luminara-code',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Ready.' } }],
          usage: { prompt_tokens: 1200, completion_tokens: 400 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', upstreamMock);

    const res = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${key}`,
          'cf-connecting-ip': '10.88.1.1',
        },
        body: JSON.stringify({
          model: 'luminara-code',
          messages: [{ role: 'user', content: 'Hello' }],
        }),
      }),
      env,
      ctx,
    );
    expect(res.status).toBe(200);
    expect(upstreamMock).toHaveBeenCalledTimes(1);
    const [targetUrl, init] = upstreamMock.mock.calls[0] as [string, RequestInit];
    expect(targetUrl).toBe('https://edge.luminara.example/v1/chat/completions');
    const hdrs = init.headers as Headers;
    expect(hdrs.get('authorization')).toBe('Bearer svc_edge_token_1');
    expect(hdrs.get('x-luminara-service-caller')).toBe('luminara-suite');

    const metered = await DB.prepare(
      `SELECT provider, model_id, prompt_tokens, completion_tokens, billed_cents, microcents_billed, credential_kind
       FROM cost_events WHERE account_id = ?`,
    )
      .bind('88001')
      .first<Record<string, unknown>>();
    expect(metered).toBeTruthy();
    expect(metered?.provider).toBe('luminara');
    expect(metered?.model_id).toBe('luminara-code');
    expect(metered?.prompt_tokens).toBe(1200);
    expect(metered?.completion_tokens).toBe(400);
    expect(metered?.credential_kind).toBe('api_key');
    expect(Number(metered?.billed_cents)).toBe(0);
    expect(Number(metered?.microcents_billed)).toBe(48);
  });

  it('meters SSE streaming chat completions into cost_events once the stream completes', async () => {
    const { env, DB } = makeEnv({ GROQ_API_KEY: 'gsk_test_sse_fixture' });
    const key = await mintKey(env, 88011, { name: 'Stream Key', scopes: ['inference:free'] });

    const ssePayload = [
      'data: {"id":"1","model":"openai/gpt-oss-120b","choices":[{"delta":{"content":"Hi"}}]}\n\n',
      'data: {"id":"1","model":"openai/gpt-oss-120b","usage":{"prompt_tokens":3000,"completion_tokens":15000}}\n\n',
      'data: [DONE]\n\n',
    ].join('');
    const sseBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(ssePayload));
        controller.close();
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(sseBody, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/groq/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${key}`,
          'cf-connecting-ip': '10.88.1.11',
        },
        body: JSON.stringify({
          model: 'openai/gpt-oss-120b',
          stream: true,
          messages: [{ role: 'user', content: 'Stream test' }],
        }),
      }),
      env,
      ctx,
    );
    expect(res.status).toBe(200);
    await res.text();
    const sent = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)) as {
      stream_options?: { include_usage?: boolean };
    };
    expect(sent.stream_options?.include_usage).toBe(true);

    const row = await DB.prepare(
      `SELECT prompt_tokens, completion_tokens, microcents_billed, billed_cents FROM cost_events WHERE account_id = ?`,
    )
      .bind('88011')
      .first<Record<string, unknown>>();
    expect(Number(row?.prompt_tokens)).toBe(3000);
    expect(Number(row?.completion_tokens)).toBe(15000);
    expect(Number(row?.microcents_billed)).toBe(495);
  });

  it('rejects wrong scope (403) and free users requesting flagship luminara-pro (402)', async () => {
    const { env, store } = makeEnv();
    const mcpOnlyKey = await mintKey(env, 88002, { name: 'MCP Only', scopes: ['mcp:free'] });
    const mcpDenied = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${mcpOnlyKey}`,
          'cf-connecting-ip': '10.88.1.2',
        },
        body: JSON.stringify({ model: 'luminara-code', messages: [{ role: 'user', content: 'hi' }] }),
      }),
      env,
      ctx,
    );
    expect(mcpDenied.status).toBe(403);
    expect(((await mcpDenied.json()) as { code?: string }).code).toBe('SCOPE_REQUIRED');

    const freeInferKey = await mintKey(env, 88002, { name: 'Free Infer', scopes: ['inference:free'] });
    const proScopeDenied = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${freeInferKey}`,
          'cf-connecting-ip': '10.88.1.3',
        },
        body: JSON.stringify({ model: 'luminara-pro:v5', messages: [{ role: 'user', content: 'hi' }] }),
      }),
      env,
      ctx,
    );
    expect(proScopeDenied.status).toBe(403);

    // Mint a starter key with inference:invoke, then downgrade sub back to free to prove server plan check also holds.
    store.set('sub:88002', JSON.stringify({ plan: 'starter', expiresAt: Date.now() + 86400_000 }));
    const invokeKey = await mintKey(env, 88002, { name: 'Starter Invoke', scopes: ['inference:invoke'] });
    store.set('sub:88002', JSON.stringify({ plan: 'free', expiresAt: Date.now() + 86400_000 }));

    const freeTierBlocked = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${invokeKey}`,
          'cf-connecting-ip': '10.88.1.4',
        },
        body: JSON.stringify({ model: 'luminara-pro:v5', messages: [{ role: 'user', content: 'hi' }] }),
      }),
      env,
      ctx,
    );
    expect(freeTierBlocked.status).toBe(402);
    expect(((await freeTierBlocked.json()) as { code?: string }).code).toBe('TIER_UPGRADE_REQUIRED');
  });

  it('enforces plan monthly cap (402), per-key cap (402), per-key RPM (429), and expiry (401)', async () => {
    const { env, store } = makeEnv();
    store.set('sub:88003', JSON.stringify({ plan: 'starter', expiresAt: Date.now() + 86400_000 }));
    const limitedRpmKey = await mintKey(env, 88003, {
      name: 'Fast Cap',
      scopes: ['inference:invoke'],
      rpmLimit: 2,
      monthlyBudgetCents: 200,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () =>
        new Response(
          JSON.stringify({
            model: 'luminara-code',
            choices: [{ message: { role: 'assistant', content: 'ok' } }],
            usage: { prompt_tokens: 100, completion_tokens: 50 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );

    const call = () =>
      worker.fetch(
        new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${limitedRpmKey}`,
            'cf-connecting-ip': '10.88.1.5',
          },
          body: JSON.stringify({ model: 'luminara-code', messages: [{ role: 'user', content: 'ping' }] }),
        }),
        env,
        ctx,
      );

    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(429);

    // Exhaust per-key cap (200c) on a Growth account before plan cap (5000c) is reached
    store.set('sub:88003', JSON.stringify({ plan: 'growth', expiresAt: Date.now() + 86400_000 }));
    const cappedKeyRes = await worker.fetch(
      new Request('https://luminarasuite.com/api/api-keys', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-init-data': signInitData(88003),
          'cf-connecting-ip': '10.88.0.2',
        },
        body: JSON.stringify({ name: 'Per Key Cap', scopes: ['inference:invoke'], monthlyBudgetCents: 200 }),
      }),
      env,
      ctx,
    );
    const cappedKeyData = (await cappedKeyRes.json()) as { key: string; meta: { id: string } };
    await recordCostEvent(env, {
      accountId: '88003',
      toolName: 'chat_completions',
      provider: 'luminara',
      billedCents: 200,
      creditClass: 'paid',
      credentialKind: 'api_key',
      credentialId: cappedKeyData.meta.id,
      now: Date.now(),
    });
    const overKeyCap = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${cappedKeyData.key}`,
          'cf-connecting-ip': '10.88.1.15',
        },
        body: JSON.stringify({ model: 'luminara-code', messages: [{ role: 'user', content: 'ping' }] }),
      }),
      env,
      ctx,
    );
    expect(overKeyCap.status).toBe(402);
    expect(((await overKeyCap.json()) as { code?: string }).code).toBe('API_KEY_BUDGET_CAP_REACHED');

    // Exhaust Starter 1500c cap on another key
    store.set('sub:88003', JSON.stringify({ plan: 'starter', expiresAt: Date.now() + 86400_000 }));
    const secondKey = await mintKey(env, 88003, { name: 'Second', scopes: ['inference:invoke'] });
    await recordCostEvent(env, {
      accountId: '88003',
      toolName: 'chat_completions',
      provider: 'luminara',
      billedCents: 1500,
      creditClass: 'paid',
      now: Date.now(),
    });
    const overPlanCap = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${secondKey}`,
          'cf-connecting-ip': '10.88.1.6',
        },
        body: JSON.stringify({ model: 'luminara-code', messages: [{ role: 'user', content: 'ping' }] }),
      }),
      env,
      ctx,
    );
    expect(overPlanCap.status).toBe(402);
    expect(((await overPlanCap.json()) as { code?: string }).code).toBe('PLAN_BUDGET_CAP_REACHED');

    // Expired key -> 401
    const baseNow = Date.now();
    vi.useFakeTimers({ now: baseNow, toFake: ['Date'] });
    const soonKey = await mintKey(env, 88003, {
      name: 'Short Lived',
      scopes: ['inference:invoke'],
      expiresAt: baseNow + 5_000,
    });
    vi.setSystemTime(baseNow + 10_000);
    const expiredRes = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${soonKey}`,
          'cf-connecting-ip': '10.88.1.7',
        },
        body: JSON.stringify({ model: 'luminara-code', messages: [{ role: 'user', content: 'ping' }] }),
      }),
      env,
      ctx,
    );
    expect(expiredRes.status).toBe(401);
    vi.useRealTimers();
  });

  it('lets valid Growth/Agency lm_live_* keys reach tier RPM past fixed IP limits and enforces MCP scopes', async () => {
    const { env, store } = makeEnv({
      HIGH_COST_RATE_LIMITER: { limit: async () => ({ success: false }) },
    });
    store.set('sub:88022', JSON.stringify({ plan: 'growth', expiresAt: Date.now() + 86400_000 }));
    const inferOnlyKey = await mintKey(env, 88022, { name: 'Infer Only', scopes: ['inference:invoke'] });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ model: 'luminara-code', choices: [{ message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    const okRelay = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${inferOnlyKey}`,
          'cf-connecting-ip': '10.88.1.22',
        },
        body: JSON.stringify({ model: 'luminara-code', messages: [{ role: 'user', content: 'hi' }] }),
      }),
      env,
      ctx,
    );
    expect(okRelay.status).toBe(200);

    // An inference:invoke-only key must be refused on /api/mcp (requires mcp:free or seo:audit)
    const mcpRefused = await worker.fetch(
      new Request('https://luminarasuite.com/api/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${inferOnlyKey}`,
          'cf-connecting-ip': '10.88.1.22',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      env,
      ctx,
    );
    expect(mcpRefused.status).toBe(403);
    expect(((await mcpRefused.json()) as { code?: string }).code).toBe('SCOPE_INSUFFICIENT');
  });

  it('handles BYOK luminara calls with zero cost events and returns 503 when LUMINARA_EDGE_URL is unset', async () => {
    const { env: unconfigured } = makeEnv({ LUMINARA_EDGE_URL: undefined });
    const missingEdge = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-provider-key': 'byok_edge_secret',
          'cf-connecting-ip': '10.88.1.8',
        },
        body: JSON.stringify({ model: 'luminara-code', messages: [{ role: 'user', content: 'hi' }] }),
      }),
      unconfigured,
      ctx,
    );
    expect(missingEdge.status).toBe(503);

    const { env, DB } = makeEnv();
    const upstreamMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'ok', usage: { prompt_tokens: 500, completion_tokens: 200 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', upstreamMock);

    const okByok = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-provider-key': 'byok_edge_secret',
          'cf-connecting-ip': '10.88.1.9',
        },
        body: JSON.stringify({ model: 'luminara-code', messages: [{ role: 'user', content: 'hi' }] }),
      }),
      env,
      ctx,
    );
    expect(okByok.status).toBe(200);
    const hdrs = (upstreamMock.mock.calls[0][1] as RequestInit).headers as Headers;
    expect(hdrs.get('authorization')).toBe('Bearer byok_edge_secret');
    const row = await DB.prepare(`SELECT COUNT(*) AS cnt FROM cost_events`).first<{ cnt: number }>();
    expect(Number(row?.cnt ?? 0)).toBe(0);
  });

  it('rejects seo:audit-only keys on /api/mcp and avoids synthetic token billing on empty SSE streams', async () => {
    const { env, DB, store } = makeEnv();
    store.set('sub:88044', JSON.stringify({ plan: 'agency', expiresAt: Date.now() + 86400_000 }));
    const seoOnlyKey = await mintKey(env, 88044, { name: 'SEO Audit Only', scopes: ['seo:audit'] });

    const mcpDenied = await worker.fetch(
      new Request('https://luminarasuite.com/api/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${seoOnlyKey}`,
          'cf-connecting-ip': '10.88.1.44',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      env,
      ctx,
    );
    expect(mcpDenied.status).toBe(403);
    expect(((await mcpDenied.json()) as { code?: string }).code).toBe('SCOPE_INSUFFICIENT');

    const emptySse = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response(emptySse, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      ),
    );
    const sseRes = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${await mintKey(env, 88044, { name: 'Infer', scopes: ['inference:invoke'] })}`,
          'cf-connecting-ip': '10.88.1.45',
        },
        body: JSON.stringify({ model: 'luminara-code', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      }),
      env,
      ctx,
    );
    expect(sseRes.status).toBe(200);
    await sseRes.text();
    const billed = await DB.prepare(`SELECT COUNT(*) AS cnt FROM cost_events WHERE account_id = '88044'`).first<{ cnt: number }>();
    expect(Number(billed?.cnt ?? 0)).toBe(0);

    // Sub-cent microcents_billed accumulation must count toward reserveBudgetForCall hard stop
    await upsertBudgetPolicy(env, {
      accountId: '88045',
      monthlyBudgetCents: 1,
      hardStopEnabled: true,
    });
    // Two 600-microcent calls sum to 1,200 microcents (> 1 cent = 1,000 microcents), even though billed_cents = 0 each
    await recordTokenUsageCost(env, {
      accountId: '88045',
      provider: 'luminara',
      modelId: 'luminara-code',
      promptTokens: 30_000,
      completionTokens: 0,
    });
    await recordTokenUsageCost(env, {
      accountId: '88045',
      provider: 'luminara',
      modelId: 'luminara-code',
      promptTokens: 30_000,
      completionTokens: 0,
    });
    const blockedReservation = await reserveBudgetForCall(env, {
      accountId: '88045',
      estimatedCents: 1,
      toolName: 'serp_overview',
    });
    expect(blockedReservation.ok).toBe(false);

    // Partial SSE read + downstream cancel() must still meter observed bytes without crashing
    const enc = new TextEncoder();
    const partialSse = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode('data: {"model":"luminara-code","choices":[{"delta":{"content":"First chunk only"}}]}\n\n'));
        controller.enqueue(enc.encode('data: {"model":"luminara-code","choices":[{"delta":{"content":"Second chunk skipped"}}]}\n\n'));
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response(partialSse, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      ),
    );
    const cancelRes = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${await mintKey(env, 88044, { name: 'CancelStream', scopes: ['inference:invoke'] })}`,
          'cf-connecting-ip': '10.88.1.46',
        },
        body: JSON.stringify({ model: 'luminara-code', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      }),
      env,
      ctx,
    );
    expect(cancelRes.status).toBe(200);
    const streamReader = cancelRes.body!.getReader();
    await streamReader.read();
    await streamReader.cancel('client aborted');
    const billedAfterCancel = await DB.prepare(
      `SELECT COUNT(*) AS cnt FROM cost_events WHERE account_id = '88044'`,
    ).first<{ cnt: number }>();
    expect(Number(billedAfterCancel?.cnt ?? 0)).toBe(1);
  });

  it('buffers stream:true on luminara as stream:false for Edge 422 firewall, streams SSE back, and passes 422 JSON through', async () => {
    const { env, DB, store } = makeEnv();
    store.set('sub:88055', JSON.stringify({ plan: 'starter', expiresAt: Date.now() + 86400_000 }));
    const starterKey = await mintKey(env, 88055, { name: 'Luminara Stream', scopes: ['inference:invoke'] });

    let capturedUpstreamBody: Record<string, unknown> | null = null;
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementationOnce(async (_url: unknown, init?: RequestInit) => {
          capturedUpstreamBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          return new Response(
            JSON.stringify({
              id: 'chatcmpl-buf-1',
              created: 1730000000,
              model: 'luminara-code',
              choices: [
                {
                  message: { role: 'assistant', content: 'Streamed via firewall buffer.' },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 400, completion_tokens: 150 },
            }),
            {
              status: 200,
              headers: {
                'content-type': 'application/json',
                'x-request-id': 'req-buf-1',
              },
            },
          );
        })
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ error: { code: 'TOOL_FIREWALL_BLOCKED', message: 'Destructive command blocked' } }),
            { status: 422, headers: { 'content-type': 'application/json' } },
          ),
        ),
    );

    const sseRes = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${starterKey}`,
          'cf-connecting-ip': '10.88.1.55',
        },
        body: JSON.stringify({
          model: 'luminara-code',
          stream: true,
          stream_options: { include_usage: true },
          messages: [{ role: 'user', content: 'Explain /llms.txt' }],
        }),
      }),
      env,
      ctx,
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    expect(sseRes.headers.get('x-request-id')).toBe('req-buf-1');
    expect(capturedUpstreamBody?.stream).toBe(false);
    expect(capturedUpstreamBody?.stream_options).toBeUndefined();
    const sseText = await sseRes.text();
    expect(sseText).toContain('"object":"chat.completion.chunk"');
    expect(sseText).toContain('Streamed via firewall buffer.');
    expect(sseText).toContain('data: [DONE]');

    const costRow = await DB.prepare(
      `SELECT microcents_billed FROM cost_events WHERE account_id = '88055'`,
    ).first<{ microcents_billed: number }>();
    expect(Number(costRow?.microcents_billed ?? 0)).toBe(17);

    const fwBlocked = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${starterKey}`,
          'cf-connecting-ip': '10.88.1.56',
        },
        body: JSON.stringify({
          model: 'luminara-code',
          stream: true,
          messages: [{ role: 'user', content: 'Run rm -rf /' }],
        }),
      }),
      env,
      ctx,
    );
    expect(fwBlocked.status).toBe(422);
    expect(((await fwBlocked.json()) as { error?: { code?: string } }).error?.code).toBe('TOOL_FIREWALL_BLOCKED');

    // Verify BYOK stream:true forwards confirm token, preserves tool_calls & reasoning_content in SSE, with 0 hosted cost
    let byokHeaders: Headers | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementationOnce(async (_url: unknown, init?: RequestInit) => {
        byokHeaders = init?.headers as Headers;
        return new Response(
          JSON.stringify({
            id: 'chatcmpl-byok-tc',
            model: 'luminara-code',
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  reasoning_content: 'Checking tool args carefully.',
                  tool_calls: [{ id: 'tc_1', type: 'function', function: { name: 'http_fetch', arguments: '{}' } }],
                },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );
    const byokStreamRes = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-provider-key': 'byok_edge_stream',
          'x-luminara-confirm-token': '1730000000.nonce12345678901234.sig',
          'cf-connecting-ip': '10.88.1.57',
        },
        body: JSON.stringify({ model: 'luminara-code', stream: true, messages: [{ role: 'user', content: 'Run check' }] }),
      }),
      env,
      ctx,
    );
    expect(byokStreamRes.status).toBe(200);
    expect(byokHeaders?.get('x-luminara-confirm-token')).toBe('1730000000.nonce12345678901234.sig');
    const byokSse = await byokStreamRes.text();
    expect(byokSse).toContain('"reasoning_content":"Checking tool args carefully."');
    expect(byokSse).toContain('"tool_calls":[{"index":0');
    expect(byokSse).toContain('"finish_reason":"tool_calls"');
  });
});
