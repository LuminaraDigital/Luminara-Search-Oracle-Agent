import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../worker/index';
import type { Env } from '../worker/env';
import {
  captureOptInTrajectory,
  deleteAccountTrainingTraces,
  isCleanRoomTrainingEligible,
  redactTrajectoryMessages,
} from '../worker/trainingFlywheel';
import { collectExportPayload, eraseAccountRows } from '../worker/privacyService';
import { createSqliteD1 } from './helpers/sqliteD1';
import { memoryDailyQuotaNamespace } from './helpers/memoryDailyQuota';

const BOT_TOKEN = '123456:FLYWHEEL_TEST';
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;

// Assembled dynamically so no secret-shaped literal sits in the repository.
const SAMPLE_BEARER = `Bearer ${['tok', 'secret', 'value', '9876543210'].join('_')}`;
const SAMPLE_LM_KEY = ['lm', 'live', 'secretkey123456789'].join('_');
const SAMPLE_STRIPE = ['sk', 'live', 'secretkey123456789'].join('_');

afterEach(() => {
  vi.restoreAllMocks();
});

function signInitData(userId: number, firstName = 'FlyUser'): string {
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
    put: async (key: string, value: string) => void store.set(key, value),
    delete: async (key: string) => void store.delete(key),
    list: async () => ({ keys: [] as { name: string }[], list_complete: true, cacheStatus: null }),
  } as unknown as KVNamespace;
}

function mockR2() {
  const objects = new Map<string, string>();
  const bucket = {
    objects,
    put: async (key: string, value: unknown) => {
      objects.set(key, typeof value === 'string' ? value : String(value));
    },
    delete: async (key: string) => {
      objects.delete(key);
    },
    get: async (key: string) => {
      const val = objects.get(key);
      return val === undefined ? null : { text: async () => val };
    },
  } as unknown as R2Bucket & { objects: Map<string, string> };
  return bucket;
}

function makeEnv() {
  const kv = mockKv();
  const DB = createSqliteD1();
  const R2 = mockR2();
  const env: Env = {
    ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
    LUMINARA_KV: kv,
    DAILY_QUOTA: memoryDailyQuotaNamespace(),
    FREE_DAILY_LIMIT: '10',
    DB,
    TRAINING_TRACES_R2: R2,
    WEBAPP_URL: 'https://luminarasuite.com/',
    ALLOWED_ORIGINS: 'https://luminarasuite.com',
    BOT_TOKEN,
    REQUIRE_TG_AUTH: 'true',
    LUMINARA_EDGE_URL: 'https://edge.luminara.example',
    LUMINARA_EDGE_SERVICE_TOKEN: 'svc_edge_test_token',
  } as Env;
  return { env, DB, R2 };
}

