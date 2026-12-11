import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { firecrawlService } from '../services/scraping/firecrawlService';
import { unifiedScraperService } from '../services/scraping/unifiedScraper';
import { configService } from '../services/configService';
import { resetHostedAuthCircuit } from '../services/resilience/hostedAuthCircuit';
import { proxyProvider } from '../worker/providerRelay';

/** Response shapes below follow the Firecrawl v2 API reference (scrape, map, crawl, crawl status). */
const V2_BASE = 'https://api.firecrawl.dev/v2';

const REMOVED_V1_BODY = {
  success: false,
  code: 'ENDPOINT_REMOVED',
  error: '/v1/scrape is deprecated. Use /v2/scrape instead. See https://docs.firecrawl.dev/migrate-to-v2.',
  replacement: '/v2/scrape',
  documentation_url: 'https://docs.firecrawl.dev/migrate-to-v2',
};

interface Call {
  url: string;
  method: string;
  body: any;
}

function stubFetch(respond: (call: Call) => Response): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    return respond(call);
  }));
  return calls;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('Firecrawl v2 client', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetHostedAuthCircuit();
    vi.spyOn(configService, 'getFirecrawlKey').mockReturnValue('fc-test-key');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetHostedAuthCircuit();
  });

  describe('scrape', () => {
    it('posts to /v2/scrape with object formats and reads the data block', async () => {
      const calls = stubFetch(() => json({
        success: true,
        data: {
          markdown: '# Example Domain',
          html: null,
          rawHtml: '<html><head></head><body>x</body></html>',
          links: [],
          metadata: {
            title: 'Example Domain',
            description: 'An example page',
            language: 'en',
            sourceURL: 'https://example.com',
            url: 'https://example.com/',
            statusCode: 200,
            contentType: 'text/html',
            error: null,
          },
          warning: null,
        },
      }));

      const res = await firecrawlService.scrapeUrl('https://example.com', ['markdown', 'rawHtml']);

      expect(calls[0].url).toBe(`${V2_BASE}/scrape`);
      expect(calls[0].body.formats).toEqual([{ type: 'markdown' }, { type: 'rawHtml' }]);
      expect(res.success).toBe(true);
      expect(res.markdown).toBe('# Example Domain');
      expect(res.html).toBeUndefined();
      expect(res.rawHtml).toContain('<body>');
      expect(res.metadata?.title).toBe('Example Domain');
      expect(res.metadata?.statusCode).toBe(200);
    });

    it('asks for a fresh fetch, never a cached page', async () => {
      const calls = stubFetch(() => json({ success: true, data: { markdown: 'x' } }));
      await firecrawlService.scrapeUrl('https://example.com');
      expect(calls[0].body.maxAge).toBe(0);
    });

    it('keeps the first string when title or description arrive as lists', async () => {
      stubFetch(() => json({
        success: true,
        data: { markdown: 'x', metadata: { title: ['First', 'Second'], description: ['Only'], language: null } },
      }));
      const res = await firecrawlService.scrapeUrl('https://example.com');
      expect(res.metadata?.title).toBe('First');
      expect(res.metadata?.description).toBe('Only');
      expect(res.metadata?.language).toBeUndefined();
    });

    it('does not throw on a body with wrongly typed fields', async () => {
      stubFetch(() => json({ success: true, data: { markdown: 42, html: {}, rawHtml: [], metadata: 'oops' } }));
      const res = await firecrawlService.scrapeUrl('https://example.com');
      expect(res.success).toBe(true);
      expect(res.markdown).toBeUndefined();
      expect(res.metadata).toBeUndefined();
    });

    it('fails, not an empty page, when a 200 body is not JSON', async () => {
      stubFetch(() => new Response('<html>gateway</html>', { status: 200 }));
      const res = await firecrawlService.scrapeUrl('https://example.com');
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/unreadable/i);
    });

    it('fails when a 200 body says success is false', async () => {
      stubFetch(() => json({ success: false, error: 'Scrape failed' }));
      const res = await firecrawlService.scrapeUrl('https://example.com');
      expect(res.success).toBe(false);
      expect(res.error).toBe('Scrape failed');
    });

    it('reports a 408 timeout from the API as a failure with its code', async () => {
      stubFetch(() => json({ success: false, code: 'SCRAPE_TIMEOUT', error: 'Request timed out', jobId: 'j1' }, 408));
      const res = await firecrawlService.scrapeUrl('https://example.com');
      expect(res).toMatchObject({ success: false, httpStatus: 408, code: 'SCRAPE_TIMEOUT', error: 'Request timed out' });
    });

    it('treats a 410 endpoint-removed answer as a failure, never a fetched page', async () => {
      stubFetch(() => json(REMOVED_V1_BODY, 410));
      const res = await firecrawlService.scrapeUrl('https://example.com');
      expect(res.success).toBe(false);
      expect(res.httpStatus).toBe(410);
      expect(res.code).toBe('ENDPOINT_REMOVED');
      expect(res.markdown).toBeUndefined();
    });

    it('does not count a 410 as a page read in the unified scraper', async () => {
      vi.spyOn(configService, 'getCrawlerProvider').mockReturnValue('firecrawl');
      stubFetch(() => json(REMOVED_V1_BODY, 410));
      const result = await unifiedScraperService.scrapeAndDistill('https://example.com');
      expect(result.success).toBe(false);
      expect(result.providerUsed).toBe('firecrawl');
    });
  });

  describe('map', () => {
    it('posts to /v2/map with v2 fields only and reads link objects', async () => {
      const calls = stubFetch(() => json({
        success: true,
        links: [
          { url: 'https://example.com/about', title: 'About', description: 'About us' },
          { url: 'https://example.com/pricing' },
        ],
      }));

      const res = await firecrawlService.mapUrl('https://example.com', { limit: 50, search: 'pricing' });

      expect(calls[0].url).toBe(`${V2_BASE}/map`);
      expect(calls[0].body).toEqual({
        url: 'https://example.com',
        limit: 50,
        includeSubdomains: false,
        sitemap: 'include',
        search: 'pricing',
      });
      expect(res.success).toBe(true);
      expect(res.links).toEqual([
        { url: 'https://example.com/about', title: 'About', description: 'About us' },
        { url: 'https://example.com/pricing', title: undefined, description: undefined },
      ]);
    });

    it('still accepts plain string links and skips malformed entries', async () => {
      stubFetch(() => json({ success: true, links: ['https://example.com/a', { title: 'no url' }, null, 7] }));
      const res = await firecrawlService.mapUrl('https://example.com');
      expect(res.links.map((l) => l.url)).toEqual(['https://example.com/a']);
    });

    it('returns no links, not a throw, when links is missing', async () => {
      stubFetch(() => json({ success: true }));
      const res = await firecrawlService.mapUrl('https://example.com');
      expect(res.success).toBe(true);
      expect(res.links).toEqual([]);
    });

    it('fails on a 410 and on a 402', async () => {
      stubFetch(() => json({ ...REMOVED_V1_BODY, replacement: '/v2/map' }, 410));
      const gone = await firecrawlService.mapUrl('https://example.com');
      expect(gone).toMatchObject({ success: false, links: [], httpStatus: 410, code: 'ENDPOINT_REMOVED' });

      stubFetch(() => json({ error: 'Payment required to access this resource.' }, 402));
      const unpaid = await firecrawlService.mapUrl('https://example.com');
      expect(unpaid).toMatchObject({ success: false, links: [], httpStatus: 402 });
    });
  });

  describe('crawl', () => {
    it('starts a crawl with v2 fields: no maxDepth, allowBackwardLinks or ignoreSitemap', async () => {
      const calls = stubFetch(() => json({ success: true, id: '550e8400-e29b-41d4-a716-446655440000', url: `${V2_BASE}/crawl/550e8400` }));

      const res = await firecrawlService.startCrawl('https://example.com', { limit: 8, maxDepth: 2 });

      expect(calls[0].url).toBe(`${V2_BASE}/crawl`);
      const body = calls[0].body;
      expect(body.maxDepth).toBeUndefined();
      expect(body.allowBackwardLinks).toBeUndefined();
      expect(body.ignoreSitemap).toBeUndefined();
      expect(body.sitemap).toBe('include');
      expect(body.limit).toBe(8);
      expect(body.scrapeOptions.formats).toEqual([{ type: 'markdown' }, { type: 'html' }, { type: 'rawHtml' }]);
      // Depth 2 is a path-segment limit: allows /a/b, not /a/b/c.
      const include = new RegExp(body.includePaths[0]);
      expect(include.test('/a/b')).toBe(true);
      expect(include.test('/a/b/c')).toBe(false);
      expect(res).toMatchObject({ success: true, id: '550e8400-e29b-41d4-a716-446655440000', status: 'scraping' });
    });

    it('turns depth into an exclude pattern when the caller supplies include paths', async () => {
      const calls = stubFetch(() => json({ success: true, id: 'job1', url: 'u' }));
      await firecrawlService.startCrawl('https://example.com', { maxDepth: 2, includePaths: ['^/docs'], excludePaths: ['^/docs/old'] });
      const body = calls[0].body;
      expect(body.includePaths).toEqual(['^/docs']);
      expect(body.excludePaths[0]).toBe('^/docs/old');
      const depthExclude = new RegExp(body.excludePaths[1]);
      expect(depthExclude.test('/docs/a')).toBe(false);
      expect(depthExclude.test('/docs/a/b')).toBe(true);
    });

    it('asks the crawl for fresh pages, never cached ones', async () => {
      const calls = stubFetch(() => json({ success: true, id: 'job1', url: 'u' }));
      await firecrawlService.startCrawl('https://example.com');
      expect(calls[0].body.scrapeOptions.maxAge).toBe(0);
    });

    it('fails when a start answer has no job id', async () => {
      stubFetch(() => json({ success: true }));
      const res = await firecrawlService.startCrawl('https://example.com');
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/no job id/i);
    });

    it('fails on a 410 when starting a crawl', async () => {
      stubFetch(() => json({ ...REMOVED_V1_BODY, replacement: '/v2/crawl' }, 410));
      const res = await firecrawlService.startCrawl('https://example.com');
      expect(res).toMatchObject({ success: false, pages: [], httpStatus: 410, code: 'ENDPOINT_REMOVED' });
    });

    it('reads a completed crawl status from /v2/crawl/{id}', async () => {
      const calls = stubFetch(() => json({
        status: 'completed',
        total: 2,
        completed: 2,
        creditsUsed: 2,
        expiresAt: '2026-12-12T10:00:00.000Z',
        next: null,
        data: [
          {
            markdown: '# Home',
            html: '<main>Home</main>',
            rawHtml: '<html>Home</html>',
            links: ['https://example.com/about'],
            metadata: { title: 'Home', description: 'Welcome', sourceURL: 'https://example.com', url: 'https://example.com/', statusCode: 200, error: null },
          },
          { markdown: '# About', html: null, rawHtml: null, metadata: { title: ['About'], sourceURL: 'https://example.com/about', statusCode: 200 } },
        ],
      }));

      const res = await firecrawlService.getCrawlStatus('job 1');

      expect(calls[0].url).toBe(`${V2_BASE}/crawl/job%201`);
      expect(calls[0].method).toBe('GET');
      expect(res.success).toBe(true);
      expect(res).toMatchObject({ status: 'completed', total: 2, completed: 2, creditsUsed: 2 });
      expect(res.pages).toHaveLength(2);
      expect(res.pages[0].rawHtml).toBe('<html>Home</html>');
      expect(res.pages[1].html).toBeUndefined();
      expect(res.pages[1].metadata?.title).toBe('About');
    });

    it('reports a scraping crawl with partial pages as usable, and a failed one as an error', async () => {
      stubFetch(() => json({ status: 'scraping', total: 5, completed: 1, creditsUsed: 1, data: [{ markdown: '# Home' }] }));
      const partial = await firecrawlService.getCrawlStatus('job1');
      expect(partial).toMatchObject({ success: true, status: 'scraping', total: 5, completed: 1 });
      expect(partial.pages).toHaveLength(1);

      stubFetch(() => json({ status: 'failed', total: 0, completed: 0, data: [] }));
      const failed = await firecrawlService.getCrawlStatus('job1');
      expect(failed).toMatchObject({ success: false, status: 'failed', error: 'Crawl failed' });
    });

    it('does not throw on an unreadable status body or a data field of the wrong type', async () => {
      stubFetch(() => new Response('not json', { status: 200 }));
      const bad = await firecrawlService.getCrawlStatus('job1');
      expect(bad).toMatchObject({ success: false, pages: [] });

      stubFetch(() => json({ status: 'scraping', data: 'nope' }));
      const odd = await firecrawlService.getCrawlStatus('job1');
      expect(odd.pages).toEqual([]);
    });

    it('returns the real error when a poll is refused, without waiting for the deadline', async () => {
      let polls = 0;
      const calls = stubFetch((call) => {
        if (call.method === 'POST') return json({ success: true, id: 'job1', url: 'u' });
        polls += 1;
        return polls === 1 ? json({ status: 'scraping', total: 3, completed: 0, data: [] }) : json(REMOVED_V1_BODY, 410);
      });

      const res = await firecrawlService.crawlSite('https://example.com', { pollIntervalMs: 0, timeoutMs: 60_000 });

      expect(res).toMatchObject({ success: false, httpStatus: 410, code: 'ENDPOINT_REMOVED' });
      expect(res.error).not.toMatch(/timed out/i);
      expect(calls).toHaveLength(3);
    });

    it('keeps polling through a rate limit', async () => {
      let polls = 0;
      stubFetch((call) => {
        if (call.method === 'POST') return json({ success: true, id: 'job1', url: 'u' });
        polls += 1;
        return polls === 1
          ? json({ error: 'Request rate limit exceeded. Please wait and try again later.' }, 429)
          : json({ status: 'completed', total: 1, completed: 1, data: [{ markdown: '# Home' }] });
      });
      const res = await firecrawlService.crawlSite('https://example.com', { pollIntervalMs: 0, timeoutMs: 60_000 });
      expect(res.success).toBe(true);
      expect(res.pages).toHaveLength(1);
    });

    it('fails a status poll on 410 and 429', async () => {
      stubFetch(() => json(REMOVED_V1_BODY, 410));
      expect(await firecrawlService.getCrawlStatus('job1')).toMatchObject({ success: false, httpStatus: 410, code: 'ENDPOINT_REMOVED' });
      stubFetch(() => json({ error: 'Request rate limit exceeded. Please wait and try again later.' }, 429));
      expect(await firecrawlService.getCrawlStatus('job1')).toMatchObject({ success: false, httpStatus: 429 });
    });
  });

  describe('relay', () => {
    it('forwards to the v2 base and passes an upstream 410 through as a failure', async () => {
      const upstream: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
        const url = String(input);
        if (url.includes('cloudflare-dns.com')) {
          return new Response(JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] }), {
            status: 200,
            headers: { 'content-type': 'application/dns-json' },
          });
        }
        upstream.push(url);
        return json(REMOVED_V1_BODY, 410);
      }));

      const res = await proxyProvider(
        new Request('https://luminarasuite.com/api/providers/firecrawl/scrape', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-provider-key': 'fc_user' },
          body: JSON.stringify({ url: 'https://example.com' }),
        }),
        {} as any,
        'firecrawl',
        '/scrape',
      );

      expect(upstream).toEqual([`${V2_BASE}/scrape`]);
      expect(res.ok).toBe(false);
      expect(res.status).toBe(410);
      expect(((await res.json()) as { code?: string }).code).toBe('ENDPOINT_REMOVED');
    });
  });
});
