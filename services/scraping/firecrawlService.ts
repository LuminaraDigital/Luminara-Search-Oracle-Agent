/**
 * Firecrawl client: scrape, map, crawl (+ status poll).
 * Routes through Worker proxy when hosted / BYOK relay is active (see providerFetch).
 * Uses the Firecrawl v2 API, matching worker PROVIDERS.firecrawl.base.
 * Responses are read defensively here so callers only see the stable types below.
 */

import { configService } from '../configService';
import { clientHasHostedIdentity, providerFetch } from '../apiClient';
import { hostedAuthBlocked, hostedAuthSkipError, isAuditSiteMismatch, noteHostedAuthFailure } from '../resilience/hostedAuthCircuit';

function hostedAuthSkipErrorForSession(): string {
  return hostedAuthSkipError(clientHasHostedIdentity());
}

async function noteFirecrawlAuth(res: Response): Promise<void> {
  if (res.status !== 401 && res.status !== 403) return;
  if (await isAuditSiteMismatch(res)) return;
  noteHostedAuthFailure(res.status, 'firecrawl');
}

/** Audits report the page as it is now, so every fetch skips Firecrawl's cache (maxAge: 0). */
const FIRECRAWL_API = 'https://api.firecrawl.dev/v2';

export interface FirecrawlScrapeResult {
  success: boolean;
  markdown?: string;
  html?: string;
  /** Full page HTML. `html` is main content and often omits `<head>` JSON-LD. */
  rawHtml?: string;
  metadata?: {
    title?: string;
    description?: string;
    language?: string;
    sourceURL?: string;
    statusCode?: number;
    ogImage?: string;
    [key: string]: unknown;
  };
  error?: string;
  /** HTTP status from Firecrawl / proxy (402 = upgrade required). */
  httpStatus?: number;
  code?: string;
}

export interface FirecrawlMapLink {
  url: string;
  title?: string;
  description?: string;
}

export interface FirecrawlMapResult {
  success: boolean;
  links: FirecrawlMapLink[];
  error?: string;
  httpStatus?: number;
  code?: string;
}

export interface FirecrawlCrawlPage {
  markdown?: string;
  html?: string;
  rawHtml?: string;
  metadata?: FirecrawlScrapeResult['metadata'];
}

export interface FirecrawlCrawlResult {
  success: boolean;
  id?: string;
  status?: string;
  pages: FirecrawlCrawlPage[];
  total?: number;
  completed?: number;
  creditsUsed?: number;
  error?: string;
  httpStatus?: number;
  code?: string;
}

export interface FirecrawlCrawlOptions {
  limit?: number;
  maxDepth?: number;
  includePaths?: string[];
  excludePaths?: string[];
  /** Poll timeout for async crawl jobs. */
  timeoutMs?: number;
  pollIntervalMs?: number;
}

async function parseErrorBody(res: Response): Promise<{ error: string; code?: string }> {
  try {
    const body = await res.json() as { error?: string; code?: string; message?: string };
    return {
      error: body.error || body.message || `Firecrawl HTTP ${res.status}`,
      code: body.code,
    };
  } catch {
    return { error: `Firecrawl HTTP ${res.status}` };
  }
}

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null;
}

/** Reads a JSON object from a response; null when the body is missing, malformed or not an object. */
async function readJsonObject(res: Response): Promise<JsonRecord | null> {
  try {
    return asRecord(await res.json());
  } catch {
    return null;
  }
}

/** Page fields can arrive as a string or a list of strings; keep the first string. */
function firstString(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.find((v): v is string => typeof v === 'string');
  return undefined;
}

function normalizeMetadata(raw: unknown): FirecrawlScrapeResult['metadata'] {
  const meta = asRecord(raw);
  if (!meta) return undefined;
  const out: NonNullable<FirecrawlScrapeResult['metadata']> = { ...meta };
  for (const key of ['title', 'description', 'language'] as const) {
    if (key in meta) out[key] = firstString(meta[key]);
  }
  return out;
}

