/**
 * Browser Firebase Auth (email/password, Google and Microsoft).
 * Email/password goes through the Worker (IP-throttled Identity Toolkit) then
 * hydrates the client SDK. Google and Microsoft use the popup SDK path.
 * Optional App Check (reCAPTCHA Enterprise) attaches when VITE_FIREBASE_APPCHECK_SITE_KEY is set.
 */
import { initializeApp, type FirebaseApp, getApps } from 'firebase/app';
import * as firebaseAuthSdk from 'firebase/auth';
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  onIdTokenChanged,
  GoogleAuthProvider,
  OAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  linkWithCredential,
  verifyBeforeUpdateEmail,
  EmailAuthProvider,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  deleteUser,
  type Auth,
  type AuthProvider,
  type OAuthCredential,
  type User,
} from 'firebase/auth';
import { resolveFirebaseWebConfig } from './firebasePublicConfig';
import {
  clearPersistedAuthSession,
  markPersistedAuthSession,
  readCachedFirebaseIdToken,
  writeCachedFirebaseIdToken,
} from './firebaseIdToken';
import { ensureAppCheck, getAppCheckTokenForBackend, isAppCheckConfigured } from './firebaseAppCheck';
import { resetAccountBoot, startAccountBoot } from './accountBoot';
import { clearQuotaSnapshot } from '../plans/quotaSnapshot';
import {
  authDomainForHost,
  isEmbeddedBrowser,
  saveSocialRedirectIntent,
  SOCIAL_REDIRECT_EVENT,
  takeSocialRedirectIntent,
  type SocialProvider,
  type SocialRedirectOutcome,
} from './socialRedirect';

export type { User };
export { isAppCheckConfigured };

/** True when VITE_FIREBASE_* is present (signup/signin UI can show). */
export function isFirebaseConfigured(): boolean {
  return readConfig() !== null;
}

export interface FirebasePublicConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  messagingSenderId?: string;
  storageBucket?: string;
}

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let cachedUser: User | null = null;
let initAttempted = false;
const userListeners = new Set<(user: User | null) => void>();

function notifyUserListeners(user: User | null): void {
  for (const fn of userListeners) {
    try { fn(user); } catch { /* ignore listener errors */ }
  }
}

function readConfig(): FirebasePublicConfig | null {
  return resolveFirebaseWebConfig((import.meta as any).env || {});
}

/** Initializes the Firebase app and App Check. Null when VITE_FIREBASE_* is missing. */
export function ensureFirebaseApp(): FirebaseApp | null {
  if (app) return app;
  const cfg = readConfig();
  if (!cfg) return null;
  const existing = getApps()[0];
  const hostname = typeof window !== 'undefined' ? window.location?.hostname || '' : '';
  const firstPartySwitch = ((import.meta as { env?: Record<string, unknown> }).env || {}).VITE_FIRST_PARTY_AUTH;
  app = existing ?? initializeApp({ ...cfg, authDomain: authDomainForHost(cfg.authDomain, hostname, firstPartySwitch) });
  ensureAppCheck(app);
  return app;
}

function ensureAuth(): Auth {
  if (auth) return auth;
  const ready = ensureFirebaseApp();
  if (!ready) throw new Error('Firebase is not configured. Add VITE_FIREBASE_* to your .env.');
  auth = getAuth(ready);
  return auth;
}

let inFlightClear: Promise<void> | null = null;

async function clearSessionCookie(): Promise<void> {
  if (typeof window === 'undefined' || !window.location) return;
  const base = window.location.origin || '';
  if (!base) return;
  if (inFlightClear) {
    await inFlightClear;
    return;
  }
  const p = (async () => {
    try {
      await fetch(`${base}/api/auth/logout`, {
        method: 'POST',
        credentials: 'same-origin',
      });
    } catch {
      /* ignore logout cookie clearing errors */
    }
  })();
  inFlightClear = p;
  await p;
  if (inFlightClear === p) inFlightClear = null;
}

/** Every user change goes through here, so the previous account's boot and plan never reach the next. */
function setCachedUser(user: User | null): void {
  if (cachedUser?.uid !== user?.uid) {
    resetAccountBoot();
    clearQuotaSnapshot();
  }
  cachedUser = user;
}

