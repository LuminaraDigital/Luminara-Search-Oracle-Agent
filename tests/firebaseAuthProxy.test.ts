/**
 * The Worker serves Firebase's /__/auth pages first-party, so a full-page Google or Microsoft
 * sign-in comes back in browsers that partition third-party storage.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { firebaseAuthUpstream, handleFirebaseAuthProxy } from '../worker/firebaseAuthProxy';
import { authDomainForHost, isEmbeddedBrowser } from '../services/auth/socialRedirect';
import { handleMicrosoftIdentityAssociation } from '../worker/microsoftIdentityAssociation';
import type { Env } from '../worker/env';
import worker from '../worker/index';

const prod = { FIREBASE_PROJECT_ID: 'luminara-suite' };

describe('handleFirebaseAuthProxy', () => {
  it('passes /__/auth/handler to the project firebaseapp.com host with the query intact', async () => {
    const fetcher = vi.fn(async () => new Response('<html>handler</html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'SAMEORIGIN' },
    }));
    const req = new Request('https://www.luminarasuite.com/__/auth/handler?apiKey=k&providerId=microsoft.com', {
      headers: {
        cookie: 'lsoa_session=secret',
        authorization: 'Bearer t',
        accept: 'text/html',
        'cf-connecting-ip': '203.0.113.7',
        'x-forwarded-for': '203.0.113.7',
      },
    });

    const res = await handleFirebaseAuthProxy(req, prod, fetcher as unknown as typeof fetch);

    expect(res!.status).toBe(200);
    expect(await res!.text()).toBe('<html>handler</html>');
    expect(res!.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(res!.headers.get('x-content-type-options')).toBe('nosniff');
    const [target, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(target).toBe('https://luminara-suite.firebaseapp.com/__/auth/handler?apiKey=k&providerId=microsoft.com');
    const sent = new Headers(init.headers);
    expect(sent.get('cookie')).toBeNull();
    expect(sent.get('authorization')).toBeNull();
    expect(sent.get('accept')).toBe('text/html');
    expect(sent.get('cf-connecting-ip')).toBeNull();
    expect(sent.get('x-forwarded-for')).toBeNull();
    expect(init.redirect).toBe('manual');
    expect(res!.headers.get('x-robots-tag')).toBe('noindex');
  });

  it('never passes a Firebase cookie on to this site', async () => {
    const fetcher = vi.fn(async () => new Response('ok', { headers: { 'set-cookie': 'g=1; Path=/' } }));
    const res = await handleFirebaseAuthProxy(new Request('https://www.luminarasuite.com/__/auth/handler'), prod, fetcher as unknown as typeof fetch);
    expect(res!.headers.get('set-cookie')).toBeNull();
  });

  it('cannot be walked out of /__/auth/ with encoded dots', async () => {
    const fetcher = vi.fn(async () => new Response('ok'));
    for (const path of ['/__/auth/../api/admin', '/__/auth/%2e%2e/api/admin']) {
      const res = await handleFirebaseAuthProxy(new Request(`https://www.luminarasuite.com${path}`), prod, fetcher as unknown as typeof fetch);
      expect(res).toBeNull();
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('uses the staging project on the staging Worker', async () => {
    const fetcher = vi.fn(async () => new Response('ok'));
    await handleFirebaseAuthProxy(
      new Request('https://staging.luminarasuite.com/__/auth/iframe.js'),
      { FIREBASE_PROJECT_ID: 'luminara-suite-staging' },
      fetcher as unknown as typeof fetch,
    );
    expect((fetcher.mock.calls[0] as unknown as [string])[0]).toBe('https://luminara-suite-staging.firebaseapp.com/__/auth/iframe.js');
  });

  it('leaves every other path alone', async () => {
    const fetcher = vi.fn();
    for (const path of ['/', '/api/auth/sign-in', '/__/firebase/init.json', '/__/authx']) {
      expect(await handleFirebaseAuthProxy(new Request(`https://www.luminarasuite.com${path}`), prod, fetcher)).toBeNull();
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('refuses other methods and a missing or odd project id', async () => {
    const fetcher = vi.fn();
    const put = await handleFirebaseAuthProxy(new Request('https://www.luminarasuite.com/__/auth/handler', { method: 'PUT' }), prod, fetcher);
    expect(put!.status).toBe(405);
    const none = await handleFirebaseAuthProxy(new Request('https://www.luminarasuite.com/__/auth/handler'), {}, fetcher);
    expect(none!.status).toBe(404);
    expect(firebaseAuthUpstream({ FIREBASE_PROJECT_ID: 'evil.com/x' })).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('answers 502 when Firebase cannot be reached', async () => {
    const res = await handleFirebaseAuthProxy(
      new Request('https://www.luminarasuite.com/__/auth/handler'),
      prod,
      (async () => { throw new Error('down'); }) as unknown as typeof fetch,
    );
    expect(res!.status).toBe(502);
  });
});

describe('authDomainForHost', () => {
  it('uses the page host only where the Worker serves the auth pages', () => {
    expect(authDomainForHost('luminara-suite.firebaseapp.com', 'www.luminarasuite.com')).toBe('www.luminarasuite.com');
    expect(authDomainForHost('luminara-suite-staging.firebaseapp.com', 'staging.luminarasuite.com')).toBe('staging.luminarasuite.com');
    expect(authDomainForHost('luminara-suite.firebaseapp.com', 'localhost')).toBe('luminara-suite.firebaseapp.com');
    expect(authDomainForHost('luminara-suite.firebaseapp.com', 'evil.example')).toBe('luminara-suite.firebaseapp.com');
    expect(authDomainForHost('auth.selfhosted.example', 'www.luminarasuite.com')).toBe('auth.selfhosted.example');
    expect(authDomainForHost('luminara-suite.firebaseapp.com', 'www.luminarasuite.com', 'off')).toBe('luminara-suite.firebaseapp.com');
    expect(authDomainForHost('luminara-suite.firebaseapp.com', 'www.luminarasuite.com', '')).toBe('www.luminarasuite.com');
  });
});

describe('isEmbeddedBrowser', () => {
  it('spots app browsers and leaves real browsers alone', () => {
    expect(isEmbeddedBrowser('Mozilla/5.0 (iPhone) Instagram 312.0')).toBe(true);
    expect(isEmbeddedBrowser('Mozilla/5.0 (iPhone) [FBAN/FBIOS;FBAV/450.0]')).toBe(true);
    expect(isEmbeddedBrowser('Mozilla/5.0 (Linux; Android 14; wv) LinkedInApp')).toBe(true);
    expect(isEmbeddedBrowser('Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36')).toBe(false);
    expect(isEmbeddedBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Version/18.0 Mobile/15E148 Safari/604.1')).toBe(false);
  });
});

describe('handleMicrosoftIdentityAssociation', () => {
  it('serves the publisher-domain proof Entra ID reads, and nothing else', async () => {
    const res = handleMicrosoftIdentityAssociation(new Request('https://luminarasuite.com/.well-known/microsoft-identity-association.json'));
    expect(res!.headers.get('content-type')).toBe('application/json');
    expect(await res!.json()).toEqual({ associatedApplications: [{ applicationId: 'f2e944d8-94a8-4cd9-acc3-5868a527e864' }] });
    expect(handleMicrosoftIdentityAssociation(new Request('https://luminarasuite.com/.well-known/assetlinks.json'))).toBeNull();
  });
});

describe('/__/auth through the whole Worker', () => {
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const env = { ENVIRONMENT: 'production', FIREBASE_PROJECT_ID: 'luminara-suite' } as unknown as Env;
  afterEach(() => vi.unstubAllGlobals());

  it.each(['https://luminarasuite.com', 'https://www.luminarasuite.com'])(
    'answers %s/__/auth/iframe from Firebase before any redirect or site headers',
    async (origin) => {
      const upstream = vi.fn(async () => new Response('<html>iframe</html>', { headers: { 'content-type': 'text/html' } }));
      vi.stubGlobal('fetch', upstream);
      const res = await worker.fetch(new Request(`${origin}/__/auth/iframe?apiKey=k`), env, ctx);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('<html>iframe</html>');
      expect(res.headers.get('content-security-policy')).toBeNull();
      expect((upstream.mock.calls[0] as unknown as [string])[0]).toBe('https://luminara-suite.firebaseapp.com/__/auth/iframe?apiKey=k');
    },
  );

  it('serves the Microsoft domain proof on the www host', async () => {
    const res = await worker.fetch(new Request('https://www.luminarasuite.com/.well-known/microsoft-identity-association.json'), env, ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ associatedApplications: [{ applicationId: 'f2e944d8-94a8-4cd9-acc3-5868a527e864' }] });
  });
});
