import { describe, expect, it } from 'vitest';
import { handleAssetLinks } from '../worker/assetLinks';
import type { Env } from '../worker/env';
import worker from '../worker/index';

const url = 'https://www.luminarasuite.com/.well-known/assetlinks.json';
const fingerprint = Array.from({ length: 32 }, () => 'AB').join(':');

describe('handleAssetLinks', () => {
  it('ignores other paths', () => {
    expect(handleAssetLinks(new Request('https://www.luminarasuite.com/'), {} as Env)).toBeNull();
  });

  it('serves the upload key when nothing else is configured', async () => {
    const upload = '10:78:F3:BE:95:BD:3A:AE:AB:55:6C:C6:62:AB:6E:83:63:29:CE:AC:B5:AA:20:A2:73:C7:9D:A4:A2:2E:76:43';
    const res = handleAssetLinks(new Request(url), {} as Env);
    expect(res?.status).toBe(200);
    expect(res?.headers.get('content-type')).toContain('application/json');
    const body = (await res?.json()) as Array<{ target: { sha256_cert_fingerprints: string[] } }>;
    expect(body[0]?.target.sha256_cert_fingerprints).toEqual([upload]);
    const bad = { ANDROID_APP_CERT_SHA256: 'not-a-fingerprint' } as unknown as Env;
    const ignored = handleAssetLinks(new Request(url), bad);
    const ignoredBody = (await ignored?.json()) as Array<{ target: { sha256_cert_fingerprints: string[] } }>;
    expect(ignoredBody[0]?.target.sha256_cert_fingerprints).toEqual([upload]);
  });

  it('lists the package and each configured fingerprint', async () => {
    const env = { ANDROID_APP_CERT_SHA256: ` ${fingerprint.toLowerCase()} ,junk` } as unknown as Env;
    const res = handleAssetLinks(new Request(url), env);
    const body = (await res?.json()) as Array<{ target: Record<string, unknown> }>;
    expect(body[0]?.target).toMatchObject({
      package_name: 'com.luminarasuite.app',
      sha256_cert_fingerprints: [
        '10:78:F3:BE:95:BD:3A:AE:AB:55:6C:C6:62:AB:6E:83:63:29:CE:AC:B5:AA:20:A2:73:C7:9D:A4:A2:2E:76:43',
        fingerprint,
      ],
    });
  });
});

describe('assetlinks route', () => {
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const env = { ENVIRONMENT: 'production' } as unknown as Env;
  const upload = '10:78:F3:BE:95:BD:3A:AE:AB:55:6C:C6:62:AB:6E:83:63:29:CE:AC:B5:AA:20:A2:73:C7:9D:A4:A2:2E:76:43';

  it.each(['https://luminarasuite.com', 'https://www.luminarasuite.com'])(
    'serves application/json on %s',
    async (origin) => {
      const res = await worker.fetch(new Request(`${origin}/.well-known/assetlinks.json`), env, ctx);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/json');
      const body = (await res.json()) as Array<{ target: { package_name: string; sha256_cert_fingerprints: string[] } }>;
      expect(body[0]?.target.package_name).toBe('com.luminarasuite.app');
      expect(body[0]?.target.sha256_cert_fingerprints).toContain(upload);
    },
  );
});