async function refreshCachedToken(user: User | null): Promise<void> {
  const previous = cachedUser;
  setCachedUser(user);
  if (!user) {
    if (previous) clearPersistedAuthSession();
    const hadSession = readCachedFirebaseIdToken() !== null;
    writeCachedFirebaseIdToken(null);
    notifyUserListeners(null);
    if (hadSession) {
      await clearSessionCookie();
    }
    return;
  }
  markPersistedAuthSession();
  const nextToken = await user.getIdToken().catch(() => null);
  // A sign-out or switch while the token was minted: it belongs to nobody signed in now.
  if (cachedUser?.uid !== user.uid) return;
  writeCachedFirebaseIdToken(nextToken);
  if (nextToken) startAccountBoot(nextToken);
  notifyUserListeners(user);
}

/** Fills the token cache and starts the boot request before listeners render. */
export async function primeSignedInBoot(): Promise<void> {
  const user = await whenFirebaseAuthReady();
  if (user) await refreshCachedToken(user);
}

/**
 * Starts listening for auth / ID-token changes and keeps a sync cache for apiClient.
 * Uses onIdTokenChanged so refreshed tokens (hourly) stay current for Worker calls.
 * Safe to call once from the app shell or AuthPanel.
 */
export function startFirebaseAuthListener(): () => void {
  if (!isFirebaseConfigured()) return () => {};
  if (initAttempted && auth) {
    return () => {};
  }
  initAttempted = true;
  const a = ensureAuth();
  void completeSocialRedirect(a);
  return onIdTokenChanged(a, (u) => { void refreshCachedToken(u); });
}

/** Subscribe to Firebase user changes (also receives the current cached user immediately). */
export function subscribeFirebaseUser(fn: (user: User | null) => void): () => void {
  userListeners.add(fn);
  fn(cachedUser);
  startFirebaseAuthListener();
  return () => { userListeners.delete(fn); };
}

/** Sync snapshot used by Worker proxy headers (refreshed by the auth listener). */
export function getFirebaseIdTokenSync(): string | null {
  return readCachedFirebaseIdToken();
}

export function getFirebaseUserSync(): User | null {
  return cachedUser;
}

/** Fresh token (forces refresh when forceRefresh is true). */
export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  if (!isFirebaseConfigured()) return null;
  const a = ensureAuth();
  const user = a.currentUser;
  if (!user) {
    writeCachedFirebaseIdToken(null);
    setCachedUser(null);
    return null;
  }
  const token = await user.getIdToken(forceRefresh);
  if (a.currentUser?.uid !== user.uid) return null;
  writeCachedFirebaseIdToken(token);
  setCachedUser(user);
  return token;
}

type AuthWithReady = Auth & { authStateReady?: () => Promise<void> };

/** Wait until persisted auth has settled, without clearing a token that arrives late. */
async function waitForAuthUser(a: Auth): Promise<User | null> {
  const ready = (a as AuthWithReady).authStateReady;
  if (typeof ready === 'function') {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 8_000);
      Promise.resolve()
        .then(() => ready.call(a))
        .then(() => {
          clearTimeout(timer);
          resolve();
        }, () => {
          clearTimeout(timer);
          resolve();
        });
    });
  }
  return a.currentUser;
}

/**
 * Resolves with the current authenticated user after persisted auth has settled.
 */
export async function whenFirebaseAuthReady(): Promise<User | null> {
  if (!isFirebaseConfigured()) return null;
  try {
    const a = ensureAuth();
    return await waitForAuthUser(a);
  } catch {
    return null;
  }
}

/**
 * Ensure the sync ID-token cache is filled when Firebase already has a session.
 * Hosted key checks read that cache synchronously; quota and crawler routes await a token.
 */
export async function ensureFirebaseIdTokenCached(): Promise<string | null> {
  const cached = getFirebaseIdTokenSync();
  if (cached) return cached;
  if (!isFirebaseConfigured()) return null;
  try {
    const a = ensureAuth();
    const user = await waitForAuthUser(a);
    if (!user) return getFirebaseIdTokenSync();
    return await getFirebaseIdToken(false);
  } catch {
    return getFirebaseIdTokenSync();
  }
}

