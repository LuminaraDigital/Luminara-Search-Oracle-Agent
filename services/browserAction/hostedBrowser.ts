/**
 * Hosted Luminara Browser /v1 client. Used only when no desktop node is paired
 * and LUMINARA_BROWSER_RUNS_ENABLED is on. robots.txt is checked first.
 * A disallow or an unreadable robots file does not call the API.
 * POST /v1/contents sends { urls } (one page) and reads title and text from results[0].
 * ENVIRONMENT=staging never uses https://browser.luminarasuite.com: set LUMINARA_BROWSER_API_URL to another https origin.
 */
import { flagEnabled } from '../../worker/preprodFlags';

const PROD_BROWSER_HOST = 'browser.luminarasuite.com';

export type HostedEnv = {
  ENVIRONMENT?: string;
  LUMINARA_BROWSER_RUNS_ENABLED?: string;
  LUMINARA_BROWSER_API_URL?: string;
  LUMINARA_BROWSER_API_KEY?: string;
};

/** Fields copied from Browser's citation_envelope. The signature stays on Browser: Suite has no citation secret. */
export type HostedCitation = {
  scheme: 'LUM-SIG-V2';
  url: string;
  contentSha256: string;
  retrievedAt: string;
};

export type HostedPage = {
  source: 'hosted_api';
  verdict: 'measured' | 'disallow' | 'unread' | 'unavailable';
  title: string;
  text: string;
  citation?: HostedCitation;
};

export function browserRunsEnabled(env: { LUMINARA_BROWSER_RUNS_ENABLED?: string }): boolean {
  return flagEnabled(env.LUMINARA_BROWSER_RUNS_ENABLED);
}

function isStaging(env: HostedEnv): boolean {
  return String(env.ENVIRONMENT || '').trim().toLowerCase() === 'staging';
}

export function hostedApiBase(env: HostedEnv): string | null {
  const configured = String(env.LUMINARA_BROWSER_API_URL || '').trim();
  const raw = configured || (isStaging(env) ? '' : `https://${PROD_BROWSER_HOST}`);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if (isStaging(env) && host === PROD_BROWSER_HOST) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function hostedBrowserConfigured(env: HostedEnv): boolean {
  return browserRunsEnabled(env) && String(env.LUMINARA_BROWSER_API_KEY || '').trim().length >= 16 && hostedApiBase(env) !== null;
}

/** True when no matching Disallow rule covers the path for * or LuminaraSuite. */
export function robotsAllows(robotsText: string, pathname: string): boolean {
  const lines = robotsText.split(/\r?\n/);
  let applies = false;
  const rules: string[] = [];
  for (const line of lines) {
    const trimmed = line.split('#')[0]?.trim() || '';
    const splitAt = trimmed.indexOf(':');
    if (splitAt < 1) continue;
    const key = trimmed.slice(0, splitAt).trim().toLowerCase();
    const value = trimmed.slice(splitAt + 1).trim();
    if (key === 'user-agent') applies = value === '*' || value.toLowerCase() === 'luminarasuite';
    else if (applies && key === 'disallow' && value) rules.push(value);
  }
  return !rules.some((rule) => pathname === rule || (rule !== '/' && pathname.startsWith(rule)) || (rule === '/' && pathname.startsWith('/')));
}

export async function robotsDecision(pageUrl: string, fetcher: typeof fetch): Promise<'allow' | 'disallow' | 'unread'> {
  let page: URL;
  try {
    page = new URL(pageUrl);
  } catch {
    return 'unread';
  }
  if (page.protocol !== 'https:' && page.protocol !== 'http:') return 'unread';
  const res = await fetcher(`${page.origin}/robots.txt`, { method: 'GET', redirect: 'manual' }).catch(() => null);
  if (!res) return 'unread';
  if (res.status === 404) return 'allow';
  if (!res.ok) return 'unread';
  const text = await res.text();
  return robotsAllows(text, page.pathname || '/') ? 'allow' : 'disallow';
}

export async function readHostedPage(env: HostedEnv, pageUrl: string, fetcher: typeof fetch = fetch): Promise<HostedPage> {
  const empty = (verdict: HostedPage['verdict']): HostedPage => ({ source: 'hosted_api', verdict, title: '', text: '' });
  if (!hostedBrowserConfigured(env)) return empty('unavailable');
  const base = hostedApiBase(env);
  const key = String(env.LUMINARA_BROWSER_API_KEY || '').trim();
  if (!base || !key) return empty('unavailable');
  const robots = await robotsDecision(pageUrl, fetcher);
  if (robots === 'disallow') return empty('disallow');
  if (robots === 'unread') return empty('unread');
  const res = await fetcher(`${base}/v1/contents`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ urls: [pageUrl] }),
  }).catch(() => null);
  if (!res?.ok) return empty('unavailable');
  const page = pageFromContents(await res.json().catch(() => null));
  if (!page) return empty('unavailable');
  return { source: 'hosted_api', verdict: 'measured', title: page.title, text: page.text, citation: page.citation };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Browser (hosted_api.js runContents) puts title, text and citation_envelope on results[], not the top level. */
function pageFromContents(data: unknown): { title: string; text: string; citation?: HostedCitation } | null {
  if (!isRecord(data) || !Array.isArray(data.results)) return null;
  const row = data.results[0];
  if (!isRecord(row) || typeof row.text !== 'string' || !row.text) return null;
  return { title: typeof row.title === 'string' ? row.title : '', text: row.text, citation: citationOf(row) };
}

function citationOf(row: Record<string, unknown>): HostedCitation | undefined {
  if (!isRecord(row.citation_envelope)) return undefined;
  const envelope = row.citation_envelope;
  const url = envelope.url;
  const contentSha256 = envelope.content_sha256;
  const retrievedAt = envelope.retrieved_at;
  const signature = envelope.signature;
  if (envelope.signature_scheme !== 'LUM-SIG-V2') return undefined;
  if (typeof url !== 'string' || !url || typeof contentSha256 !== 'string' || !contentSha256) return undefined;
  if (typeof retrievedAt !== 'string' || !retrievedAt) return undefined;
  if (typeof signature !== 'string' || !signature.startsWith('lum-hmac256:')) return undefined;
  return { scheme: 'LUM-SIG-V2', url, contentSha256, retrievedAt };
}

export function hostedMeshTransport(env: HostedEnv, fetcher: typeof fetch = fetch): {
  nodeId: string;
  fetch: (path: string, init?: RequestInit) => Promise<Response>;
} {
  return {
    nodeId: 'hosted-api',
    fetch: async (path, init) => {
      if (path.includes('/health')) return new Response(JSON.stringify({ ok: true, source: 'hosted_api' }), { status: 200 });
      if (!path.includes('/session/open')) {
        return new Response(JSON.stringify({ ok: false, error: 'The hosted API is read only.', code: 'HOSTED_READ_ONLY' }), { status: 404 });
      }
      const raw = typeof init?.body === 'string' ? JSON.parse(init.body) as { url?: string } : {};
      const page = await readHostedPage(env, String(raw.url || ''), fetcher);
      if (page.verdict !== 'measured') {
        return new Response(JSON.stringify({ ok: false, error: page.verdict, code: page.verdict === 'disallow' ? 'ROBOTS_DISALLOW' : 'BROWSER_UNAVAILABLE', source: 'hosted_api' }), { status: 409 });
      }
      return new Response(JSON.stringify({
        success: true,
        source: 'hosted_api',
        sessionId: 'hosted',
        observe: { url: raw.url, title: page.title, text: page.text, actions: [], fingerprint: 'hosted-api' },
      }), { status: 200 });
    },
  };
}
