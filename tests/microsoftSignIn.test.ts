/**
 * Microsoft sign-in beside Google: the popup asks Firebase for microsoft.com, a refused
 * Microsoft sign-in is linked only to the same-email account that signs in next, and
 * account deletion re-checks with the provider the account actually uses.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type FakeUser = {
  uid: string;
  email: string;
  providerData: { providerId: string }[];
  getIdToken: () => Promise<string>;
};

const fb = vi.hoisted(() => ({
  signInWithPopup: vi.fn(),
  linkWithCredential: vi.fn(),
  reauthenticateWithPopup: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  signInWithRedirect: vi.fn(),
  getRedirectResult: vi.fn(),
  setPersistence: vi.fn(async () => {}),
  currentUser: null as FakeUser | null,
  authDomain: 'luminara-suite.firebaseapp.com',
  order: [] as string[],
}));

vi.mock('firebase/app', () => ({
  initializeApp: vi.fn(() => ({ name: '[DEFAULT]' })),
  getApps: () => [{ name: '[DEFAULT]' }],
}));

vi.mock('firebase/app-check', () => ({
  initializeAppCheck: vi.fn(),
  getToken: vi.fn(async () => ({ token: '' })),
  ReCaptchaEnterpriseProvider: class ReCaptchaEnterpriseProvider {},
}));

vi.mock('firebase/auth', () => {
  class GoogleAuthProvider {
    providerId = 'google.com';
    params: Record<string, string> = {};
    setCustomParameters(p: Record<string, string>) { this.params = p; return this; }
    static credentialFromError(err: { credential?: unknown }) { return err.credential ?? null; }
  }
  class OAuthProvider {
    scopes: string[] = [];
    params: Record<string, string> = {};
    constructor(public providerId: string) {}
    addScope(scope: string) { this.scopes.push(scope); return this; }
    setCustomParameters(p: Record<string, string>) { this.params = p; return this; }
    static credentialFromError(err: { credential?: unknown }) { return err.credential ?? null; }
  }
  return {
    getAuth: () => ({
      get currentUser() { return fb.currentUser; },
      get config() { return { authDomain: fb.authDomain }; },
      authStateReady: async () => {},
    }),
    setPersistence: fb.setPersistence,
    browserLocalPersistence: 'local',
    browserSessionPersistence: 'session',
    signInWithRedirect: fb.signInWithRedirect,
    getRedirectResult: fb.getRedirectResult,
    onIdTokenChanged: () => () => {},
    signOut: vi.fn(),
    GoogleAuthProvider,
    OAuthProvider,
    EmailAuthProvider: { credential: vi.fn() },
    signInWithPopup: fb.signInWithPopup,
    linkWithCredential: fb.linkWithCredential,
    reauthenticateWithPopup: fb.reauthenticateWithPopup,
    signInWithEmailAndPassword: fb.signInWithEmailAndPassword,
  };
});

function user(email: string, providers: string[]): FakeUser {
  return {
    uid: `uid-${email}`,
    email,
    providerData: providers.map((providerId) => ({ providerId })),
    getIdToken: async () => `token-${email}`,
  };
}

function accountExists(email: string, credential: unknown) {
  return Object.assign(new Error('Firebase: Error (auth/account-exists-with-different-credential).'), {
    code: 'auth/account-exists-with-different-credential',
    customData: { email },
    credential,
  });
}

async function load() {
  vi.resetModules();
  return import('../services/auth/firebaseAuthService');
}

beforeEach(() => {
  vi.unstubAllGlobals();
  fb.authDomain = 'luminara-suite.firebaseapp.com';
  fb.signInWithRedirect.mockReset();
  fb.getRedirectResult.mockReset();
  fb.setPersistence.mockClear();
  fb.signInWithPopup.mockReset();
  fb.linkWithCredential.mockReset();
  fb.reauthenticateWithPopup.mockReset();
  fb.currentUser = null;
});

describe('Microsoft sign-in', () => {
  it('opens a microsoft.com popup that lets the person pick personal or work accounts', async () => {
    const auth = await load();
    const signedIn = user('ada@outlook.com', ['microsoft.com']);
    fb.signInWithPopup.mockResolvedValue({ user: signedIn });

    await expect(auth.signInWithMicrosoft()).resolves.toBe(signedIn);

    const provider = fb.signInWithPopup.mock.calls[0][1];
    expect(provider.providerId).toBe('microsoft.com');
    expect(provider.params).toEqual({ prompt: 'select_account' });
    expect(provider.params.tenant).toBeUndefined();
    expect(provider.scopes).toEqual(['email', 'profile']);
    expect(auth.getFirebaseUserSync()).toBe(signedIn);
  });

  it('still opens a google.com popup for Google', async () => {
    const auth = await load();
    fb.signInWithPopup.mockResolvedValue({ user: user('ada@gmail.com', ['google.com']) });
    await auth.signInWithGoogle();
    expect(fb.signInWithPopup.mock.calls[0][1].providerId).toBe('google.com');
  });

  it('links a refused Microsoft sign-in after the same person signs in with Google', async () => {
    const auth = await load();
    const msCredential = { providerId: 'microsoft.com', idToken: 'ms-id' };
    fb.signInWithPopup.mockRejectedValueOnce(accountExists('Ada@Example.com', msCredential));

    const refused = await auth.signInWithMicrosoft().catch((err) => err);
    expect(auth.friendlyFirebaseError(refused)).toBe(
      'Could not finish Microsoft sign-in. If you already use Luminara with this email, sign in with Google or your email and password as before, and Microsoft will be added to that account.',
    );
    expect(auth.pendingSocialLinkProvider()).toBe('microsoft');

    const existing = user('ada@example.com', ['google.com']);
    fb.signInWithPopup.mockResolvedValueOnce({ user: existing });
    await auth.signInWithGoogle();

    expect(fb.linkWithCredential).toHaveBeenCalledWith(existing, msCredential);
    expect(auth.pendingSocialLinkProvider()).toBeNull();
  });

  it('never links the refused sign-in to an account with a different email', async () => {
    const auth = await load();
    fb.signInWithPopup.mockRejectedValueOnce(accountExists('ada@example.com', { providerId: 'microsoft.com' }));
    await auth.signInWithMicrosoft().catch(() => {});

    fb.signInWithPopup.mockResolvedValueOnce({ user: user('someone-else@example.com', ['google.com']) });
    await auth.signInWithGoogle();

    expect(fb.linkWithCredential).not.toHaveBeenCalled();
    expect(auth.pendingSocialLinkProvider()).toBeNull();
  });

  it('keeps the sign-in when linking fails', async () => {
    const auth = await load();
    fb.signInWithPopup.mockRejectedValueOnce(accountExists('ada@example.com', { providerId: 'microsoft.com' }));
    await auth.signInWithMicrosoft().catch(() => {});
    fb.linkWithCredential.mockRejectedValueOnce(Object.assign(new Error('in use'), { code: 'auth/credential-already-in-use' }));
    const existing = user('ada@example.com', ['google.com']);
    fb.signInWithPopup.mockResolvedValueOnce({ user: existing });

    await expect(auth.signInWithGoogle()).resolves.toBe(existing);
  });

  it('re-checks a Microsoft-only account with Microsoft before deletion', async () => {
    const auth = await load();
    fb.currentUser = user('ada@outlook.com', ['microsoft.com']);
    await auth.reauthenticateForDelete();
    expect(fb.reauthenticateWithPopup.mock.calls[0][1].providerId).toBe('microsoft.com');
  });

  it('names the provider when a popup is closed or blocked', async () => {
    const auth = await load();
    expect(auth.friendlyFirebaseError({ code: 'auth/popup-closed-by-user', provider: 'microsoft' })).toBe(
      'Microsoft sign-in was cancelled.',
    );
    expect(auth.friendlyFirebaseError({ code: 'auth/popup-closed-by-user' })).toBe('Sign-in was cancelled.');
    // A refused Microsoft or Google sign-in is never blamed on an email and password.
    expect(auth.friendlyFirebaseError({ code: 'auth/invalid-credential', provider: 'microsoft' })).toBe(
      'Microsoft could not confirm your sign-in. Try again, or use another sign-in option.',
    );
    expect(auth.friendlyFirebaseError({ code: 'auth/internal-error', provider: 'google', message: 'Firebase: Error (auth/internal-error).' })).toBe(
      'Google could not confirm your sign-in. Try again, or use another sign-in option.',
    );
    expect(auth.friendlyFirebaseError({ code: 'auth/invalid-credential' })).toBe('Email or password is incorrect.');
    expect(auth.friendlyFirebaseError({ code: 'auth/popup-blocked' })).toMatch(/Allow pop-ups/);
    expect(auth.friendlyFirebaseError({ code: 'auth/operation-not-allowed' })).not.toMatch(/Firebase/);
  });

  it('reports which social sign-in an account is managed by', async () => {
    const auth = await load();
    expect(auth.socialProviderOf(user('a@b.c', ['microsoft.com']))).toBe('microsoft');
    expect(auth.socialProviderOf(user('a@b.c', ['google.com', 'microsoft.com']))).toBe('google');
    expect(auth.socialProviderOf(user('a@b.c', ['microsoft.com', 'password']))).toBeNull();
    expect(auth.socialProviderOf(null)).toBeNull();
  });
});

function fakeSessionStorage(): Storage {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, String(v)); },
    removeItem: (k: string) => { data.delete(k); },
    clear: () => data.clear(),
    key: () => null,
    get length() { return data.size; },
  } as Storage;
}

/** A page on www.luminarasuite.com, where the Worker serves the auth pages. */
function onOwnDomain(userAgent = 'Mozilla/5.0 (Macintosh) Safari/605.1.15') {
  const events: Event[] = [];
  vi.stubGlobal('window', {
    location: { hostname: 'www.luminarasuite.com', origin: 'https://www.luminarasuite.com' },
    dispatchEvent: (e: Event) => { events.push(e); return true; },
  });
  vi.stubGlobal('navigator', { userAgent });
  vi.stubGlobal('sessionStorage', fakeSessionStorage());
  fb.authDomain = 'www.luminarasuite.com';
  return events;
}