type WorkerCredentialOk = {
  ok: true;
  idToken: string;
  refreshToken: string;
  localId: string;
  email: string;
  expiresIn: string;
};

type WorkerCredentialErr = {
  ok: false;
  status: number;
  error: string;
  code: string;
};

async function workerCredential(
  path: '/api/auth/sign-up' | '/api/auth/sign-in',
  email: string,
  password: string,
): Promise<WorkerCredentialOk | WorkerCredentialErr> {
  if (typeof window === 'undefined' || !window.location) {
    return { ok: false, status: 500, error: 'Auth requires a browser context.', code: 'NO_BROWSER' };
  }
  ensureAuth();
  const appCheckToken = await getAppCheckTokenForBackend();
  let res: Response;
  try {
    res = await fetch(`${window.location.origin}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(appCheckToken ? { 'X-Firebase-AppCheck': appCheckToken } : {}),
      },
      credentials: 'same-origin',
      body: JSON.stringify({
        email: email.trim(),
        password,
        ...(appCheckToken ? { appCheckToken } : {}),
      }),
    });
  } catch {
    return {
      ok: false,
      status: 503,
      error: 'Authentication service is unreachable. Check your connection and try again.',
      code: 'NETWORK_ERROR',
    };
  }
  let body: {
    ok?: boolean;
    idToken?: string;
    refreshToken?: string;
    localId?: string;
    email?: string;
    expiresIn?: string;
    error?: string;
    code?: string;
  } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    body = {};
  }
  if (!res.ok || !body.idToken || !body.refreshToken || !body.localId) {
    return {
      ok: false,
      status: res.status,
      error: body.error || 'Authentication failed.',
      code: body.code || 'AUTH_FAILED',
    };
  }
  return {
    ok: true,
    idToken: body.idToken,
    refreshToken: body.refreshToken,
    localId: body.localId,
    email: body.email || email.trim(),
    expiresIn: body.expiresIn || '3600',
  };
}

export const MIN_PASSWORD_LENGTH = 8;

async function applyAuthPersistence(keepSignedIn = false): Promise<void> {
  try {
    const a = ensureAuth();
    const setPersistenceFn = (firebaseAuthSdk as { setPersistence?: (auth: Auth, p: unknown) => Promise<void> })
      .setPersistence;
    const persistence = keepSignedIn
      ? (firebaseAuthSdk as { browserLocalPersistence?: unknown }).browserLocalPersistence
      : (firebaseAuthSdk as { browserSessionPersistence?: unknown }).browserSessionPersistence;
    if (typeof setPersistenceFn === 'function' && persistence) {
      await setPersistenceFn(a, persistence);
    }
  } catch {
    /* ignore persistence errors in restricted storage or test mocks */
  }
}

/**
 * Hydrate the Firebase client SDK after a successful Worker-mediated auth.
 * Reuses the same credentials once so onIdTokenChanged / persistence keep working.
 * App Check (when enforced) still protects direct Toolkit calls that skip the Worker.
 */
async function hydrateClientSession(email: string, password: string): Promise<User> {
  const cred = await signInWithEmailAndPassword(ensureAuth(), email.trim(), password);
  await linkPendingSocialSignIn(cred.user);
  await refreshCachedToken(cred.user);
  return cred.user;
}

function throwWorkerAuthError(err: WorkerCredentialErr): never {
  const code =
    err.code === 'ACCOUNT_RATE_LIMITED'
      ? 'ACCOUNT_RATE_LIMITED'
      : err.status === 429
        ? 'auth/too-many-requests'
        : err.code === 'APP_CHECK_REQUIRED' || err.code === 'APP_CHECK_INVALID'
          ? 'auth/app-check-required'
          : err.code === 'INVALID_EMAIL'
            ? 'auth/invalid-email'
            : err.code === 'WEAK_PASSWORD'
              ? 'auth/weak-password'
              : err.code === 'AUTH_UNAVAILABLE'
                ? 'AUTH_UNAVAILABLE'
                : err.code === 'NETWORK_ERROR'
                  ? 'NETWORK_ERROR'
                  : err.code === 'SIGN_UP_FAILED'
                    ? 'auth/email-already-in-use'
                    : err.code === 'SIGN_IN_FAILED'
                      ? 'auth/invalid-credential'
                      : 'auth/credential-gateway';
  throw Object.assign(new Error(err.error), { code });
}

function shouldFallbackToBrowserSdk(err: WorkerCredentialErr): boolean {
  if (err.status === 429) return false;
  if (err.code === 'APP_CHECK_REQUIRED' || err.code === 'APP_CHECK_INVALID') return false;
  if (err.code === 'INVALID_EMAIL' || err.code === 'WEAK_PASSWORD') return false;
  return err.status >= 500 || err.code === 'AUTH_UNAVAILABLE' || err.code === 'NETWORK_ERROR';
}

/**
 * Sign up via Worker (rate-limited Identity Toolkit), then hydrate the client SDK.
 * Falls back to the browser Firebase SDK only when the Worker gateway is unreachable or returns
 * 503 AUTH_UNAVAILABLE (e.g. local dev without Worker or upstream API key restriction).
 */
export async function signUpWithEmail(
  email: string,
  password: string,
  opts?: { keepSignedIn?: boolean },
): Promise<User> {
  await applyAuthPersistence(opts?.keepSignedIn ?? false);
  const gated = await workerCredential('/api/auth/sign-up', email, password);
  if (!gated.ok) {
    if (!shouldFallbackToBrowserSdk(gated)) {
      throwWorkerAuthError(gated);
    }
    const createFn = (
      firebaseAuthSdk as {
        createUserWithEmailAndPassword?: (auth: Auth, email: string, password: string) => Promise<{ user: User }>;
      }
    ).createUserWithEmailAndPassword;
    if (typeof createFn === 'function') {
      const cred = await createFn(ensureAuth(), email.trim(), password);
      await refreshCachedToken(cred.user);
      return cred.user;
    }
    throwWorkerAuthError(gated);
  }
  try {
    return await hydrateClientSession(email, password);
  } catch {
    // Worker already created the account; hydrate may race. Retry sign-in once.
    return hydrateClientSession(email, password);
  }
}

/**
 * Sign in via Worker (rate-limited Identity Toolkit), then hydrate the client SDK.
 */
export type SignInPhase = 'checking' | 'opening';

export async function signInWithEmail(
  email: string,
  password: string,
  opts?: { keepSignedIn?: boolean; onPhase?: (phase: SignInPhase) => void },
): Promise<User> {
  await applyAuthPersistence(opts?.keepSignedIn ?? false);
  opts?.onPhase?.('checking');
  const gated = await workerCredential('/api/auth/sign-in', email, password);
  if (!gated.ok) {
    if (!shouldFallbackToBrowserSdk(gated)) {
      throwWorkerAuthError(gated);
    }
    return hydrateClientSession(email, password);
  }
  opts?.onPhase?.('opening');
  return hydrateClientSession(email, password);
}

export type { SocialProvider };

/** Firebase providerId for each social sign-in. */
export const SOCIAL_PROVIDER_IDS: Record<SocialProvider, string> = {
  google: 'google.com',
  microsoft: 'microsoft.com',
};

export const SOCIAL_PROVIDER_LABELS: Record<SocialProvider, string> = {
  google: 'Google',
  microsoft: 'Microsoft',
};

/** The social sign-in an account uses when it has no password, or null. */
export function socialProviderOf(user: { providerData?: { providerId: string }[] } | null): SocialProvider | null {
  const ids = user?.providerData?.map((row) => row.providerId) || [];
  if (ids.includes('password')) return null;
  if (ids.includes(SOCIAL_PROVIDER_IDS.google)) return 'google';
  if (ids.includes(SOCIAL_PROVIDER_IDS.microsoft)) return 'microsoft';
  return null;
}

/**
 * Popup provider for a social sign-in. Microsoft uses the "common" tenant, so both
 * personal (Outlook, Hotmail, Live) and work or school accounts can sign in.
 */
export function socialAuthProvider(kind: SocialProvider): AuthProvider {
  if (kind === 'microsoft') {
    const provider = new OAuthProvider(SOCIAL_PROVIDER_IDS.microsoft);
    provider.addScope('email');
    provider.addScope('profile');
    provider.setCustomParameters({ prompt: 'select_account' });
    return provider;
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return provider;
}

/**
 * A social sign-in refused because its email already belongs to another sign-in method.
 * Kept in memory only, and linked once the person signs in the way they did before.
 */
let pendingSocialLink: { kind: SocialProvider; credential: OAuthCredential; email: string } | null = null;

function rememberPendingSocialLink(kind: SocialProvider, err: unknown): void {
  const email = (err as { customData?: { email?: string } })?.customData?.email;
  const credential = kind === 'google'
    ? GoogleAuthProvider.credentialFromError(err as never)
    : OAuthProvider.credentialFromError(err as never);
  pendingSocialLink = credential && email ? { kind, credential, email: email.trim().toLowerCase() } : null;
}

/** Which social sign-in waits to be linked after the next sign-in, if any. */
export function pendingSocialLinkProvider(): SocialProvider | null {
  return pendingSocialLink?.kind ?? null;
}

/**
 * Links a waiting social sign-in to the account that just signed in, only when the
 * emails match. A failed link never fails the sign-in itself.
 */
async function linkPendingSocialSignIn(user: User): Promise<SocialProvider | null> {
  const pending = pendingSocialLink;
  pendingSocialLink = null;
  if (!pending) return null;
  if ((user.email || '').trim().toLowerCase() !== pending.email) return null;
  if (user.providerData.some((row) => row.providerId === SOCIAL_PROVIDER_IDS[pending.kind])) return null;
  try {
    await linkWithCredential(user, pending.credential);
    return pending.kind;
  } catch {
    return null;
  }
}

/** Popup failures where a full-page sign-in still works. */
const REDIRECT_FALLBACK_CODES = new Set([
  'auth/popup-blocked',
  'auth/operation-not-supported-in-this-environment',
]);

/** A full-page sign-in only comes back reliably when the auth pages are served by this site. */
function canUseFullPageSignIn(a: Auth): boolean {
  if (typeof window === 'undefined' || !window.location) return false;
  return a.config.authDomain === window.location.hostname;
}

async function startFullPageSignIn(
  a: Auth,
  provider: AuthProvider,
  kind: SocialProvider,
  opts: { keepSignedIn?: boolean; signup?: boolean },
): Promise<never> {
  saveSocialRedirectIntent({ kind, keepSignedIn: opts.keepSignedIn ?? false, signup: opts.signup ?? false });
  await signInWithRedirect(a, provider);
  // The page is navigating away; keep the caller waiting instead of resolving.
  return new Promise<never>(() => {});
}

export type SocialSignInOptions = { keepSignedIn?: boolean; signup?: boolean };

/**
 * Google or Microsoft sign-in. Opens a popup straight from the click (nothing is awaited before
 * it, so Safari keeps it), and falls back to a full-page sign-in when the popup is blocked or the
 * page runs inside an app's built-in browser.
 */
export async function signInWithSocial(kind: SocialProvider, opts?: SocialSignInOptions): Promise<User> {
  const a = ensureAuth();
  // Queued inside the Auth SDK ahead of the sign-in, so it applies without delaying the popup.
  const persisting = applyAuthPersistence(opts?.keepSignedIn ?? false);
  const provider = socialAuthProvider(kind);
  const fullPage = canUseFullPageSignIn(a);
  if (fullPage && typeof navigator !== 'undefined' && isEmbeddedBrowser(navigator.userAgent || '')) {
    await persisting;
    return startFullPageSignIn(a, provider, kind, opts ?? {});
  }
  let cred;
  try {
    cred = await signInWithPopup(a, provider);
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (fullPage && REDIRECT_FALLBACK_CODES.has(code)) {
      await persisting;
      return startFullPageSignIn(a, provider, kind, opts ?? {});
    }
    if (code === 'auth/account-exists-with-different-credential') {
      rememberPendingSocialLink(kind, err);
    }
    reportSocialFailure(kind, err);
    throw Object.assign(err instanceof Error ? err : new Error(String(err)), { provider: kind });
  }
  await persisting;
  if (pendingSocialLink?.kind !== kind) await linkPendingSocialSignIn(cred.user);
  else pendingSocialLink = null;
  await refreshCachedToken(cred.user);
  return cred.user;
}

let socialRedirectError: unknown = null;

/** The error a full-page sign-in came back with, once; the sign-in panel shows it. */
export function takeSocialRedirectError(): unknown {
  const err = socialRedirectError;
  socialRedirectError = null;
  return err;
}

/** Finishes a full-page sign-in when this tab comes back from it. */
async function completeSocialRedirect(a: Auth): Promise<void> {
  const intent = takeSocialRedirectIntent();
  if (!intent) return;
  let outcome: SocialRedirectOutcome;
  try {
    const cred = await getRedirectResult(a);
    if (!cred) return;
    // Only now: a sign-in that never came back leaves the current session's persistence alone.
    await applyAuthPersistence(intent.keepSignedIn);
    await refreshCachedToken(cred.user);
    outcome = { ok: true, kind: intent.kind, signup: intent.signup };
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/account-exists-with-different-credential') rememberPendingSocialLink(intent.kind, err);
    reportSocialFailure(intent.kind, err);
    socialRedirectError = Object.assign(err instanceof Error ? err : new Error(String(err)), { provider: intent.kind });
    outcome = { ok: false, kind: intent.kind, error: socialRedirectError };
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SOCIAL_REDIRECT_EVENT, { detail: outcome }));
  }
}

export function signInWithGoogle(opts?: SocialSignInOptions): Promise<User> {
  return signInWithSocial('google', opts);
}

export function signInWithMicrosoft(opts?: SocialSignInOptions): Promise<User> {
  return signInWithSocial('microsoft', opts);
}

/**
 * Requests a password-reset email via the Worker (IP-throttled, anti-enumeration).
 * Always resolves on HTTP 200 with a neutral message; never reveals whether the
 * email exists. Throws only on network / hard server failures (429, 5xx, invalid).
 */
export async function resetPasswordWithEmail(email: string): Promise<{ success: true; message: string }> {
  const trimmed = email.trim();
  if (!trimmed) {
    throw Object.assign(new Error('Enter your email to reset your password.'), { code: 'auth/missing-email' });
  }
  if (typeof window === 'undefined' || !window.location) {
    throw new Error('Password reset requires a browser context.');
  }
  ensureAuth();
  const appCheckToken = await getAppCheckTokenForBackend();
  const base = window.location.origin || '';
  const res = await fetch(`${base}/api/auth/reset-password`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(appCheckToken ? { 'X-Firebase-AppCheck': appCheckToken } : {}),
    },
    credentials: 'same-origin',
    body: JSON.stringify({
      email: trimmed,
      ...(appCheckToken ? { appCheckToken } : {}),
    }),
  });
  let body: { success?: boolean; message?: string; error?: string; code?: string } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    body = {};
  }
  if (res.status === 401 && (body.code === 'APP_CHECK_REQUIRED' || body.code === 'APP_CHECK_INVALID')) {
    throw Object.assign(
      new Error(
        body.error ||
          (isAppCheckConfigured()
            ? 'App Check token rejected. Refresh and try again.'
            : 'App Check is required. Rebuild with VITE_FIREBASE_APPCHECK_SITE_KEY.'),
      ),
      { code: 'auth/app-check-required' },
    );
  }
  if (res.status === 429) {
    throw Object.assign(new Error(body.error || 'Too many reset attempts. Wait and try again.'), {
      code: 'auth/too-many-requests',
    });
  }
  if (res.status === 400) {
    throw Object.assign(new Error(body.error || 'Enter a valid email address.'), {
      code: 'auth/invalid-email',
    });
  }
  if (!res.ok) {
    throw Object.assign(
      new Error(body.error || 'Password reset is temporarily unavailable. Try again later.'),
      { code: body.code || 'auth/reset-unavailable' },
    );
  }
  return {
    success: true,
    message:
      body.message ||
      'If an account exists with this email address, a password reset link has been dispatched.',
  };
}

export async function changeEmailAddress(nextEmail: string): Promise<void> {
  const user = ensureAuth().currentUser;
  const email = nextEmail.trim();
  if (!user || !email) throw new Error('Sign in again, then enter the new email.');
  await verifyBeforeUpdateEmail(user, email);
}

/** Fresh ID token after the user proves they still hold the sign-in. */
export async function reauthenticateForDelete(password?: string): Promise<string> {
  const auth = ensureAuth();
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in again, then delete the account.');
  const social = socialProviderOf(user);
  if (social) {
    await reauthenticateWithPopup(user, socialAuthProvider(social));
  } else if (user.email && password) {
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
  } else {
    throw new Error('Sign in again, then delete the account.');
  }
  return user.getIdToken(true);
}

export async function deleteCurrentFirebaseUser(): Promise<void> {
  const user = ensureAuth().currentUser;
  if (!user) return;
  await deleteUser(user);
}

export async function signOutFirebase(): Promise<void> {
  clearPersistedAuthSession();
  pendingSocialLink = null;
  if (!isFirebaseConfigured()) return;
  await signOut(ensureAuth());
  await refreshCachedToken(null);
}

function providerLabel(err: unknown): string {
  const kind = (err as { provider?: SocialProvider })?.provider;
  return kind && SOCIAL_PROVIDER_LABELS[kind] ? `${SOCIAL_PROVIDER_LABELS[kind]} ` : '';
}

function otherSignInOptions(err: unknown): string {
  const kind = (err as { provider?: SocialProvider })?.provider;
  const others = (Object.keys(SOCIAL_PROVIDER_LABELS) as SocialProvider[])
    .filter((key) => key !== kind)
    .map((key) => SOCIAL_PROVIDER_LABELS[key]);
  return `${others.join(', ')} or your email and password`;
}

/** Maps Firebase Auth error codes to short user-facing copy (no account-existence leaks). */
export function friendlyFirebaseError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  switch (code) {
    case 'auth/email-already-in-use':
    case 'auth/credential-gateway':
      // Anti-enumeration: do not confirm the email is registered.
      return 'Could not create an account with those details. Try signing in or reset your password.';
    case 'auth/invalid-email':
      return 'Enter a valid email address.';
    case 'auth/weak-password':
      return `Use a password with at least ${MIN_PASSWORD_LENGTH} characters.`;
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      if (providerLabel(err)) return socialProviderFailed(err);
      return 'Email or password is incorrect.';
    case 'ACCOUNT_RATE_LIMITED':
      return (err as Error)?.message || 'Too many failed sign-in attempts. This account is temporarily locked.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a minute and try again.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
    case 'auth/user-cancelled':
      return providerLabel(err) ? `${providerLabel(err)}sign-in was cancelled.` : 'Sign-in was cancelled.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the sign-in window. Allow pop-ups for this site and try again.';
    case 'auth/account-exists-with-different-credential':
      // Neutral copy: the provider email is not proof of ownership, so do not confirm an account.
      return `Could not finish ${providerLabel(err)}sign-in. If you already use Luminara with this email, sign in with ${otherSignInOptions(err)} as before, and ${providerLabel(err).trim() || 'this sign-in'} will be added to that account.`;
    case 'auth/credential-already-in-use':
      return 'That sign-in already belongs to a different Luminara account.';
    case 'auth/operation-not-allowed':
      return 'This sign-in option is not available right now. Use another option.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized in Firebase Authentication settings.';
    case 'auth/missing-email':
      return 'Enter your email to reset your password.';
    case 'AUTH_UNAVAILABLE':
      return 'Authentication is temporarily unavailable. Wait a moment and try again.';
    case 'RESET_UNAVAILABLE':
    case 'auth/reset-unavailable':
      return 'Password reset is temporarily unavailable. Try again later.';
    case 'NETWORK_ERROR':
    case 'auth/network-request-failed':
      return 'Network error while reaching authentication service. Check your connection and try again.';
    default:
      if (providerLabel(err)) return socialProviderFailed(err);
      return (err as Error)?.message || 'Sign-in failed. Try again.';
  }
}

/** A Google or Microsoft sign-in that the provider or Firebase refused, in words a person can act on. */
function socialProviderFailed(err: unknown): string {
  return `${providerLabel(err).trim()} could not confirm your sign-in. Try again, or use another sign-in option.`;
}

/** Leaves Firebase's own reason in the console, so a refused Google or Microsoft sign-in can be diagnosed. */
function reportSocialFailure(kind: SocialProvider, err: unknown): void {
  const code = (err as { code?: string })?.code || '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request' || code === 'auth/user-cancelled') return;
  console.warn(`[auth] ${SOCIAL_PROVIDER_LABELS[kind]} sign-in failed`, code, (err as Error)?.message || '');
}
