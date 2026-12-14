/**
 * Hosted Luminara Browser /v1 client. Used only when no desktop node is paired
 * and LUMINARA_BROWSER_RUNS_ENABLED is on. robots.txt is checked first.
 * A disallow or an unreadable robots file does not call the API.
 */
import { flagEnabled } from '../../worker/preprodFlags';

export type HostedEnv = {
  LUMINARA_BROWSER_RUNS_ENABLED?: string;
  LUMINARA_BROWSER_API_URL?: string;
  LUMINARA_BROWSER_API_KEY?: string;
};

export type HostedPage = {
  source: 'hosted_api';
  verdict: 'measured' | 'disallow' | 'unread' | 'unavailable';
  title: string;
  text: string;
};

export function browserRunsEnabled(env: { LUMINARA_BROWSER_RUNS_ENABLED?: string }): boolean {
  return flagEnabled(env.LUMINARA_BROWSER_RUNS_ENABLED);
}

export function hostedBrowserConfigured(env: HostedEnv): boolean {
  return browserRunsEnabled(env) && String(env.LUMINARA_BROWSER_API_KEY || '').trim().length >= 16;
}

export function hostedApiBase(env: HostedEnv): string | null {
  const raw = String(env.LUMINARA_BROWSER_API_URL || 'https://browser.luminarasuite.com').trim();
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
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
    body: JSON.stringify({ url: pageUrl }),
  }).catch(() => null);
  if (!res?.ok) return empty('unavailable');
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const title = typeof data.title === 'string' ? data.title : '';
  const text = typeof data.text === 'string' ? data.text : typeof data.content === 'string' ? data.content : typeof data.markdown === 'string' ? data.markdown : '';
  if (!text) return { source: 'hosted_api', verdict: 'unavailable', title, text: '' };
  return { source: 'hosted_api', verdict: 'measured', title, text };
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