function pageText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

const DEFAULT_CRAWL_EXCLUDES = ['blog/.*', 'tag/.*', 'category/.*', 'wp-admin/.*', 'cart/.*', 'checkout/.*'];

/**
 * Crawl path filters. The v2 API has no maxDepth, so depth is a limit on URL path segments.
 * Caller include patterns stay as given and depth becomes an exclude pattern instead.
 */
function pathDepthPatterns(
  maxDepth: number,
  includePaths: string[] | undefined,
  excludePaths: string[] | undefined,
): { includePaths?: string[]; excludePaths: string[] } {
  const excludes = excludePaths ?? DEFAULT_CRAWL_EXCLUDES;
  if (includePaths?.length) return { includePaths, excludePaths: [...excludes, `^(/+[^/]+){${maxDepth + 1}}`] };
  return {
    includePaths: [`^(/+[^/]+){0,${maxDepth}}/*$`, `^(/+[^/]+){0,${maxDepth}}/+index\\.(html|php)/*$`],
    excludePaths: excludes,
  };
}

export class FirecrawlService {
  private static instance: FirecrawlService;

  private constructor() {}

  public static getInstance(): FirecrawlService {
    if (!FirecrawlService.instance) {
      FirecrawlService.instance = new FirecrawlService();
    }
    return FirecrawlService.instance;
  }

  private apiKey(): string {
    return configService.getFirecrawlKey();
  }

