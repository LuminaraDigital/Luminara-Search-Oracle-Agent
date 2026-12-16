/**
 * Full-page social sign-in (Google, Microsoft), used when a popup cannot work: the browser
 * blocked it, or the page runs inside an app's built-in browser. No Firebase import here, so the
 * app shell can check for a sign-in in flight before it loads the Auth SDK.
 */

export type SocialProvider = 'google' | 'microsoft';

export type SocialRedirectIntent = {
  kind: SocialProvider;
  keepSignedIn: boolean;
  signup: boolean;
};

const INTENT_KEY = 'luminara.socialRedirect';

/**
 * Hosts whose Worker serves Firebase's /__/auth pages (worker/firebaseAuthProxy.ts). On them the
 * sign-in pages are first-party, which a full-page sign-in needs: browsers that partition
 * third-party storage lose the result when the pages live on firebaseapp.com.
 */
export const FIRST_PARTY_AUTH_HOSTS: readonly string[] = ['www.luminarasuite.com', 'staging.luminarasuite.com'];

/**
 * The auth domain for this page: its own host where the Worker serves the auth pages.
 * VITE_FIRST_PARTY_AUTH=off at build time turns this off (back to firebaseapp.com everywhere).
 */
export function authDomainForHost(configured: string, hostname: string, switchValue?: unknown): string {
  if (String(switchValue ?? '').trim().toLowerCase() === 'off') return configured;
  const host = hostname.trim().toLowerCase();
  if (!FIRST_PARTY_AUTH_HOSTS.includes(host)) return configured;
  if (!configured.toLowerCase().endsWith('.firebaseapp.com')) return configured;
  return host;
}

/** In-app browsers (Instagram, Facebook, LinkedIn, TikTok and others) where popups do not return. */
export function isEmbeddedBrowser(userAgent: string): boolean {
  return /FBAN|FBAV|FB_IAB|Instagram|LinkedInApp|BytedanceWebview|musical_ly|TikTok|Snapchat|Pinterest|Line\/|MicroMessenger|; wv\)/i.test(
    userAgent,
  );
}

function store(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function saveSocialRedirectIntent(intent: SocialRedirectIntent): void {
  try {
    store()?.setItem(INTENT_KEY, JSON.stringify(intent));
  } catch {
    /* storage full or blocked: the sign-in still completes, without the signup extras */
  }
}

/** True while a full-page sign-in is coming back to this tab. */
export function hasSocialRedirectIntent(): boolean {
  try {
    return Boolean(store()?.getItem(INTENT_KEY));
  } catch {
    return false;
  }
}

/** Reads and clears the intent, so a reload never replays it. */
export function takeSocialRedirectIntent(): SocialRedirectIntent | null {
  const s = store();
  if (!s) return null;
  let raw: string | null = null;
  try {
    raw = s.getItem(INTENT_KEY);
    s.removeItem(INTENT_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SocialRedirectIntent>;
    if (parsed.kind !== 'google' && parsed.kind !== 'microsoft') return null;
    return { kind: parsed.kind, keepSignedIn: parsed.keepSignedIn === true, signup: parsed.signup === true };
  } catch {
    return null;
  }
}

export type SocialRedirectOutcome =
  | { ok: true; kind: SocialProvider; signup: boolean }
  | { ok: false; kind: SocialProvider; error: unknown };

/** Fired on window when a full-page sign-in comes back, with the outcome as detail. */
export const SOCIAL_REDIRECT_EVENT = 'luminara-social-redirect';
