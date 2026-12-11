import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../worker/index';
import type { Env } from '../worker/env';
import { AppView } from '../types';
import { viewAfterSignIn } from '../services/activation/postSignInView';
import { isAppCheckExempt } from '../worker/appCheck';
import { createSqliteD1 } from './helpers/sqliteD1';
import { eraseAccountRows } from '../worker/privacyService';
import {
  defaultReadCredentials,
  defaultWriteCredentials,
  readDeviceStatus,
  runDeviceLogin,
  type StoredCliCredentials,
} from '../services/harness/deviceAuthCli';

const BOT_TOKEN = '123456:DEVICE_OAUTH_TEST';
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function signInitData(userId: number, firstName = 'DevUser'): string {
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

function mockKv(store = new Map<string, string>()): KVNamespace & { store: Map<string, string> } {
  return {
    store,
    get: async (key: string, type?: string) => {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === 'json' ? JSON.parse(v) : v;
    },
    put: async (key: string, value: string, opts?: { expirationTtl?: number }) => {
      if (opts?.expirationTtl !== undefined && opts.expirationTtl < 60) {
        throw new Error(`KV expirationTtl must be >= 60 (got ${opts.expirationTtl})`);
      }
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
    list: async () => ({ keys: [] as { name: string }[], list_complete: true, cacheStatus: null }),
  } as unknown as KVNamespace & { store: Map<string, string> };
}

function makeEnv() {
  const kv = mockKv();
  const DB = createSqliteD1();
  const env: Env = {
    ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
    LUMINARA_KV: kv,
    DB,
    WEBAPP_URL: 'https://luminarasuite.com/',
    ALLOWED_ORIGINS: 'https://luminarasuite.com',
    BOT_TOKEN,
  } as Env;
  return { env, kv, DB };
}

describe('RFC 8628 Device OAuth flow', () => {
  it('completes happy path, enforces slow_down, stores hashed device_code, and enforces single-use', async () => {
    const { env, kv } = makeEnv();
    const baseNow = Date.now();
    vi.useFakeTimers({ now: baseNow, toFake: ['Date'] });

    const startRes = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/code', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.12.0.1' },
        body: JSON.stringify({ scope: 'mcp:free inference:free', client_name: 'Luminara CLI' }),
      }),
      env,
      ctx,
    );
    expect(startRes.status).toBe(200);
    const startBody = (await startRes.json()) as {
      device_code: string;
      user_code: string;
      verification_uri: string;
      verification_uri_complete: string;
      expires_in: number;
      interval: number;
    };
    expect(startBody.device_code).toMatch(/^lm_dev_/);
    expect(startBody.user_code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(startBody.verification_uri).toBe('https://luminarasuite.com/device');
    expect(startBody.verification_uri_complete).toContain(encodeURIComponent(startBody.user_code));
    expect(kv.store.has(`devcode:${startBody.device_code}`)).toBe(false);

    // Unauthenticated approve -> 401
    const unauthApprove = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/approve', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.12.0.2' },
        body: JSON.stringify({ user_code: startBody.user_code, decision: 'approve' }),
      }),
      env,
      ctx,
    );
    expect(unauthApprove.status).toBe(401);

    // First poll -> authorization_pending
    const poll1 = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.12.0.1' },
        body: JSON.stringify({ device_code: startBody.device_code }),
      }),
      env,
      ctx,
    );
    expect(poll1.status).toBe(400);
    expect(((await poll1.json()) as { error: string }).error).toBe('authorization_pending');

    // Poll too soon (1s later) -> slow_down
    vi.setSystemTime(baseNow + 1000);
    const poll2 = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.12.0.1' },
        body: JSON.stringify({ device_code: startBody.device_code }),
      }),
      env,
      ctx,
    );
    expect(poll2.status).toBe(400);
    const slowBody = (await poll2.json()) as { error: string; interval: number };
    expect(slowBody.error).toBe('slow_down');
    expect(slowBody.interval).toBe(10);

    // Signed-in lookup & approve
    const lookupRes = await worker.fetch(
      new Request(
        `https://luminarasuite.com/api/oauth/device/lookup?user_code=${encodeURIComponent(startBody.user_code)}`,
        {
          headers: {
            'x-telegram-init-data': signInitData(91001, 'Owner'),
            'cf-connecting-ip': '10.12.0.2',
          },
        },
      ),
      env,
      ctx,
    );
    expect(lookupRes.status).toBe(200);
    const lookupBody = (await lookupRes.json()) as { clientName: string; requestedScopes: string[] };
    expect(lookupBody.clientName).toBe('Luminara CLI');
    expect(lookupBody.requestedScopes).toEqual(['mcp:free', 'inference:free']);

    const approveRes = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/approve', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-init-data': signInitData(91001, 'Owner'),
          'cf-connecting-ip': '10.12.0.2',
        },
        body: JSON.stringify({ user_code: startBody.user_code, decision: 'approve' }),
      }),
      env,
      ctx,
    );
    expect(approveRes.status).toBe(200);

    // Token exchange succeeds with lm_live_*
    const tokenRes = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.12.0.1' },
        body: JSON.stringify({
          device_code: startBody.device_code,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        }),
      }),
      env,
      ctx,
    );
    expect(tokenRes.status).toBe(200);
    const tokenBody = (await tokenRes.json()) as {
      access_token: string;
      token_type: string;
      scope: string;
      key_meta: { scopes: string[] };
    };
    expect(tokenBody.token_type).toBe('Bearer');
    expect(tokenBody.access_token).toMatch(/^lm_live_/);
    expect(tokenBody.key_meta.scopes).toEqual(['mcp:free', 'inference:free']);

    // Replay with the same device_code fails (single-use)
    const replay = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.12.0.1' },
        body: JSON.stringify({ device_code: startBody.device_code }),
      }),
      env,
      ctx,
    );
    expect(replay.status).toBe(400);
    expect(((await replay.json()) as { error: string }).error).toBe('expired_token');
  });

  it('rejects scope escalation on Free tier and handles deny + expired codes', async () => {
    const { env } = makeEnv();
    const baseNow = Date.now();
    vi.useFakeTimers({ now: baseNow, toFake: ['Date'] });

    // Free plan user cannot approve inference:invoke
    const startPro = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/code', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.12.1.1' },
        body: JSON.stringify({ scope: 'inference:invoke' }),
      }),
      env,
      ctx,
    );
    const proData = (await startPro.json()) as { device_code: string; user_code: string };

    const escalated = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/approve', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-init-data': signInitData(91002, 'FreeUser'),
          'cf-connecting-ip': '10.12.1.2',
        },
        body: JSON.stringify({ user_code: proData.user_code, decision: 'approve' }),
      }),
      env,
      ctx,
    );
    expect(escalated.status).toBe(403);
    expect(((await escalated.json()) as { code?: string }).code).toBe('SCOPE_UPGRADE_REQUIRED');

    // Explicit deny -> access_denied
    const deniedRes = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/approve', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-init-data': signInitData(91002, 'FreeUser'),
          'cf-connecting-ip': '10.12.1.2',
        },
        body: JSON.stringify({ user_code: proData.user_code, decision: 'deny' }),
      }),
      env,
      ctx,
    );
    expect(deniedRes.status).toBe(200);
    const deniedPoll = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.12.1.1' },
        body: JSON.stringify({ device_code: proData.device_code }),
      }),
      env,
      ctx,
    );
    expect(deniedPoll.status).toBe(400);
    expect(((await deniedPoll.json()) as { error: string }).error).toBe('access_denied');

    // Expiry past 600s -> expired_token
    const expStart = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/code', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.12.1.3' },
        body: JSON.stringify({}),
      }),
      env,
      ctx,
    );
    const expData = (await expStart.json()) as { device_code: string };
    vi.setSystemTime(baseNow + 601_000);
    const expPoll = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.12.1.3' },
        body: JSON.stringify({ device_code: expData.device_code }),
      }),
      env,
      ctx,
    );
    expect(expPoll.status).toBe(400);
    expect(((await expPoll.json()) as { error: string }).error).toBe('expired_token');
  });

  it('CLI runDeviceLogin handles authorization_pending -> slow_down -> save & readDeviceStatus', async () => {
    let pollStep = 0;
    const sleepCalls: number[] = [];
    let saved: StoredCliCredentials | null = null;
    const prompts: string[] = [];

    const mockFetch = vi.fn(async (url: string) => {
      if (url.endsWith('/api/oauth/device/code')) {
        return new Response(
          JSON.stringify({
            device_code: 'lm_dev_cli_test_00000000000001',
            user_code: 'ABCD-EFGH',
            verification_uri: 'https://luminarasuite.com/device',
            verification_uri_complete: 'https://luminarasuite.com/device?user_code=ABCD-EFGH',
            interval: 2,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/oauth/device/token')) {
        pollStep += 1;
        if (pollStep === 1) {
          return new Response(JSON.stringify({ error: 'authorization_pending' }), { status: 400 });
        }
        if (pollStep === 2) {
          return new Response(JSON.stringify({ error: 'slow_down', interval: 7 }), { status: 400 });
        }
        return new Response(
          JSON.stringify({
            access_token: 'lm_live_cli_mock_token_1234',
            token_type: 'Bearer',
            scope: 'mcp:free inference:free',
            key_meta: { prefix: 'lm_live_cli_' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const creds = await runDeviceLogin({
      apiBase: 'https://luminarasuite.com',
      fetcher: mockFetch,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      onPrompt: (p) => prompts.push(p.userCode),
      writeConfig: (_p, c) => {
        saved = c;
      },
    });

    expect(prompts).toEqual(['ABCD-EFGH']);
    expect(sleepCalls).toEqual([2000, 2000, 7000]);
    expect(creds.accessToken).toBe('lm_live_cli_mock_token_1234');
    expect(saved?.keyPrefix).toBe('lm_live_cli_');

    const status = await readDeviceStatus({
      readConfig: () => saved,
      fetcher: mockFetch,
    });
    expect(status.authenticated).toBe(true);
    expect(status.modelsReachable).toBe(true);
    expect(status.keyPrefix).toBe('lm_live_cli_');
  });

  it('keeps KV TTL >= 60 in final 59s, blocks erased accounts, preserves CORS & DEVICE_APPROVE routing, and retries 429', async () => {
    const { env } = makeEnv();
    const baseNow = Date.now();
    vi.useFakeTimers({ now: baseNow, toFake: ['Date'] });

    expect(viewAfterSignIn('https://example.com', AppView.DEVICE_APPROVE)).toBe(AppView.DEVICE_APPROVE);
    expect(isAppCheckExempt(new URL('https://luminarasuite.com/api/oauth/device/code'))).toBe(true);
    expect(isAppCheckExempt(new URL('https://luminarasuite.com/api/oauth/device/token'))).toBe(true);
    expect(isAppCheckExempt(new URL('https://luminarasuite.com/api/oauth/device/approve'))).toBe(false);

    const startRes = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/code', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://luminarasuite.com',
          'cf-connecting-ip': '10.12.2.1',
        },
        body: JSON.stringify({ scope: 'mcp:free' }),
      }),
      env,
      ctx,
    );
    expect(startRes.status).toBe(200);
    expect(startRes.headers.get('access-control-allow-origin')).toBe('https://luminarasuite.com');
    const started = (await startRes.json()) as { device_code: string; user_code: string };

    // Final 20 seconds of grant: poll & approve still enforce expirationTtl >= 60
    vi.setSystemTime(baseNow + 580_000);
    const latePoll = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.12.2.1' },
        body: JSON.stringify({ device_code: started.device_code }),
      }),
      env,
      ctx,
    );
    expect(latePoll.status).toBe(400);

    const lateApprove = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/approve', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-init-data': signInitData(91009, 'LateUser'),
          'cf-connecting-ip': '10.12.2.2',
        },
        body: JSON.stringify({ user_code: started.user_code, decision: 'approve' }),
      }),
      env,
      ctx,
    );
    expect(lateApprove.status).toBe(200);

    // Account erasure after approve blocks /token minting with access_denied
    await eraseAccountRows(env, '91009');
    const erasedToken = await worker.fetch(
      new Request('https://luminarasuite.com/api/oauth/device/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.12.2.1' },
        body: JSON.stringify({ device_code: started.device_code }),
      }),
      env,
      ctx,
    );
    expect(erasedToken.status).toBe(400);
    expect(((await erasedToken.json()) as { error: string }).error).toBe('access_denied');

    // Disk persistence roundtrip + 429 Retry-After backoff
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lum-cli-'));
    try {
      const credPath = path.join(tmpDir, 'credentials.json');
      let polls = 0;
      const sleeps: number[] = [];
      const mock429Fetch = vi.fn(async (url: string) => {
        if (url.endsWith('/api/oauth/device/code')) {
          return new Response(
            JSON.stringify({
              device_code: 'lm_dev_429_test_000000000001',
              user_code: 'WXYZ-2345',
              verification_uri: 'https://luminarasuite.com/device',
              verification_uri_complete: 'https://luminarasuite.com/device?user_code=WXYZ-2345',
              interval: 2,
            }),
            { status: 200 },
          );
        }
        polls += 1;
        if (polls === 1) {
          return new Response(JSON.stringify({ error: 'rate_limited' }), {
            status: 429,
            headers: { 'Retry-After': '6' },
          });
        }
        return new Response(
          JSON.stringify({
            access_token: 'lm_live_disk_token_9999',
            token_type: 'Bearer',
            scope: 'mcp:free',
            key_meta: { prefix: 'lm_live_disk' },
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch;

      await runDeviceLogin({
        apiBase: 'https://luminarasuite.com',
        credentialsPath: credPath,
        fetcher: mock429Fetch,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        writeConfig: defaultWriteCredentials,
      });
      expect(sleeps).toEqual([2000, 6000]);
      const loaded = defaultReadCredentials(credPath);
      expect(loaded?.accessToken).toBe('lm_live_disk_token_9999');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('spawns scripts/run-cli.mjs status --json cleanly and rejects missing flag values', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'luminara-cli-bin-'));
    const credPath = path.join(tmpDir, 'creds.json');
    try {
      const stdout = execFileSync(
        process.execPath,
        ['scripts/run-cli.mjs', 'status', '--json'],
        {
          cwd: process.cwd(),
          env: { ...process.env, LUMINARA_CREDENTIALS_PATH: credPath },
          encoding: 'utf8',
        },
      );
      const parsed = JSON.parse(stdout.trim()) as {
        authenticated: boolean;
        credentialsPath: string;
      };
      expect(parsed.authenticated).toBe(false);
      expect(parsed.credentialsPath).toBe(credPath);

      expect(() =>
        execFileSync(
          process.execPath,
          ['scripts/run-cli.mjs', 'status', '--url'],
          {
            cwd: process.cwd(),
            env: { ...process.env, LUMINARA_CREDENTIALS_PATH: credPath },
            encoding: 'utf8',
            stdio: 'pipe',
          },
        ),
      ).toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('runs full Archy CLI help cleanly via scripts/run-cli.mjs without barrel/enum errors', () => {
    const stdout = execFileSync(process.execPath, ['scripts/run-cli.mjs', 'help'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    expect(stdout).toContain('Luminara Archy');
  });
});