  public async scrapeUrl(
    url: string,
    formats: ('markdown' | 'html' | 'rawHtml')[] = ['markdown'],
  ): Promise<FirecrawlScrapeResult> {
    const apiKey = this.apiKey();
    if (!apiKey) {
      return { success: false, error: 'No Firecrawl API Key configured' };
    }
    if (hostedAuthBlocked()) {
      return { success: false, error: hostedAuthSkipErrorForSession(), httpStatus: 401, code: 'HOSTED_AUTH_CIRCUIT' };
    }

    try {
      const response = await providerFetch(
        'firecrawl',
        '/scrape',
        `${FIRECRAWL_API}/scrape`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            url,
            formats: formats.map((type) => ({ type })),
            onlyMainContent: true,
            maxAge: 0,
            waitFor: 1000,
          }),
        },
        { userKey: apiKey },
      );

      if (!response.ok) {
        await noteFirecrawlAuth(response);
        const err = await parseErrorBody(response);
        return { success: false, ...err, httpStatus: response.status };
      }

      const resData = await readJsonObject(response);
      if (!resData || resData.success === false) {
        const message = resData && typeof resData.error === 'string' ? resData.error : 'Firecrawl returned an unreadable response';
        return { success: false, error: message, httpStatus: response.status };
      }
      const data = asRecord(resData.data) ?? resData;

      return {
        success: true,
        markdown: pageText(data.markdown),
        html: pageText(data.html),
        rawHtml: pageText(data.rawHtml) ?? pageText(data.raw_html),
        metadata: normalizeMetadata(data.metadata),
        httpStatus: response.status,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Scrape failed';
      console.error('[Firecrawl] Scrape failed:', err);
      return { success: false, error: message };
    }
  }

  /**
   * Fast URL discovery (sitemap + on-page links). One credit per call on Firecrawl Cloud.
   */
  public async mapUrl(
    url: string,
    options: { limit?: number; includeSubdomains?: boolean; search?: string } = {},
  ): Promise<FirecrawlMapResult> {
    const apiKey = this.apiKey();
    if (!apiKey) {
      return { success: false, links: [], error: 'No Firecrawl API Key configured' };
    }
    if (hostedAuthBlocked()) {
      return { success: false, links: [], error: hostedAuthSkipErrorForSession(), httpStatus: 401, code: 'HOSTED_AUTH_CIRCUIT' };
    }

    const limit = Math.max(1, Math.min(options.limit ?? 100, 500));

    try {
      const response = await providerFetch(
        'firecrawl',
        '/map',
        `${FIRECRAWL_API}/map`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            url,
            limit,
            includeSubdomains: options.includeSubdomains ?? false,
            sitemap: 'include',
            ...(options.search ? { search: options.search } : {}),
          }),
        },
        { userKey: apiKey },
      );

      if (!response.ok) {
        await noteFirecrawlAuth(response);
        const err = await parseErrorBody(response);
        return { success: false, links: [], ...err, httpStatus: response.status };
      }

      const resData = await readJsonObject(response);
      if (!resData || resData.success === false) {
        const message = resData && typeof resData.error === 'string' ? resData.error : 'Firecrawl returned an unreadable response';
        return { success: false, links: [], error: message, httpStatus: response.status };
      }
      const rawLinks = resData.links ?? asRecord(resData.data)?.links ?? resData.data ?? [];
      const links: FirecrawlMapLink[] = [];

      if (Array.isArray(rawLinks)) {
        for (const item of rawLinks) {
          if (typeof item === 'string') {
            links.push({ url: item });
            continue;
          }
          const entry = asRecord(item);
          if (entry && typeof entry.url === 'string') {
            links.push({
              url: entry.url,
              title: firstString(entry.title),
              description: firstString(entry.description),
            });
          }
        }
      }

      return { success: true, links, httpStatus: response.status };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Map failed';
      console.error('[Firecrawl] Map failed:', err);
      return { success: false, links: [], error: message };
    }
  }

  /** Start crawl job; returns job id. Hosted Worker keys require an active paid plan. */
  public async startCrawl(url: string, options: FirecrawlCrawlOptions = {}): Promise<FirecrawlCrawlResult> {
    const apiKey = this.apiKey();
    if (!apiKey) {
      return { success: false, pages: [], error: 'No Firecrawl API Key configured' };
    }
    if (hostedAuthBlocked()) {
      return { success: false, pages: [], error: hostedAuthSkipErrorForSession(), httpStatus: 401, code: 'HOSTED_AUTH_CIRCUIT' };
    }

    const limit = Math.max(1, Math.min(options.limit ?? 8, 25));
    const maxDepth = Math.max(1, Math.min(options.maxDepth ?? 2, 3));
    const depthLimit = pathDepthPatterns(maxDepth, options.includePaths, options.excludePaths);

    try {
      const response = await providerFetch(
        'firecrawl',
        '/crawl',
        `${FIRECRAWL_API}/crawl`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            url,
            limit,
            allowExternalLinks: false,
            sitemap: 'include',
            includePaths: depthLimit.includePaths,
            excludePaths: depthLimit.excludePaths,
            scrapeOptions: {
              formats: [{ type: 'markdown' }, { type: 'html' }, { type: 'rawHtml' }],
              onlyMainContent: true,
              maxAge: 0,
            },
          }),
        },
        { userKey: apiKey },
      );

      if (!response.ok) {
        await noteFirecrawlAuth(response);
        const err = await parseErrorBody(response);
        return { success: false, pages: [], ...err, httpStatus: response.status };
      }

      const resData = await readJsonObject(response);
      if (!resData || resData.success === false) {
        const message = resData && typeof resData.error === 'string' ? resData.error : 'Firecrawl returned an unreadable response';
        return { success: false, pages: [], error: message, httpStatus: response.status };
      }
      const id = resData.id || resData.jobId || asRecord(resData.data)?.id;
      if (!id) {
        // Some responses may return completed data inline.
        const pages = this.normalizeCrawlPages(resData.data || resData.pages || []);
        if (pages.length) {
          return { success: true, status: 'completed', pages, httpStatus: response.status };
        }
        return { success: false, pages: [], error: 'Firecrawl crawl returned no job id', httpStatus: response.status };
      }

      return { success: true, id: String(id), status: 'scraping', pages: [], httpStatus: response.status };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Crawl start failed';
      console.error('[Firecrawl] Crawl start failed:', err);
      return { success: false, pages: [], error: message };
    }
  }

  public async getCrawlStatus(jobId: string): Promise<FirecrawlCrawlResult> {
    const apiKey = this.apiKey();
    if (!apiKey) {
      return { success: false, pages: [], error: 'No Firecrawl API Key configured' };
    }

    if (hostedAuthBlocked()) {
      return { success: false, pages: [], error: hostedAuthSkipErrorForSession(), httpStatus: 401, code: 'HOSTED_AUTH_CIRCUIT' };
    }

    const path = `/crawl/${encodeURIComponent(jobId)}`;
    try {
      const response = await providerFetch(
        'firecrawl',
        path,
        `${FIRECRAWL_API}${path}`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
        },
        { userKey: apiKey },
      );

      if (!response.ok) {
        await noteFirecrawlAuth(response);
        const err = await parseErrorBody(response);
        return { success: false, pages: [], ...err, httpStatus: response.status };
      }

      const resData = await readJsonObject(response);
      if (!resData) {
        return { success: false, pages: [], error: 'Firecrawl returned an unreadable response', httpStatus: response.status };
      }
      const status = String(resData.status || 'unknown');
      const pages = this.normalizeCrawlPages(resData.data);

      return {
        success: status === 'completed' || pages.length > 0,
        id: jobId,
        status,
        pages,
        total: typeof resData.total === 'number' ? resData.total : undefined,
        completed: typeof resData.completed === 'number' ? resData.completed : undefined,
        creditsUsed: typeof resData.creditsUsed === 'number' ? resData.creditsUsed : undefined,
        httpStatus: response.status,
        error: status === 'failed' ? (typeof resData.error === 'string' && resData.error ? resData.error : 'Crawl failed') : undefined,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Crawl status failed';
      console.error('[Firecrawl] Crawl status failed:', err);
      return { success: false, pages: [], error: message };
    }
  }

  /** Start crawl and poll until completed, failed, or timeout. */
  public async crawlSite(url: string, options: FirecrawlCrawlOptions = {}): Promise<FirecrawlCrawlResult> {
    const started = await this.startCrawl(url, options);
    if (!started.success) return started;
    if (started.pages.length > 0 && started.status === 'completed') return started;
    if (!started.id) return { ...started, success: false, error: started.error || 'Missing crawl id' };

    const timeoutMs = options.timeoutMs ?? 45_000;
    const pollIntervalMs = options.pollIntervalMs ?? 1_500;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      await sleep(pollIntervalMs);
      const status = await this.getCrawlStatus(started.id);
      // A refused poll will not recover by waiting, so report its own error. Rate limits and 5xx are retried.
      if (!status.success && !status.status && (status.httpStatus ?? 0) >= 400 && status.httpStatus !== 429 && (status.httpStatus ?? 0) < 500) {
        return status;
      }
      if (status.status === 'completed') return status;
      if (status.status === 'failed' || status.status === 'cancelled') {
        return { ...status, success: false, error: status.error || `Crawl ${status.status}` };
      }
    }

    // Return partial pages if any were collected before timeout.
    const last = await this.getCrawlStatus(started.id);
    if (last.pages.length > 0) {
      return {
        ...last,
        success: true,
        status: last.status || 'partial',
        error: undefined,
      };
    }
    return {
      success: false,
      id: started.id,
      pages: [],
      error: 'Crawl timed out before pages were ready',
      httpStatus: last.httpStatus,
    };
  }

  private normalizeCrawlPages(raw: unknown): FirecrawlCrawlPage[] {
    if (!Array.isArray(raw)) return [];
    const pages: FirecrawlCrawlPage[] = [];
    for (const item of raw) {
      const p = asRecord(item);
      if (!p) continue;
      pages.push({
        markdown: pageText(p.markdown),
        html: pageText(p.html),
        rawHtml: pageText(p.rawHtml) ?? pageText(p.raw_html),
        metadata: normalizeMetadata(p.metadata),
      });
    }
    return pages;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const firecrawlService = FirecrawlService.getInstance();
