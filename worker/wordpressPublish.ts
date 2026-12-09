/**
 * WordPress executor for Track MK-3 approved publish.
 *
 * Credential: a WordPress application password (Users > Profile > Application Passwords), sent as HTTP
 * Basic auth to the site's own REST API. Self-hosted WordPress 5.6 and later has this built in, and
 * WordPress.com business sites support it too, so it is the credential real owners already have. The
 * WordPress.com MCP target in cmsMcpRelay.ts is not used here: it needs a separate OAuth grant and its
 * relay builds envelopes only.
 *
 * Posts are always created as `draft`, or as `future` when a schedule was approved, so WordPress holds
 * the schedule itself and Luminara runs no timer. Nothing is ever created as `publish`.
 *
 * Outbound rules: https on the default port, to the user's own public site only. The hostname must pass
 * the repo's endpoint validator and a DNS-over-HTTPS check for private addresses, redirects are never
 * followed (a redirect could carry the Authorization header somewhere else), and the call times out.
 */
import { validateCmsEndpoint } from '../services/deployment/cmsEndpointValidator';
import { defaultPortFetcher, resolvesToPublicAddress } from './security';

export type WpCredentials = { base: string; username: string; appPassword: string };

export type WpDeps = {
  fetchFn?: typeof fetch;
  /** Replaces the DNS check. Tests pass a stub; production uses DNS-over-HTTPS. */
  hostIsPublic?: (host: string) => Promise<boolean>;
  timeoutMs?: number;
};

export const WORDPRESS_TIMEOUT_MS = 15_000;
export const MAX_TITLE = 300;
export const MAX_CONTENT = 100_000;

export type SiteCheck = { ok: true; base: string } | { ok: false; error: string };

/** Normalises a user-entered site address and refuses anything that is not a public https site on port 443. */
export async function checkWordPressSite(input: string, deps: WpDeps = {}): Promise<SiteCheck> {
  const valid = validateCmsEndpoint(input);
  if (!valid.ok) return valid;
  const url = new URL(valid.url);
  if (url.port) return { ok: false, error: 'The site must use the standard https port.' };
  const publicHost = await (deps.hostIsPublic ?? ((host: string) => resolvesToPublicAddress(host)))(url.hostname);
  if (!publicHost) return { ok: false, error: 'That address does not resolve to a public site.' };
  return { ok: true, base: valid.url };
}

export function encodeWpSecret(username: string, appPassword: string): string {
  return JSON.stringify({ u: username, p: appPassword });
}

export function decodeWpSecret(plain: string): { username: string; appPassword: string } | null {
  try {
    const parsed = JSON.parse(plain) as { u?: unknown; p?: unknown };
    if (typeof parsed.u === 'string' && typeof parsed.p === 'string' && parsed.u && parsed.p) {
      return { username: parsed.u, appPassword: parsed.p };
    }
  } catch {
    /* fall through */
  }
  return null;
}

function authHeader(creds: WpCredentials): string {
  const raw = `${creds.username}:${creds.appPassword}`;
  const bytes = new TextEncoder().encode(raw);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return `Basic ${btoa(binary)}`;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Small, safe Markdown subset: headings, paragraphs and line breaks. Everything else is text, HTML is escaped. */
export function markdownToHtml(markdown: string): string {
  return markdown
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const heading = /^(#{1,3})\s+(.+)$/.exec(block);
      if (heading && !block.includes('\n')) {
        const level = heading[1]!.length + 1;
        return `<h${level}>${escapeHtml(heading[2]!)}</h${level}>`;
      }
      return `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`;
    })
    .join('\n');
}

export type WpOutcome =
  /** 2xx with a remote id: the destination holds the item. */
  | { kind: 'ok'; remoteId: string; remoteUrl: string; status: string }
  /** 3xx or 4xx: the destination refused it, nothing was created. Safe to ask for a fresh approval. */
  | { kind: 'rejected'; httpStatus: number }
  /** Network error, timeout, 5xx or a 2xx without an id. It may have been created: read back before any retry. */
  | { kind: 'unknown'; reason: string };

async function wpCall(
  creds: WpCredentials,
  path: string,
  payload: Record<string, unknown>,
  deps: WpDeps,
): Promise<{ res: Response } | { error: string }> {
  const fetchFn = defaultPortFetcher(deps.fetchFn ?? fetch);
  try {
    const res = await fetchFn(`${creds.base}/wp-json/wp/v2/${path}`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        authorization: authHeader(creds),
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(deps.timeoutMs ?? WORDPRESS_TIMEOUT_MS),
    });
    return { res };
  } catch (err) {
    return { error: err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'network_error' };
  }
}

/** Creates a draft, or a `future` post when `scheduledFor` (epoch ms) is set. Never `publish`. */
export async function createWordPressPost(
  creds: WpCredentials,
  post: { title: string; bodyMd: string; scheduledFor: number | null },
  deps: WpDeps = {},
): Promise<WpOutcome> {
  const scheduled = post.scheduledFor !== null && post.scheduledFor > Date.now();
  const payload: Record<string, unknown> = {
    title: post.title.slice(0, MAX_TITLE),
    content: markdownToHtml(post.bodyMd).slice(0, MAX_CONTENT),
    status: scheduled ? 'future' : 'draft',
  };
  if (scheduled) payload.date_gmt = new Date(post.scheduledFor!).toISOString().slice(0, 19);
  const sent = await wpCall(creds, 'posts', payload, deps);
  if ('error' in sent) return { kind: 'unknown', reason: sent.error };
  const { res } = sent;
  if (res.status >= 300 && res.status < 500) return { kind: 'rejected', httpStatus: res.status };
  if (res.status >= 500 || !res.ok) return { kind: 'unknown', reason: `http_${res.status}` };
  const data = (await res.json().catch(() => null)) as { id?: unknown; link?: unknown; status?: unknown } | null;
  const id = typeof data?.id === 'number' || typeof data?.id === 'string' ? String(data.id) : '';
  if (!id) return { kind: 'unknown', reason: 'response_without_id' };
  const link = typeof data?.link === 'string' ? data.link.slice(0, 500) : '';
  return { kind: 'ok', remoteId: id, remoteUrl: link, status: typeof data?.status === 'string' ? data.status : payload.status as string };
}

/** Moves a scheduled post back to draft so WordPress does not publish it. */
export async function revertWordPressPostToDraft(
  creds: WpCredentials,
  remoteId: string,
  deps: WpDeps = {},
): Promise<{ ok: boolean; httpStatus?: number }> {
  if (!/^\d{1,12}$/.test(remoteId)) return { ok: false };
  const sent = await wpCall(creds, `posts/${remoteId}`, { status: 'draft' }, deps);
  if ('error' in sent) return { ok: false };
  return { ok: sent.res.ok, httpStatus: sent.res.status };
}