describe('sign-in that survives blocked popups', () => {
  it('opens the popup before anything else is awaited, with persistence queued first', async () => {
    const auth = await load();
    let popupOpenedSync = false;
    fb.signInWithPopup.mockImplementation(async () => ({ user: user('ada@outlook.com', ['microsoft.com']) }));
    const pending = auth.signInWithMicrosoft({ keepSignedIn: true });
    popupOpenedSync = fb.signInWithPopup.mock.calls.length === 1;
    await pending;
    expect(popupOpenedSync).toBe(true);
    expect(fb.setPersistence).toHaveBeenCalledWith(expect.anything(), 'local');
    expect(fb.setPersistence.mock.invocationCallOrder[0]).toBeLessThan(fb.signInWithPopup.mock.invocationCallOrder[0]);
  });

  it('switches to a full-page sign-in when the browser blocks the popup on our own domain', async () => {
    onOwnDomain();
    const auth = await load();
    fb.signInWithPopup.mockRejectedValueOnce(Object.assign(new Error('blocked'), { code: 'auth/popup-blocked' }));
    fb.signInWithRedirect.mockResolvedValue(undefined);

    void auth.signInWithMicrosoft({ keepSignedIn: true, signup: true });
    await new Promise((r) => setTimeout(r, 0));

    expect(fb.signInWithRedirect).toHaveBeenCalledTimes(1);
    expect(fb.signInWithRedirect.mock.calls[0][1].providerId).toBe('microsoft.com');
    expect(JSON.parse(sessionStorage.getItem('luminara.socialRedirect')!)).toEqual({
      kind: 'microsoft', keepSignedIn: true, signup: true,
    });
  });

  it('keeps the blocked-popup message where a full-page sign-in would not come back', async () => {
    const auth = await load();
    fb.signInWithPopup.mockRejectedValueOnce(Object.assign(new Error('blocked'), { code: 'auth/popup-blocked' }));
    const err = await auth.signInWithMicrosoft().catch((e) => e);
    expect(fb.signInWithRedirect).not.toHaveBeenCalled();
    expect(auth.friendlyFirebaseError(err)).toMatch(/Allow pop-ups/);
  });

  it('goes straight to a full-page sign-in inside an app browser such as Instagram', async () => {
    onOwnDomain('Mozilla/5.0 (iPhone) Mobile/15E148 Instagram 312.0.0');
    const auth = await load();
    fb.signInWithRedirect.mockResolvedValue(undefined);
    void auth.signInWithGoogle();
    await new Promise((r) => setTimeout(r, 0));
    expect(fb.signInWithPopup).not.toHaveBeenCalled();
    expect(fb.signInWithRedirect.mock.calls[0][1].providerId).toBe('google.com');
  });

  it('finishes a full-page sign-in when the tab comes back, once', async () => {
    const events = onOwnDomain();
    sessionStorage.setItem('luminara.socialRedirect', JSON.stringify({ kind: 'microsoft', keepSignedIn: false, signup: true }));
    const auth = await load();
    const back = user('ada@outlook.com', ['microsoft.com']);
    fb.getRedirectResult.mockResolvedValue({ user: back });

    auth.startFirebaseAuthListener();
    await vi.waitFor(() => expect(events).toHaveLength(1));

    expect(fb.setPersistence).toHaveBeenCalledWith(expect.anything(), 'session');
    expect(fb.setPersistence.mock.invocationCallOrder[0]).toBeGreaterThan(fb.getRedirectResult.mock.invocationCallOrder[0]);
    expect((events[0] as CustomEvent).detail).toEqual({ ok: true, kind: 'microsoft', signup: true });
    expect(auth.getFirebaseUserSync()).toBe(back);
    expect(sessionStorage.getItem('luminara.socialRedirect')).toBeNull();
  });

  it('reports a full-page sign-in that came back with an error', async () => {
    const events = onOwnDomain();
    sessionStorage.setItem('luminara.socialRedirect', JSON.stringify({ kind: 'microsoft', keepSignedIn: false, signup: false }));
    const auth = await load();
    fb.getRedirectResult.mockRejectedValue(accountExists('ada@example.com', { providerId: 'microsoft.com' }));

    auth.startFirebaseAuthListener();
    await vi.waitFor(() => expect(events).toHaveLength(1));

    expect((events[0] as CustomEvent).detail.ok).toBe(false);
    expect(fb.setPersistence).not.toHaveBeenCalled();
    expect(auth.friendlyFirebaseError(auth.takeSocialRedirectError())).toMatch(/^Could not finish Microsoft sign-in/);
    expect(auth.takeSocialRedirectError()).toBeNull();
    expect(auth.pendingSocialLinkProvider()).toBe('microsoft');
  });

  it('does nothing on a normal page load', async () => {
    onOwnDomain();
    const auth = await load();
    auth.startFirebaseAuthListener();
    await new Promise((r) => setTimeout(r, 0));
    expect(fb.getRedirectResult).not.toHaveBeenCalled();
  });
});
