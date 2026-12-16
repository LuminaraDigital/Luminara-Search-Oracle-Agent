/**
 * Serves Firebase Auth's helper pages (/__/auth/handler, /__/auth/iframe and their scripts) from
 * this site by passing them through to the project's firebaseapp.com host. With the web app's
 * auth domain set to this host (services/auth/socialRedirect.ts), Google and Microsoft sign-in run
 * first-party, so browsers that partition third-party storage still return the sign-in result.
 */
import type { Env } from './env';
import { HSTS_VALUE } from './security';

const PROXIED_PREFIX = '/__/auth/';
const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST']);
/** Request headers that belong to this site or its edge and never go to Firebase. */
const DROPPED_REQUEST_HEADERS = ['cookie', 'authorization', 'host', 'x-real-ip', 'true-client-ip'];
const DROPPED_REQUEST_PREFIXES = ['cf-', 'x-forwarded-'];

export function isFirebaseAuthPath(pathname: string): boolean {
  return pathname.startsWith(PROXIED_PREFIX);
}

/** The firebaseapp.com host for this Worker's Firebase project, or null when none is set. */
export function firebaseAuthUpstream(env: Pick<Env, 'FIREBASE_PROJECT_ID'>): string | null {
  const project = (env.FIREBASE_PROJECT_ID || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{4,61}[a-z0-9]$/.test(project)) return null;
  return `https://${project}.firebaseapp.com`;
}

export async function handleFirebaseAuthProxy(
  request: Request,
  env: Pick<Env, 'FIREBASE_PROJECT_ID'>,
  fetcher: typeof fetch = fetch,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!isFirebaseAuthPath(url.pathname)) return null;
  const upstream = firebaseAuthUpstream(env);
  if (!upstream) return new Response('Not found', { status: 404 });
  if (!ALLOWED_METHODS.has(request.method)) {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD, POST' } });
  }
  const headers = new Headers(request.headers);
  for (const name of DROPPED_REQUEST_HEADERS) headers.delete(name);
  for (const name of [...headers.keys()]) {
    if (DROPPED_REQUEST_PREFIXES.some((prefix) => name.startsWith(prefix))) headers.delete(name);
  }
  const target = new URL(url.pathname + url.search, upstream);
  try {
    const res = await fetcher(target.toString(), {
      method: request.method,
      headers,
      body: request.method === 'POST' ? request.body : undefined,
      redirect: 'manual',
    });
    const out = new Headers(res.headers);
    // Firebase's cookies are for firebaseapp.com; they never land on this site.
    out.delete('set-cookie');
    out.set('X-Content-Type-Options', 'nosniff');
    out.set('Strict-Transport-Security', HSTS_VALUE);
    out.set('X-Robots-Tag', 'noindex');
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
  } catch {
    return new Response('Sign-in is temporarily unavailable. Try again.', {
      status: 502,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}
