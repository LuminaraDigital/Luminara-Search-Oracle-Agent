import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BrowserVMView } from '../components/suite/BrowserVMView';
import { executeBrowserActionTool } from '../services/browserAction';
import { hostedApiBase, hostedBrowserConfigured, readHostedPage, robotsAllows } from '../services/browserAction/hostedBrowser';
import { handleBrowserMeshRoute, resolveAccountBrowserMesh } from '../worker/browserMeshRoute';
import { createTelegramSessionToken } from '../worker/telegramAuth';
import type { Env } from '../worker/env';

const KEY = 'hosted-browser-api-key';

function contentsBody(title: string, text: string) {
  return JSON.stringify({
    requestId: 'req-test',
    results: [{
      id: 'https://acme.io/',
      url: 'https://acme.io/',
      title,
      text,
      citation_envelope: {
        signature_scheme: 'LUM-SIG-V2',
        digest: 'abc',
        signature: 'lum-hmac256:key:abcd',
        url: 'https://acme.io/',
        content_sha256: 'hash',
        trust_score: 0.7,
        retrieved_at: '2026-12-14T00:00:00.000Z',
      },
    }],
    statuses: [{ id: 'https://acme.io/', status: 'success' }],
  });
}

function fetchMock(handler: (url: string, init?: RequestInit) => Response) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return handler(url, init);
  });
}

