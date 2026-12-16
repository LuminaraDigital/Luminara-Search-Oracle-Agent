import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker/env';
import { handleBrowserMeshRoute, isBrowserMeshConfigured } from '../worker/browserMeshRoute';
import { isToolListedFor } from '../worker/mcpServer';
import { executeBrowserActionTool } from '../services/browserAction';
import type { BrowserActionRuntime } from '../services/browserAction';
import { EcosystemHubView } from '../components/hub/EcosystemHubView';

function makeKv() {
  const store = new Map<string, string>();
  return {
    store,
    kv: {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => {
        store.set(k, v);
      },
      delete: async (k: string) => {
        store.delete(k);
      },
    } as unknown as NonNullable<Env['LUMINARA_KV']>,
  };
}

function makeEnv(opts: { withKv?: boolean; nodeOnline?: boolean } = {}) {
  const { store, kv } = makeKv();
  const seenCalls: Array<{ url: string; method: string; secret: string | null; accountId: string | null; body?: Record<string, unknown> }> = [];
  const binding = {
    fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(req.url);
      let body: Record<string, unknown> | undefined;
      if (req.method === 'POST') {
        const raw = await req.clone().text().catch(() => '');
        if (raw.trim().startsWith('{')) {
          try { body = JSON.parse(raw) as Record<string, unknown>; } catch { body = undefined; }
        }
      }
      seenCalls.push({
        url: url.pathname,
        method: req.method,
        secret: req.headers.get('X-Luminara-Mesh-Secret'),
        accountId: req.headers.get('X-Luminara-Account-Id'),
        body,
      });
      if (url.pathname === '/mesh/pair/start') {
        return new Response(JSON.stringify({ ok: true, code: '654321', nodeId: 'lbn_demo1', expiresAt: 9999999999 }), { status: 200 });
      }
      if (url.pathname.endsWith('/status')) {
        return new Response(
          JSON.stringify({ ok: true, online: opts.nodeOnline ?? true, nodeId: 'lbn_demo1', bots: [{ id: 'oracle' }] }),
          { status: 200 },
        );
      }
      if (url.pathname.endsWith('/health')) {
        return new Response(
          JSON.stringify({ ok: opts.nodeOnline ?? true }),
          { status: opts.nodeOnline === false ? 503 : 200 },
        );
      }
      if (url.pathname.endsWith('/rpc')) {
        return new Response(
          JSON.stringify({
            ok: true,
            measurementStatus: 'measured',
            url: 'https://example.com',
            title: 'Example',
            receipt_id: 'LUM-1-abc',
          }),
          { status: 200 },
        );
      }
      if (url.pathname.endsWith('/revoke')) {
        return new Response(JSON.stringify({ ok: true, revoked: true }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          success: true,
          sessionId: 'lbm_1',
          observe: { url: 'https://example.com', title: 'Example', text: 'Body', actions: [{ id: 'e1', tag: 'a', name: 'Go' }], fingerprint: 'fp1' },
        }),
        { status: 200 },
      );
    }),
  } as unknown as NonNullable<Env['LUMINARA_BROWSER']>;

  const env = {
    WEBAPP_URL: 'https://luminarasuite.com/',
    REQUIRE_TG_AUTH: 'true',
    LUMINARA_KV: opts.withKv === false ? undefined : kv,
    LUMINARA_BROWSER: binding,
    LUMINARA_MESH_SECRET: 'mesh_test_secret_hex',
    BROWSER_MESH_URL: 'https://browser.luminarasuite.com',
    BOT_TOKEN: '123456:TEST_BOT_TOKEN',
  } as unknown as Env;

  return { env, store, seenCalls };
}

