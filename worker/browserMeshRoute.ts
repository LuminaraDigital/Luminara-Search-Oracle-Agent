/**
 * Luminara Browser Mesh route & Service Binding relay (`worker/browserMeshRoute.ts`).
 *
 * Bridges Luminara Suite (`luminarasuite.com`) with each signed-in user's paired
 * Luminara-Browser desktop/VM node via the `LUMINARA_BROWSER` Cloudflare Service
 * Binding (`BrowserNodeRelay` Durable Object), with zero AWS/Azure/Orgo dependency.
 */
import type { Env } from './env';
import { safePublicHostname } from './security';
import { billingId, identify, json } from './workerUtils';
import { hostedBrowserConfigured, hostedMeshTransport, readHostedPage } from '../services/browserAction/hostedBrowser';

const KV_NODE_PREFIX = 'browser:node:';
const DOWNLOAD_URL = 'https://github.com/LuminaraDigital/Luminara-Browser/releases/latest';
const DEFAULT_MESH_URL = 'https://browser.luminarasuite.com';

const ALLOWED_RPC_METHODS = new Set([
  'connect',
  'observe',
  'act',
  'extract',
  'repair',
  'scrape',
  'assist',
  'screenshot',
  'rendered_audit',
  'fetch_spill',
  'bot_screens',
  'select_bot',
  'takeover',
  'resume_from_takeover',
  'approve_mutation',
  'session_open',
  'session_observe',
  'session_act',
  'session_close',
]);

export interface PairedBrowserNodeRecord {
  nodeId: string;
  pairedAt: number;
  label?: string;
}

export function browserNodeKey(accountId: string): string {
  return `${KV_NODE_PREFIX}${accountId}`;
}

export function isBrowserMeshConfigured(env: Env): boolean {
  return Boolean(String(env.LUMINARA_MESH_SECRET || '').trim() && (env.LUMINARA_BROWSER || env.BROWSER_MESH_URL));
}