describe('hosted Luminara Browser fallback', () => {
  it('treats a sitewide disallow as blocked and a missing robots file as allowed', () => {
    expect(robotsAllows('User-agent: *\nDisallow: /', '/pricing')).toBe(false);
    expect(robotsAllows('User-agent: *\nDisallow: /private\n', '/pricing')).toBe(true);
    expect(robotsAllows('User-agent: LuminaraSuite\nDisallow: /secret\n', '/secret')).toBe(false);
  });

  it('does not call /v1/contents when robots.txt disallows the path', async () => {
    const fetcher = fetchMock((url) => {
      if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nDisallow: /\n', { status: 200 });
      return new Response(JSON.stringify({ text: 'should not be read' }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetcher);
    const env = {
      LUMINARA_BROWSER_RUNS_ENABLED: 'true',
      LUMINARA_BROWSER_API_KEY: KEY,
      LUMINARA_BROWSER_API_URL: 'https://browser.luminarasuite.com',
    } as Env;
    const mesh = await resolveAccountBrowserMesh(env, 'acct');
    const result = await executeBrowserActionTool(
      'browse_observe',
      { url: 'https://acme.io/pricing' },
      {
        accountId: 'acct',
        canUsePaid: true,
        dataForSeoCredential: null,
        getProject: async () => null,
        getResearchLog: async () => [],
        appendResearchLog: async () => {},
        dfsPost: async () => ({ ok: false, status: 0, body: null }),
        resolveBrowserMesh: async () => mesh,
      },
    );
    expect(result.structuredContent?.code).toBe('BROWSER_UNAVAILABLE');
    expect(fetcher.mock.calls.some((call) => String(call[0]).includes('/v1/contents'))).toBe(false);
    vi.unstubAllGlobals();
  });

  it('uses the hosted API for browse_observe when no node is paired', async () => {
    const fetcher = fetchMock((url) => {
      if (url.endsWith('/robots.txt')) return new Response('missing', { status: 404 });
      if (url.endsWith('/v1/contents')) return new Response(contentsBody('Acme', 'Measured page text'), { status: 200 });
      return new Response('no', { status: 404 });
    });
    vi.stubGlobal('fetch', fetcher);
    const env = {
      LUMINARA_BROWSER_RUNS_ENABLED: 'true',
      LUMINARA_BROWSER_API_KEY: KEY,
      LUMINARA_BROWSER_API_URL: 'https://browser.luminarasuite.com',
    } as Env;
    const mesh = await resolveAccountBrowserMesh(env, 'acct');
    expect(mesh?.nodeId).toBe('hosted-api');
    const result = await executeBrowserActionTool(
      'browse_observe',
      { url: 'https://acme.io/' },
      {
        accountId: 'acct',
        canUsePaid: true,
        dataForSeoCredential: null,
        getProject: async () => null,
        getResearchLog: async () => [],
        appendResearchLog: async () => {},
        dfsPost: async () => ({ ok: false, status: 0, body: null }),
        resolveBrowserMesh: async () => mesh,
      },
    );
    expect(result.structuredContent?.measurementStatus).toBe('measured');
    expect(result.structuredContent?.sessionId).toBe('hosted');
    const contents = fetcher.mock.calls.find((call) => String(call[0]).includes('/v1/contents'));
    const init = contents?.[1] as RequestInit | undefined;
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(String(init?.body))).toEqual({ urls: ['https://acme.io/'] });
    vi.unstubAllGlobals();
  });

  it('names the hosted fallback on status and returns a rendered audit without a node', async () => {
    const env = {
      WEBAPP_URL: 'https://luminarasuite.com/',
      REQUIRE_TG_AUTH: 'true',
      BOT_TOKEN: '123456:TEST_BOT_TOKEN',
      LUMINARA_BROWSER_RUNS_ENABLED: 'true',
      LUMINARA_BROWSER_API_KEY: KEY,
      LUMINARA_BROWSER_API_URL: 'https://browser.luminarasuite.com',
    } as Env;
    const tok = await createTelegramSessionToken({ id: 42, first_name: 'Tester' }, env.BOT_TOKEN!);
    const headers = { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' };
    const fetcher = fetchMock((url) => {
      if (url.endsWith('/robots.txt')) return new Response('gone', { status: 404 });
      if (url.endsWith('/v1/contents')) return new Response(contentsBody('Example', 'Rendered hosted text'), { status: 200 });
      return new Response('no', { status: 404 });
    });
    vi.stubGlobal('fetch', fetcher);
    const status = await handleBrowserMeshRoute(
      new Request('https://luminarasuite.com/api/browser/status', { headers }),
      env,
      '/browser/status',
    );
    const statusJson = (await status.json()) as { source: string; fallbackLabel: string; paired: boolean };
    expect(statusJson.paired).toBe(false);
    expect(statusJson.source).toBe('hosted_api');
    expect(statusJson.fallbackLabel).toContain('Hosted Luminara Browser API');

    const audit = await handleBrowserMeshRoute(
      new Request('https://luminarasuite.com/api/browser/rendered-audit', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: 'https://example.com/' }),
      }),
      env,
      '/browser/rendered-audit',
    );
    const auditJson = (await audit.json()) as { source: string; measurementStatus: string; text_excerpt: string; cited: boolean };
    expect(auditJson.source).toBe('hosted_api');
    expect(auditJson.measurementStatus).toBe('measured');
    expect(auditJson.text_excerpt).toContain('Rendered hosted text');
    expect(auditJson.cited).toBe(true);
    vi.unstubAllGlobals();
  });

  it('reads title and text from results and keeps a LUM-SIG-V2 citation', async () => {
    const fetcher = fetchMock((url, init) => {
      if (url.endsWith('/robots.txt')) return new Response('missing', { status: 404 });
      expect(JSON.parse(String(init?.body))).toEqual({ urls: ['https://acme.io/pricing'] });
      return new Response(JSON.stringify({
        title: 'Ignore top level',
        text: 'Ignore top level',
        results: [{
          title: 'Pricing',
          text: 'Measured page text',
          citation_envelope: {
            signature_scheme: 'LUM-SIG-V2',
            signature: 'lum-hmac256:key:abcd',
            url: 'https://acme.io/pricing',
            content_sha256: 'page-hash',
            retrieved_at: '2026-12-14T00:00:00.000Z',
          },
        }],
      }), { status: 200 });
    });
    const page = await readHostedPage({
      LUMINARA_BROWSER_RUNS_ENABLED: 'true',
      LUMINARA_BROWSER_API_KEY: KEY,
      LUMINARA_BROWSER_API_URL: 'https://browser.example',
    }, 'https://acme.io/pricing', fetcher);
    expect(page).toMatchObject({
      verdict: 'measured',
      title: 'Pricing',
      text: 'Measured page text',
      citation: {
        scheme: 'LUM-SIG-V2',
        url: 'https://acme.io/pricing',
        contentSha256: 'page-hash',
        retrievedAt: '2026-12-14T00:00:00.000Z',
      },
    });
  });

  it('refuses the production browser host when ENVIRONMENT is staging', () => {
    const staging = {
      ENVIRONMENT: 'staging',
      LUMINARA_BROWSER_RUNS_ENABLED: 'true',
      LUMINARA_BROWSER_API_KEY: KEY,
    };
    expect(hostedApiBase(staging)).toBeNull();
    expect(hostedBrowserConfigured(staging)).toBe(false);
    expect(hostedApiBase({ ...staging, LUMINARA_BROWSER_API_URL: 'https://browser.luminarasuite.com' })).toBeNull();
    expect(hostedApiBase({ ...staging, LUMINARA_BROWSER_API_URL: 'https://browser.luminarasuite.com/v1' })).toBeNull();
    expect(hostedApiBase({ ...staging, LUMINARA_BROWSER_API_URL: 'https://luminara-browser-staging.example.workers.dev' })).toBe(
      'https://luminara-browser-staging.example.workers.dev',
    );
    expect(hostedApiBase({ LUMINARA_BROWSER_API_KEY: KEY })).toBe('https://browser.luminarasuite.com');
  });

  it('verifies LUM-SIG-V2 citation signatures when LUMINARA_BROWSER_SOURCE_SECRET is set and drops forged ones', async () => {
    const { createHash, createHmac } = await import('node:crypto');
    const secret = 'shared-citation-secret-0123456789abcdef';
    const core = {
      url: 'https://acme.io/pricing',
      content_sha256: 'page-hash',
      trust_score: 0.9,
      retrieved_at: '2026-12-16T00:00:00.000Z',
    };
    const digest = createHash('sha256').update(JSON.stringify(core)).digest('hex');
    const keyId = createHash('sha256').update(secret).digest('hex').slice(0, 12);
    const mac = createHmac('sha256', secret).update(`LUM-SIG-V2:${digest}`).digest('hex').slice(0, 40);
    const validEnvelope = { signature_scheme: 'LUM-SIG-V2', digest, signature: `lum-hmac256:${keyId}:${mac}`, ...core };
    const forgedEnvelope = { ...validEnvelope, signature: `lum-hmac256:${keyId}:${'0'.repeat(40)}` };

    const makeFetcher = (envelope: Record<string, unknown>): typeof fetch => async (input) => {
      if (String(input).endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /', { status: 200 });
      return new Response(JSON.stringify({ results: [{ title: 'Pricing', text: 'Measured text', citation_envelope: envelope }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const validPage = await readHostedPage(
      {
        LUMINARA_BROWSER_RUNS_ENABLED: 'true',
        LUMINARA_BROWSER_API_KEY: KEY,
        LUMINARA_BROWSER_SOURCE_SECRET: secret,
      },
      'https://acme.io/pricing',
      makeFetcher(validEnvelope),
    );
    expect(validPage.citation).toMatchObject({ scheme: 'LUM-SIG-V2', verified: true, url: 'https://acme.io/pricing' });

    const forgedPage = await readHostedPage(
      {
        LUMINARA_BROWSER_RUNS_ENABLED: 'true',
        LUMINARA_BROWSER_API_KEY: KEY,
        LUMINARA_BROWSER_SOURCE_SECRET: secret,
      },
      'https://acme.io/pricing',
      makeFetcher(forgedEnvelope),
    );
    expect(forgedPage.verdict).toBe('measured');
    expect(forgedPage.citation).toBeUndefined();
  });

  it('shows the hosted fallback sentence in the Browser VM screen', () => {
    const html = renderToStaticMarkup(createElement(BrowserVMView, { onSelectView: () => undefined, initialUrl: 'https://acme.io' }));
    expect(html).toContain('hosted Luminara Browser API');
  });
});