describe('Luminara Browser Mesh integration', () => {
  it('rejects unauthenticated requests to /browser/* with 401', async () => {
    const { env } = makeEnv();
    const res = await handleBrowserMeshRoute(new Request('https://luminarasuite.com/api/browser/status'), env, '/browser/status');
    expect(res.status).toBe(401);
  });

  it('pairs, runs rendered-audit over Service Binding, rejects unsafe URLs, and revokes', async () => {
    const { env, store, seenCalls } = makeEnv();
    const { createTelegramSessionToken } = await import('../worker/telegramAuth');
    const tok = await createTelegramSessionToken({ id: 42, first_name: 'Tester' }, env.BOT_TOKEN!);
    const headers = { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' };

    const startRes = await handleBrowserMeshRoute(
      new Request('https://luminarasuite.com/api/browser/pair/start', { method: 'POST', headers, body: '{}' }),
      env,
      '/browser/pair/start',
    );
    expect(startRes.status).toBe(200);
    const startJson = (await startRes.json()) as { ok: boolean; code: string; nodeId: string; cliPairCommand: string };
    expect(startJson.ok).toBe(true);
    expect(startJson.code).toBe('654321');
    expect(startJson.cliPairCommand).toContain('mesh-pair');
    expect(store.get('browser:node:42')).toContain('lbn_demo1');

    const statusRes = await handleBrowserMeshRoute(
      new Request('https://luminarasuite.com/api/browser/status', { method: 'GET', headers }),
      env,
      '/browser/status',
    );
    const statusJson = (await statusRes.json()) as { paired: boolean; online: boolean };
    expect(statusJson.paired).toBe(true);
    expect(statusJson.online).toBe(true);

    const unsafeRes = await handleBrowserMeshRoute(
      new Request('https://luminarasuite.com/api/browser/rendered-audit', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: 'http://127.0.0.1:8796' }),
      }),
      env,
      '/browser/rendered-audit',
    );
    expect(unsafeRes.status).toBe(400);

    const auditRes = await handleBrowserMeshRoute(
      new Request('https://luminarasuite.com/api/browser/rendered-audit', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: 'https://example.com', include_screenshot: true }),
      }),
      env,
      '/browser/rendered-audit',
    );
    expect(auditRes.status).toBe(200);
    const auditJson = (await auditRes.json()) as { measurementStatus: string; receipt_id: string };
    expect(auditJson.measurementStatus).toBe('measured');
    expect(auditJson.receipt_id).toBe('LUM-1-abc');
    expect(seenCalls.at(-1)?.body).toEqual({
      method: 'rendered_audit',
      params: { url: 'https://example.com', keep_open: false, include_screenshot: true },
    });

    const auditDefaultRes = await handleBrowserMeshRoute(
      new Request('https://luminarasuite.com/api/browser/rendered-audit', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: 'https://example.com' }),
      }),
      env,
      '/browser/rendered-audit',
    );
    expect(auditDefaultRes.status).toBe(200);
    expect(seenCalls.at(-1)?.body).toEqual({
      method: 'rendered_audit',
      params: { url: 'https://example.com', keep_open: false, include_screenshot: true },
    });

    const auditNoShotRes = await handleBrowserMeshRoute(
      new Request('https://luminarasuite.com/api/browser/rendered-audit', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: 'https://example.com', include_screenshot: false }),
      }),
      env,
      '/browser/rendered-audit',
    );
    expect(auditNoShotRes.status).toBe(200);
    expect(seenCalls.at(-1)?.body).toEqual({
      method: 'rendered_audit',
      params: { url: 'https://example.com', keep_open: false, include_screenshot: false },
    });

    for (const rpcMethod of ['fetch_spill', 'select_bot']) {
      const okRpc = await handleBrowserMeshRoute(
        new Request('https://luminarasuite.com/api/browser/rpc', {
          method: 'POST',
          headers,
          body: JSON.stringify({ method: rpcMethod, params: { spill_id: 'spill_001122334455' } }),
        }),
        env,
        '/browser/rpc',
      );
      expect(okRpc.status).toBe(200);
    }

    const badRpc = await handleBrowserMeshRoute(
      new Request('https://luminarasuite.com/api/browser/rpc', {
        method: 'POST',
        headers,
        body: JSON.stringify({ method: 'shell_exec' }),
      }),
      env,
      '/browser/rpc',
    );
    expect(badRpc.status).toBe(400);

    const revokeRes = await handleBrowserMeshRoute(
      new Request('https://luminarasuite.com/api/browser/pair/revoke', { method: 'POST', headers, body: '{}' }),
      env,
      '/browser/pair/revoke',
    );
    expect(revokeRes.status).toBe(200);
    expect(store.has('browser:node:42')).toBe(false);
    expect(seenCalls.some((c) => c.secret === 'mesh_test_secret_hex' && c.accountId === '42')).toBe(true);
  });

  it('routes MCP browse_* & recipe/batch tools through Service Binding mesh and stays honest when offline', async () => {
    const { env, seenCalls } = makeEnv({ nodeOnline: true });
    expect(isBrowserMeshConfigured(env)).toBe(true);
    expect(isToolListedFor('browse_observe', { env, credential: { kind: 'api_key', keyId: 'k1' } as never })).toBe(true);
    expect(isToolListedFor('browser_extract_recipe', { env, credential: { kind: 'api_key', keyId: 'k1' } as never })).toBe(true);

    const rtOnline: BrowserActionRuntime = {
      accountId: '42',
      canUsePaid: true,
      dataForSeoCredential: null,
      getProject: async () => null,
      getResearchLog: async () => [],
      appendResearchLog: async () => {},
      dfsPost: async () => ({ ok: false, status: 0, body: null }),
      resolveBrowserMesh: async () => ({
        nodeId: 'lbn_demo1',
        fetch: (p, init) => env.LUMINARA_BROWSER!.fetch(new Request(`https://browser.luminarasuite.com${p}`, init) as never),
      }),
    };

    const obs = await executeBrowserActionTool('browse_observe', { url: 'https://example.com' }, rtOnline);
    expect(obs.structuredContent?.measurementStatus).toBe('measured');
    expect(obs.structuredContent?.sessionId).toBe('lbm_1');

    const rec = await executeBrowserActionTool(
      'browser_extract_recipe',
      { projectId: 'proj_1', repair: true, schema: { type: 'object' }, evidence: [{ url: 'https://example.com' }] },
      rtOnline,
    );
    expect(rec.structuredContent?.measurementStatus).toBe('measured');
    expect(seenCalls.at(-1)?.body).toEqual({
      method: 'repair',
      params: { schema: { type: 'object' }, evidence: [{ url: 'https://example.com' }] },
    });

    const batch = await executeBrowserActionTool(
      'browser_site_batch',
      { projectId: 'proj_1', mode: 'start', urls: ['https://example.com'] },
      rtOnline,
    );
    expect(batch.structuredContent?.measurementStatus).toBe('measured');
    expect(seenCalls.at(-1)?.body).toEqual({
      method: 'scrape',
      params: { mode: 'start', urls: ['https://example.com'] },
    });

    const { env: envOffline } = makeEnv({ nodeOnline: false });
    const rtOffline: BrowserActionRuntime = {
      ...rtOnline,
      resolveBrowserMesh: async () => ({
        nodeId: 'lbn_demo1',
        fetch: (p, init) => envOffline.LUMINARA_BROWSER!.fetch(new Request(`https://browser.luminarasuite.com${p}`, init) as never),
      }),
    };
    const off = await executeBrowserActionTool('browse_observe', { url: 'https://example.com' }, rtOffline);
    expect(off.structuredContent?.measurementStatus).toBe('not_measured');
    expect(off.structuredContent?.code).toBe('BROWSER_UNAVAILABLE');
  });

  it('surfaces Luminara Browser VM card in EcosystemHubView', () => {
    const html = renderToStaticMarkup(
      createElement(EcosystemHubView, {
        onSelectView: () => {},
        trustFlags: { receiptsEnabled: false, domainVerifyEnabled: false, receiptSigningConfigured: false },
      }),
    );
    expect(html).toContain('Luminara Browser VM');
    expect(html).toContain('Live Mesh');
  });
});