export async function getPairedBrowserNode(env: Env, accountId: string): Promise<PairedBrowserNodeRecord | null> {
  if (!env.LUMINARA_KV || !accountId) return null;
  const raw = await env.LUMINARA_KV.get(browserNodeKey(accountId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PairedBrowserNodeRecord>;
    if (typeof parsed.nodeId === 'string' && parsed.nodeId) {
      return {
        nodeId: parsed.nodeId,
        pairedAt: Number(parsed.pairedAt || 0),
        label: typeof parsed.label === 'string' ? parsed.label : undefined,
      };
    }
  } catch {
    return null;
  }
  return null;
}

export async function meshFetch(
  env: Env,
  accountId: string,
  meshPath: string,
  init: RequestInit = {},
): Promise<Response> {
  const secret = String(env.LUMINARA_MESH_SECRET || '').trim();
  const base = (env.BROWSER_MESH_URL || DEFAULT_MESH_URL).replace(/\/+$/, '');
  const url = `${base}${meshPath.startsWith('/') ? meshPath : `/${meshPath}`}`;
  const headers = new Headers(init.headers);
  headers.set('X-Luminara-Mesh-Secret', secret);
  headers.set('X-Luminara-Account-Id', accountId);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const req = new Request(url, { ...init, headers });
  if (env.LUMINARA_BROWSER) {
    return (await env.LUMINARA_BROWSER.fetch(
      req as unknown as Parameters<NonNullable<Env['LUMINARA_BROWSER']>['fetch']>[0],
    )) as unknown as Response;
  }
  return fetch(req);
}

export async function resolveAccountBrowserMesh(
  env: Env,
  accountId: string,
): Promise<{ nodeId: string; fetch: (path: string, init?: RequestInit) => Promise<Response> } | null> {
  if (isBrowserMeshConfigured(env)) {
    const rec = await getPairedBrowserNode(env, accountId);
    if (rec) {
      return {
        nodeId: rec.nodeId,
        fetch: (meshPath: string, init: RequestInit = {}) => meshFetch(env, accountId, meshPath, init),
      };
    }
  }
  if (hostedBrowserConfigured(env)) return hostedMeshTransport(env);
  return null;
}

export async function handleBrowserMeshRoute(request: Request, env: Env, path: string): Promise<Response> {
  const meshUrl = (env.BROWSER_MESH_URL || DEFAULT_MESH_URL).replace(/\/+$/, '');
  const who = await identify(request, env);
  if (who.error || !who.user) {
    return json({ ok: false, error: who.error || 'Sign in required.', code: 'AUTH_REQUIRED' }, 401);
  }
  const accountId = billingId(who.user);

  if (path === '/browser/status' && request.method === 'GET') {
    const configured = isBrowserMeshConfigured(env);
    const rec = await getPairedBrowserNode(env, accountId);
    if (!configured || !rec) {
      const hosted = hostedBrowserConfigured(env);
      return json({
        ok: true,
        configured,
        paired: false,
        online: hosted,
        source: hosted ? 'hosted_api' : 'none',
        fallbackLabel: hosted ? 'Hosted Luminara Browser API. No desktop node is paired. This is not your Windows VM.' : undefined,
        browserMeshUrl: meshUrl,
        downloadUrl: DOWNLOAD_URL,
      });
    }
    try {
      const res = await meshFetch(env, accountId, `/mesh/node/${encodeURIComponent(rec.nodeId)}/status`, {
        method: 'GET',
      });
      const remote = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return json({
        ok: true,
        configured,
        paired: true,
        source: 'paired_node',
        nodeId: rec.nodeId,
        pairedAt: rec.pairedAt,
        online: Boolean(remote.online),
        revoked: Boolean(remote.revoked),
        nodeName: remote.nodeName || rec.label || 'Luminara Desktop',
        bots: Array.isArray(remote.bots) ? remote.bots : [],
        activeViewers: Number(remote.activeViewers || 0),
        lastSeenAt: remote.lastSeenAt || null,
        browserMeshUrl: meshUrl,
        downloadUrl: DOWNLOAD_URL,
      });
    } catch {
      return json({
        ok: true,
        configured,
        paired: true,
        nodeId: rec.nodeId,
        online: false,
        browserMeshUrl: meshUrl,
        downloadUrl: DOWNLOAD_URL,
      });
    }
  }

  if (!isBrowserMeshConfigured(env)) {
    if (path === '/browser/rendered-audit' && request.method === 'POST' && hostedBrowserConfigured(env)) {
      return hostedRenderedAudit(request, env);
    }
    return json(
      { ok: false, error: 'Luminara Browser Mesh is not configured on this Worker.', code: 'MESH_UNAVAILABLE' },
      503,
    );
  }

  if (path === '/browser/pair/start' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { label?: string };
    const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 80) : 'Luminara Desktop';
    const res = await meshFetch(env, accountId, '/mesh/pair/start', {
      method: 'POST',
      body: JSON.stringify({ accountId, label }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; code?: string; nodeId?: string; expiresAt?: number; error?: string };
    if (!res.ok || !data.ok || !data.nodeId || !data.code) {
      return json({ ok: false, error: data.error || 'Failed to start pairing' }, res.status || 502);
    }
    if (env.LUMINARA_KV) {
      await env.LUMINARA_KV.put(
        browserNodeKey(accountId),
        JSON.stringify({ nodeId: data.nodeId, pairedAt: Date.now(), label }),
      );
    }
    return json({
      ok: true,
      code: data.code,
      nodeId: data.nodeId,
      expiresAt: data.expiresAt,
      browserMeshUrl: meshUrl,
      cliPairCommand: `py -3.12 -m forge mesh-pair --hub ${meshUrl} --code ${data.code}`,
      cliConnectCommand: 'py -3.12 -m forge mesh-connect',
    });
  }

  if (path === '/browser/pair/revoke' && request.method === 'POST') {
    const rec = await getPairedBrowserNode(env, accountId);
    if (rec) {
      await meshFetch(env, accountId, `/mesh/node/${encodeURIComponent(rec.nodeId)}/revoke`, { method: 'POST' }).catch(() => undefined);
    }
    if (env.LUMINARA_KV) {
      await env.LUMINARA_KV.delete(browserNodeKey(accountId));
    }
    return json({ ok: true, revoked: true });
  }

  const rec = await getPairedBrowserNode(env, accountId);
  if (!rec) {
    if (path === '/browser/rendered-audit' && request.method === 'POST' && hostedBrowserConfigured(env)) {
      return hostedRenderedAudit(request, env);
    }
    return json(
      {
        ok: false,
        measurementStatus: 'not_measured',
        source: hostedBrowserConfigured(env) ? 'hosted_api' : 'none',
        code: 'BROWSER_NOT_PAIRED',
        error: 'No Luminara Browser VM node is paired to this account yet.',
      },
      404,
    );
  }

  if (path === '/browser/stream' && request.method === 'GET') {
    const upgrade = (request.headers.get('Upgrade') || '').toLowerCase();
    if (upgrade !== 'websocket') {
      return json({ ok: false, error: 'WebSocket upgrade required' }, 426);
    }
    return meshFetch(env, accountId, `/mesh/node/${encodeURIComponent(rec.nodeId)}/viewer/ws`, {
      method: 'GET',
      headers: request.headers,
    });
  }

  if (path === '/browser/rendered-audit' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as {
      url?: string;
      keep_open?: boolean;
      include_screenshot?: boolean;
    };
    const rawUrl = String(body.url || '').trim();
    const host = safePublicHostname(rawUrl);
    if (!host) {
      return json({ ok: false, error: 'Enter a public http(s) URL.', code: 'UNSAFE_URL' }, 400);
    }
    const normalizedUrl = rawUrl.startsWith('http://') || rawUrl.startsWith('https://') ? rawUrl : `https://${host}`;
    const res = await meshFetch(env, accountId, `/mesh/node/${encodeURIComponent(rec.nodeId)}/rpc`, {
      method: 'POST',
      body: JSON.stringify({
        method: 'rendered_audit',
        params: {
          url: normalizedUrl,
          keep_open: Boolean(body.keep_open),
          include_screenshot: body.include_screenshot !== false,
        },
      }),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return json(data, res.status);
  }

  if (path === '/browser/rpc' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { method?: string; params?: Record<string, unknown> };
    const method = String(body.method || '').trim();
    if (!ALLOWED_RPC_METHODS.has(method)) {
      return json({ ok: false, error: `Unsupported browser RPC method: ${method}` }, 400);
    }
    const res = await meshFetch(env, accountId, `/mesh/node/${encodeURIComponent(rec.nodeId)}/rpc`, {
      method: 'POST',
      body: JSON.stringify({ method, params: body.params || {} }),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return json(data, res.status);
  }

  return json({ ok: false, error: 'Unknown browser mesh route', path }, 404);
}

async function hostedRenderedAudit(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as { url?: string };
  const rawUrl = String(body.url || '').trim();
  const host = safePublicHostname(rawUrl);
  if (!host) return json({ ok: false, error: 'Enter a public http(s) URL.', code: 'UNSAFE_URL' }, 400);
  const normalizedUrl = rawUrl.startsWith('http://') || rawUrl.startsWith('https://') ? rawUrl : `https://${host}`;
  const page = await readHostedPage(env, normalizedUrl);
  if (page.verdict !== 'measured') {
    return json(
      {
        ok: false,
        measurementStatus: 'not_measured',
        source: 'hosted_api',
        code: page.verdict === 'disallow' ? 'ROBOTS_DISALLOW' : 'BROWSER_UNAVAILABLE',
        error: page.verdict === 'disallow' ? 'robots.txt disallows this path.' : 'The hosted browser did not return page text.',
      },
      409,
    );
  }
  return json({
    ok: true,
    measurementStatus: 'measured',
    source: 'hosted_api',
    url: normalizedUrl,
    title: page.title,
    text_excerpt: page.text.slice(0, 2000),
    cited: Boolean(page.citation),
    ...(page.citation
      ? { citation: { url: page.citation.url, contentSha256: page.citation.contentSha256, retrievedAt: page.citation.retrievedAt } }
      : {}),
  });
}
