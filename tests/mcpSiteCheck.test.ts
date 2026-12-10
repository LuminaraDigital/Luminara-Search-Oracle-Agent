/**
 * run_site_check uses fixture responses. No test here opens a live socket.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markdownForPath } from '../services/marketing/agentMarkdown';
import { HOMEPAGE_FAILURE_TEXT } from '../services/marketing/homepageSnippet';
import { LLMS_TXT } from '../worker/crawlDocuments';
import type { Env } from '../worker/env';
import { handleMcpRequest } from '../worker/mcpServer';
import { runSiteCheck, type SiteCheckReport } from '../worker/mcpSiteCheck';
import type { HostedIdentity } from '../worker/userTypes';
import { createSqliteD1 } from './helpers/sqliteD1';

const PUBLIC_A = '93.184.216.34';
const ROBOTS = 'User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n';
const HOME = `<!doctype html><html><head><title>Acme Realty</title>
<meta property="og:site_name" content="Acme Realty">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"RealEstateAgent","name":"Acme Realty","address":{"@type":"PostalAddress","addressLocality":"Richmond"}}</script>
</head><body></body></html>`;
const WEBSITE_ONLY = `<!doctype html><html><head><title>Acme</title>
<script type="application/ld+json">{"@type":"WebSite","name":"Acme"}</script>
</head><body></body></html>`;

const usage = { used: 1, limit: 100, remaining: 99, resetAt: 1_700_000_000 };

function dnsBody(url: string, address: string | null): string {
  if (url.includes('type=AAAA') || !address) return JSON.stringify({ Status: 3, Answer: [] });
  return JSON.stringify({ Status: 0, Answer: [{ type: 1, data: address }] });
}

function responseFor(url: string, pages: { home: string; homeStatus?: number }, address: string | null): Response {
  if (url.startsWith('https://cloudflare-dns.com/dns-query')) {
    return new Response(dnsBody(url, address), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  const href = new URL(url).href;
  if (href === 'https://acme.io/robots.txt') return new Response(ROBOTS, { status: 200, headers: { 'content-type': 'text/plain' } });
  if (href === 'https://acme.io/llms.txt' || href === 'https://acme.io/ai.txt') {
    return new Response('', { status: 404, headers: { 'content-type': 'text/plain' } });
  }
  if (href === 'https://acme.io/') {
    const status = pages.homeStatus ?? 200;
    const type = status === 200 ? 'text/html; charset=utf-8' : 'text/plain';
    return new Response(status === 200 ? pages.home : '', { status, headers: { 'content-type': type } });
  }
  throw new Error(`unexpected fetch ${href}`);
}

function fixture(pages: { home: string; homeStatus?: number }, address: string | null = PUBLIC_A) {
  const seen: string[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method || 'GET').toUpperCase() !== 'GET') throw new Error(`method ${init?.method}`);
    const url = String(input);
    seen.push(url.startsWith('https://cloudflare-dns.com/') ? 'dns' : new URL(url).href);
    return responseFor(url, pages, address);
  });
  return { fetcher, seen };
}

function reportOf(result: { structuredContent?: Record<string, unknown> }): SiteCheckReport {
  return result.structuredContent as unknown as SiteCheckReport;
}

describe('run_site_check', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reports crawler failures, a RealEstateAgent tag, and the next fixes', async () => {
    const { fetcher, seen } = fixture({ home: HOME });
    const result = await runSiteCheck({ url: 'acme.io' }, { dailyUsage: usage }, fetcher);
    const report = reportOf(result);
    const identity = report.checks.find((check) => check.id === 'business_identity');
    expect(result.isError).toBe(false);
    expect(result.text).toContain('Site check: acme.io');
    expect(result.text).toContain('Read-only. Nothing on the site was changed.');
    expect(result.text).toContain('This check does not estimate.');
    expect(result.text).toContain('AI crawlers checked: GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-SearchBot, PerplexityBot, Perplexity-User, Google-Extended and Applebot-Extended.');
    expect(result.text).toContain('MCP calls remaining today: 99');
    expect(result.text).toContain('Crawler access: Fail (Measured). robots.txt blocks GPTBot at /. Evidence: https://acme.io/robots.txt');
    expect(result.text).toContain('AI guide file: Fail (Measured). llms.txt was not found at the site root. Evidence: https://acme.io/llms.txt');
    expect(result.text).toContain('Business identity tag: Pass (Measured). A business identity tag is on the homepage: RealEstateAgent. Evidence: https://acme.io/');
    expect(result.text).toContain('Business name: Measured. Acme Realty');
    expect(result.text).toContain('Suburb or locality: Measured. Richmond');
    expect(result.text).toContain('1. Let crawlers read public pages in robots.txt.');
    expect(result.text).toContain('2. Add a short page at /llms.txt.');
    expect(result.text).toContain('Optional: add /ai.txt.');
    expect(result.text).not.toContain('Missing Organization');
    expect(result.text).not.toContain('Estimated');
    expect(identity).toEqual({
      id: 'business_identity',
      label: 'Business identity tag',
      status: 'pass',
      evidence: 'Measured',
      detail: 'A business identity tag is on the homepage: RealEstateAgent.',
      evidenceUrl: 'https://acme.io/',
    });
    expect(report.schemaTypes).toContain('RealEstateAgent');
    expect(report.fixes.map((fix) => fix.id)).toEqual(['fix-robots-txt', 'fix-llms-txt', 'fix-ai-txt']);
    expect(report.readOnly).toBe(true);
    expect(seen).toContain('https://acme.io/robots.txt');
    expect(seen).toContain('https://acme.io/');
    expect(seen.every((url) => url === 'dns' || url.startsWith('https://acme.io/'))).toBe(true);
  });

  it('asks for a business identity tag when the only tag is WebSite', async () => {
    const { fetcher } = fixture({ home: WEBSITE_ONLY });
    const result = await runSiteCheck({ domain: 'https://acme.io/pricing' }, { dailyUsage: usage }, fetcher);
    const report = reportOf(result);
    const identity = report.checks.find((check) => check.id === 'business_identity');
    expect(identity?.status).toBe('fail');
    expect(identity?.evidence).toBe('Measured');
    expect(identity?.detail).toBe('Tags on the page: WebSite. A business identity tag was not among them.');
    expect(result.text).toContain('3. Add a business identity tag. Add a business identity tag in the page header so the page names the business and its URL.');
    expect(result.text).not.toContain('Missing Organization');
    expect(report.fixes.map((fix) => fix.id)).toEqual(['fix-robots-txt', 'fix-llms-txt', 'fix-business-identity', 'fix-ai-txt']);
  });

  it('does not call a blocked homepage a missing tag', async () => {
    const { fetcher } = fixture({ home: '', homeStatus: 403 });
    const result = await runSiteCheck({ url: 'https://acme.io' }, { dailyUsage: null }, fetcher);
    const report = reportOf(result);
    const identity = report.checks.find((check) => check.id === 'business_identity');
    expect(identity?.status).toBe('not_measured');
    expect(identity?.evidence).toBe('Not measured');
    expect(result.text).toContain(HOMEPAGE_FAILURE_TEXT.blocked);
    expect(result.text).toContain('Business name: Not measured. The homepage was not read.');
    expect(result.text).toContain('MCP calls remaining today: no daily cap');
    expect(report.schemaTypes).toBeNull();
    expect(report.fixes.map((fix) => fix.id)).not.toContain('fix-business-identity');
  });

  it.each([
    'http://127.0.0.1/',
    'http://10.0.0.5/',
    'http://localhost/admin',
    'https://secret.internal/robots.txt',
    'https://files.local/',
    'https://user:pass@acme.io/',
    'https://acme.io:8443/',
    'http://169.254.169.254/',
  ])('refuses %s before any fetch', async (url) => {
    const fetcher = vi.fn(async () => {
      throw new Error('fetched');
    });
    const result = await runSiteCheck({ url }, { dailyUsage: usage }, fetcher);
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.code).toBe('UNSAFE_URL');
    expect(result.text).toContain(url.includes(':8443') ? 'without a port number' : 'refused');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('refuses a host that resolves to a private address', async () => {
    const { fetcher, seen } = fixture({ home: HOME }, '10.0.0.1');
    const result = await runSiteCheck({ url: 'acme.io' }, { dailyUsage: usage }, fetcher);
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.code).toBe('UNSAFE_HOST');
    expect(result.text).toBe('Host did not resolve to a public address.');
    expect(seen).not.toContain('https://acme.io/');
    expect(seen).not.toContain('https://acme.io/robots.txt');
  });
});

describe('run_site_check over MCP', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function env(store = new Map<string, string>()): Env {
    return {
      LUMINARA_KV: {
        get: async (key: string) => store.get(key) ?? null,
        put: async (key: string, value: string) => void store.set(key, value),
        delete: async (key: string) => void store.delete(key),
      } as unknown as KVNamespace,
      DB: createSqliteD1(),
      WEBAPP_URL: 'https://luminarasuite.com/',
    } as Env;
  }

  const alice = { id: 'alice', source: 'firebase', accountId: 'acct_alice' } as HostedIdentity;

  async function call(target: Env, args: Record<string, unknown>) {
    const res = await handleMcpRequest(
      new Request('https://luminarasuite.com/api/mcp', {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_site_check', arguments: args } }),
      }),
      target,
      alice,
    );
    return { res, body: (await res.json()) as { result?: { content?: Array<{ text: string }>; isError?: boolean; _meta?: { rateLimit?: { remaining: number } } }; error?: { code: number; message: string; data?: { code?: string } } } };
  }

  it('counts one daily call and returns the check', async () => {
    const { fetcher } = fixture({ home: HOME });
    vi.stubGlobal('fetch', fetcher);
    const { body } = await call(env(), { url: 'acme.io' });
    expect(body.error).toBeUndefined();
    expect(body.result?.isError).toBe(false);
    expect(body.result?.content?.[0].text).toContain('Site check: acme.io');
    expect(body.result?.content?.[0].text).toContain('MCP calls remaining today: 99');
    expect(body.result?._meta?.rateLimit?.remaining).toBe(99);
  });

  it('returns the daily limit error and does not fetch', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const fetcher = vi.fn(async () => {
      throw new Error('fetched');
    });
    vi.stubGlobal('fetch', fetcher);
    const { res, body } = await call(env(new Map([[`mcp_calls:acct_alice:${day}`, '100']])), { url: 'acme.io' });
    expect(body.result).toBeUndefined();
    expect(body.error?.code).toBe(-32000);
    expect(body.error?.data?.code).toBe('MCP_DAILY_LIMIT');
    expect(body.error?.message).toContain('Daily MCP call limit of 100 reached.');
    expect(body.error?.message).toContain('Resets at');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('agent discovery copy', () => {
  it('names the tool in llms.txt, the markdown docs, and the HTML docs', () => {
    const html = readFileSync('public/docs/mcp.html', 'utf8');
    const markdown = markdownForPath('/mcp.md') || '';
    expect(LLMS_TXT).toContain('run_site_check');
    expect(markdown).toContain('run_site_check');
    expect(markdown).toContain('MCP_DAILY_LIMIT');
    expect(markdown).toContain('no separate REST OpenAPI file');
    expect(html).toContain('run_site_check');
    expect(html).toContain('MCP_DAILY_LIMIT');
    expect(html).not.toContain('Free tools:');
    expect(html).not.toContain('\u2014');
    expect(html).not.toContain('\u2013');
    expect(markdown).not.toContain('\u2014');
    expect(markdown).not.toContain('\u2013');
  });
});