describe('Clean-room opt-in trajectory flywheel', () => {
  it('blocks closed models/providers and only allows first-party Apache-2.0 & open teachers', () => {
    expect(isCleanRoomTrainingEligible('luminara', 'luminara-code')).toBe(true);
    expect(isCleanRoomTrainingEligible('luminara', 'luminara-pro:v5')).toBe(true);
    expect(isCleanRoomTrainingEligible('groq', 'openai/gpt-oss-120b')).toBe(true);
    expect(isCleanRoomTrainingEligible('nim', 'microsoft/phi-4')).toBe(true);

    expect(isCleanRoomTrainingEligible('gemini', 'gemini-2.5-pro')).toBe(false);
    expect(isCleanRoomTrainingEligible('openrouter', 'anthropic/claude-sonnet-4')).toBe(false);
    expect(isCleanRoomTrainingEligible('openrouter', 'openai/gpt-4o')).toBe(false);
    expect(isCleanRoomTrainingEligible('groq', 'claude-3-5-sonnet')).toBe(false);
  });

  it('applies 2-pass PII and decoded-JSON redaction across Bearer JWTs, <tool_call>, and function.arguments while keeping token counts', () => {
    const bearerJwt =
      'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMSJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const redacted = redactTrajectoryMessages([
      {
        role: 'user',
        content: `Email alice@example.com with ${bearerJwt}, ${SAMPLE_BEARER}, ${SAMPLE_LM_KEY}, and ${SAMPLE_STRIPE}`,
      },
      {
        role: 'assistant',
        content: `<tool_call>\n${JSON.stringify({
          name: 'http_fetch',
          arguments: {
            url: 'https://example.com',
            api_key: SAMPLE_LM_KEY,
            max_tokens: 1200,
            contact_email: 'owner@example.org',
          },
        })}\n</tool_call>`,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: {
              name: 'auth_check',
              arguments: JSON.stringify({
                password: 'hunter2password',
                api_key: SAMPLE_STRIPE,
                prompt_tokens: 450,
              }),
            },
          },
        ],
      },
    ]);

    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain('alice@example.com');
    expect(serialized).not.toContain('owner@example.org');
    expect(serialized).not.toContain('eyJ');
    expect(serialized).not.toContain('hunter2password');
    expect(serialized).not.toContain(SAMPLE_LM_KEY);
    expect(serialized).not.toContain(SAMPLE_STRIPE);

    const innerMatch = String(redacted[1].content).match(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/);
    expect(innerMatch).toBeTruthy();
    const parsedInner = JSON.parse(innerMatch![1]) as {
      arguments: { api_key: string; contact_email: string; max_tokens: number; url: string };
    };
    expect(parsedInner.arguments.api_key).toBe('[REDACTED_SECRET]');
    expect(parsedInner.arguments.contact_email).toBe('[REDACTED_EMAIL]');
    expect(parsedInner.arguments.max_tokens).toBe(1200);
    expect(parsedInner.arguments.url).toBe('https://example.com');

    const tcArgs = JSON.parse(
      ((redacted[1].tool_calls as Array<{ function: { arguments: string } }>)[0]).function.arguments,
    ) as { password: string; api_key: string; prompt_tokens: number };
    expect(tcArgs.password).toBe('[REDACTED_SECRET]');
    expect(tcArgs.api_key).toBe('[REDACTED_SECRET]');
    expect(tcArgs.prompt_tokens).toBe(450);
  });

  it('defaults consent to OFF, captures only opted-in eligible non-BYOK runs, and erases R2 + D1 on GDPR delete', async () => {
    const { env, DB, R2 } = makeEnv();
    const initHeader = signInitData(92001, 'OptUser');

    // Unauthenticated rejected
    const unauth = await worker.fetch(
      new Request('https://luminarasuite.com/api/privacy/training-consent', {
        headers: { 'cf-connecting-ip': '10.14.0.1' },
      }),
      env,
      ctx,
    );
    expect(unauth.status).toBe(401);

    // Default consent is strictly OFF
    const get1 = await worker.fetch(
      new Request('https://luminarasuite.com/api/privacy/training-consent', {
        headers: { 'x-telegram-init-data': initHeader, 'cf-connecting-ip': '10.14.0.1' },
      }),
      env,
      ctx,
    );
    expect(get1.status).toBe(200);
    expect(((await get1.json()) as { optIn: boolean }).optIn).toBe(false);

    // No capture while OFF
    const skipped = await captureOptInTrajectory(env, {
      accountId: '92001',
      provider: 'luminara',
      modelId: 'luminara-code',
      requestMessages: [{ role: 'user', content: 'hi' }],
      assistantContent: 'hello',
    });
    expect(skipped.captured).toBe(false);
    expect(skipped.reason).toBe('opt_in_off');

    // Invalid body rejected
    const badPut = await worker.fetch(
      new Request('https://luminarasuite.com/api/privacy/training-consent', {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          'x-telegram-init-data': initHeader,
          'cf-connecting-ip': '10.14.0.1',
        },
        body: JSON.stringify({ optIn: 'yes' }),
      }),
      env,
      ctx,
    );
    expect(badPut.status).toBe(400);

    // Enable opt-in
    const putOk = await worker.fetch(
      new Request('https://luminarasuite.com/api/privacy/training-consent', {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          'x-telegram-init-data': initHeader,
          'cf-connecting-ip': '10.14.0.1',
        },
        body: JSON.stringify({ optIn: true }),
      }),
      env,
      ctx,
    );
    expect(putOk.status).toBe(200);
    expect(((await putOk.json()) as { optIn: boolean }).optIn).toBe(true);

    // BYOK and closed models remain blocked even when opted in
    const byokBlocked = await captureOptInTrajectory(env, {
      accountId: '92001',
      provider: 'luminara',
      modelId: 'luminara-code',
      requestMessages: [{ role: 'user', content: 'hi' }],
      assistantContent: 'ok',
      byok: true,
    });
    expect(byokBlocked.captured).toBe(false);
    expect(byokBlocked.reason).toBe('byok_excluded');

    const closedBlocked = await captureOptInTrajectory(env, {
      accountId: '92001',
      provider: 'gemini',
      modelId: 'gemini-2.5-flash',
      requestMessages: [{ role: 'user', content: 'hi' }],
      assistantContent: 'ok',
    });
    expect(closedBlocked.captured).toBe(false);
    expect(closedBlocked.reason).toBe('model_not_clean_room_eligible');

    // Hosted luminara-code call captures cleanly into R2 + D1 with redacted content
    const captured = await captureOptInTrajectory(env, {
      accountId: '92001',
      provider: 'luminara',
      modelId: 'luminara-code',
      requestMessages: [{ role: 'user', content: `Audit mail@example.com with ${SAMPLE_LM_KEY}` }],
      assistantContent: 'Clean answer.',
    });
    expect(captured.captured).toBe(true);
    expect(captured.r2Key).toBeTruthy();
    expect(R2.objects.size).toBe(1);
    const storedLine = R2.objects.get(captured.r2Key!)!;
    expect(storedLine).not.toContain('92001');
    expect(storedLine).not.toContain('mail@example.com');
    expect(storedLine).not.toContain(SAMPLE_LM_KEY);
    const parsedRow = JSON.parse(storedLine.trim()) as {
      provenance: { author: string; license: string; reviewed_by: string; account_hash?: string };
      reviewed_by?: string;
    };
    expect(parsedRow.provenance.author).toBe('programmatic:luminara_optin_flywheel');
    expect(parsedRow.provenance.license).toBe('apache-2.0');
    expect(parsedRow.provenance.reviewed_by).toBe('pending');
    expect(parsedRow.provenance.account_hash).toBeUndefined();
    expect(parsedRow.reviewed_by).toBeUndefined();

    // MIT license mapping verified for microsoft/phi-4
    const mitCaptured = await captureOptInTrajectory(env, {
      accountId: '92001',
      provider: 'nim',
      modelId: 'microsoft/phi-4',
      requestMessages: [{ role: 'user', content: 'Hi' }],
      assistantContent: 'Hello',
    });
    expect(mitCaptured.captured).toBe(true);
    const mitRow = JSON.parse(R2.objects.get(mitCaptured.r2Key!)!.trim()) as {
      provenance: { author: string; license: string };
    };
    expect(mitRow.provenance.author).toBe('teacher:microsoft/phi-4');
    expect(mitRow.provenance.license).toBe('mit');

    // GDPR export includes trainingConsent & trainingTraceRefs without updated_by
    const exportData = await collectExportPayload(env, '92001');
    expect(Array.isArray(exportData.trainingConsent)).toBe(true);
    expect((exportData.trainingTraceRefs as unknown[]).length).toBe(2);

    // GDPR erasure wipes R2 objects + training_trace_refs + resets training_consent
    await eraseAccountRows(env, '92001');
    expect(R2.objects.size).toBe(0);
    const refCnt = await DB.prepare(`SELECT COUNT(*) AS cnt FROM training_trace_refs WHERE account_id = ?`)
      .bind('92001')
      .first<{ cnt: number }>();
    expect(Number(refCnt?.cnt ?? 0)).toBe(0);
    const consentRow = await DB.prepare(`SELECT COUNT(*) AS cnt FROM training_consent WHERE account_id = ?`)
      .bind('92001')
      .first<{ cnt: number }>();
    expect(Number(consentRow?.cnt ?? 0)).toBe(0);
  });

  it('captures eligible relay runs end-to-end, skips BYOK & fallback responses, and retries failed R2 deletes', async () => {
    const { env, DB, R2 } = makeEnv();
    const initHeader = signInitData(92005, 'RelayOptUser');
    await worker.fetch(
      new Request('https://luminarasuite.com/api/privacy/training-consent', {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          'x-telegram-init-data': initHeader,
          'cf-connecting-ip': '10.14.0.9',
        },
        body: JSON.stringify({ optIn: true }),
      }),
      env,
      ctx,
    );

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            model: 'luminara-code',
            choices: [{ message: { role: 'assistant', content: 'Audit completed cleanly.' } }],
            usage: { prompt_tokens: 100, completion_tokens: 50 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    const relayOk = await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-init-data': initHeader,
          'cf-connecting-ip': '10.14.0.9',
        },
        body: JSON.stringify({
          model: 'luminara-code',
          messages: [{ role: 'user', content: 'Check /llms.txt' }],
        }),
      }),
      env,
      ctx,
    );
    expect(relayOk.status).toBe(200);
    expect(R2.objects.size).toBe(1);

    // Fallback header or BYOK must never capture
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            model: 'luminara-code',
            choices: [{ message: { role: 'assistant', content: 'Fallback reply' } }],
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json', 'x-provider-fallback': 'workers-ai' },
          },
        ),
      ),
    );
    await worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-init-data': initHeader,
          'cf-connecting-ip': '10.14.0.9',
        },
        body: JSON.stringify({ model: 'luminara-code', messages: [{ role: 'user', content: 'Fallback?' }] }),
      }),
      env,
      ctx,
    );
    expect(R2.objects.size).toBe(1);

    // Failing R2 delete keeps D1 ref alive for retry and throws
    const failingEnv = {
      ...env,
      TRAINING_TRACES_R2: {
        delete: async () => {
          throw new Error('R2 delete failed');
        },
      } as unknown as R2Bucket,
    } as Env;
    await expect(deleteAccountTrainingTraces(failingEnv, '92005')).rejects.toThrow('Failed to delete');
    const kept = await DB.prepare(`SELECT COUNT(*) AS cnt FROM training_trace_refs WHERE account_id = ?`)
      .bind('92005')
      .first<{ cnt: number }>();
    expect(Number(kept?.cnt ?? 0)).toBe(1);

    // Unbound R2 when refs exist must also preserve D1 refs and throw (no orphan blobs)
    const unboundEnv = { ...env, TRAINING_TRACES_R2: undefined } as unknown as Env;
    await expect(deleteAccountTrainingTraces(unboundEnv, '92005')).rejects.toThrow('TRAINING_TRACES_R2 binding unavailable');
    const keptUnbound = await DB.prepare(`SELECT COUNT(*) AS cnt FROM training_trace_refs WHERE account_id = ?`)
      .bind('92005')
      .first<{ cnt: number }>();
    expect(Number(keptUnbound?.cnt ?? 0)).toBe(1);
  });

  it('canonicalizes teacher casing, persists tools, strips Qwen control tokens, and captures SSE streams', async () => {
    const { env, R2 } = makeEnv();
    const initHeader = signInitData(92009, 'SseOptUser');
    await worker.fetch(
      new Request('https://luminarasuite.com/api/privacy/training-consent', {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          'x-telegram-init-data': initHeader,
          'cf-connecting-ip': '10.14.0.19',
        },
        body: JSON.stringify({ optIn: true }),
      }),
      env,
      ctx,
    );

    const direct = await captureOptInTrajectory(env, {
      accountId: '92009',
      provider: 'nim',
      modelId: 'microsoft/phi-4-reasoning',
      requestTools: [
        { type: 'function', function: { name: 'http_fetch', description: 'Fetch URL', parameters: { type: 'object' } } },
      ],
      requestMessages: [{ role: 'user', content: 'Audit <|think_high|> example.com' }],
      assistantContent: 'Done <|fim_prefix|>',
      assistantToolCalls: [
        { id: 'call_1', type: 'function', function: { name: 'http_fetch', arguments: '{"url":"https://example.com"}' } },
      ],
    });
    expect(direct.captured).toBe(true);
    const directRow = JSON.parse(R2.objects.get(direct.r2Key!)!.trim()) as {
      tools?: unknown[];
      messages: Array<{ content: string }>;
      provenance: { author: string; teacher: string; license: string };
    };
    expect(directRow.provenance.author).toBe('teacher:microsoft/Phi-4-reasoning');
    expect(directRow.provenance.teacher).toBe('microsoft/Phi-4-reasoning');
    expect(directRow.provenance.license).toBe('mit');
    expect(directRow.tools).toHaveLength(1);
    expect(directRow.messages[0].content).toBe('Audit  example.com');
    expect(directRow.messages[1].content).toBe('Done');

    const enc = new TextEncoder();
    const sseBody = (complete: boolean) => new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode('data: {"model":"luminara-code","choices":[{"delta":{"content":"SEO "}}]}\n\n'));
        controller.enqueue(enc.encode('data: {"model":"luminara-code","choices":[{"delta":{"content":"checked."}}],"usage":{"prompt_tokens":40,"completion_tokens":8}}\n\n'));
        if (complete) controller.enqueue(enc.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn()
        .mockResolvedValueOnce(new Response(sseBody(false), { headers: { 'content-type': 'text/event-stream' } }))
        .mockResolvedValueOnce(new Response(sseBody(true), { headers: { 'content-type': 'text/event-stream' } })),
    );
    const requestStream = () => worker.fetch(
      new Request('https://luminarasuite.com/api/providers/luminara/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-init-data': initHeader,
          'cf-connecting-ip': '10.14.0.19',
        },
        body: JSON.stringify({
          model: 'luminara-code',
          stream: true,
          messages: [{ role: 'user', content: 'Stream SEO check' }],
        }),
      }),
      env,
      ctx,
    );
    const interrupted = await requestStream();
    expect(await interrupted.text()).toContain('checked.');
    expect(R2.objects.size).toBe(1);
    const sseRes = await requestStream();
    expect(sseRes.status).toBe(200);
    await sseRes.text();
    expect(R2.objects.size).toBe(2);
    const sseKey = Array.from(R2.objects.keys()).find((k) => k !== direct.r2Key)!;
    const sseRow = JSON.parse(R2.objects.get(sseKey)!.trim()) as { messages: Array<{ content: string }> };
    expect(sseRow.messages[1].content).toBe('SEO checked.');
  });
});
