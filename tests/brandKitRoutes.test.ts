/** Brand kit routes (Track MK-1): flag gate, auth, validation, isolation, check, and the privacy export and erase. */
import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker/env';
import { handleBrandKitRoute } from '../worker/brandKitRoutes';
import { collectExportPayload, eraseAccountRows } from '../worker/privacyService';
import { parseBrandKit } from '../services/marketing/brandKit';
import { createSqliteD1 } from './helpers/sqliteD1';

const principal = vi.hoisted(() => ({ accountId: null as string | null }));
vi.mock('../worker/workerUtils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../worker/workerUtils')>();
  return {
    ...actual,
    identify: async () =>
      principal.accountId
        ? { user: { id: `u_${principal.accountId}`, source: 'firebase', accountId: principal.accountId } }
        : { user: null, error: 'Sign in required' },
  };
});

function makeEnv(flag = 'true'): Env {
  return { DB: createSqliteD1(), MK_ASSET_CHECK_ENABLED: flag } as unknown as Env;
}

async function call(env: Env, path: string, method = 'GET', body?: unknown): Promise<{ status: number; body: any }> {
  const request = new Request(`https://luminarasuite.com/api${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const response = await handleBrandKitRoute(request, env, path.split('?')[0]);
  return { status: response!.status, body: await response!.json() };
}

const KIT = {
  voiceRules: ['Write short sentences.'],
  bannedWords: ['synergy'],
  approvedClaims: [{ id: 'c1', text: 'Family owned for 18 years', source: 'https://example.com/about', expiresAt: '2099-01-01' }],
  regulatedTopics: ['mortgage'],
  jurisdictions: ['AU'],
  archetype: 'caregiver',
  emotionalHooks: ['belonging', 'relief'],
};

describe('brand kit routes', () => {
  it('answers 404 when the flag is off, and 401 to a guest when it is on', async () => {
    principal.accountId = 'a1';
    expect((await call(makeEnv('false'), '/brand-kit')).status).toBe(404);
    expect((await call(makeEnv(''), '/brand-kit/check', 'POST', { kind: 'ad', segments: [] })).status).toBe(404);
    principal.accountId = null;
    expect((await call(makeEnv(), '/brand-kit')).status).toBe(401);
  });

  it('saves, reads back, and keeps each account to its own kit', async () => {
    const env = makeEnv();
    principal.accountId = 'a1';
    expect((await call(env, '/brand-kit')).body.kit.approvedClaims).toEqual([]);
    const saved = await call(env, '/brand-kit', 'PUT', KIT);
    expect(saved.status).toBe(200);
    expect((await call(env, '/brand-kit')).body.kit).toEqual(KIT);
    principal.accountId = 'a2';
    expect((await call(env, '/brand-kit')).body.kit.approvedClaims).toEqual([]);
  });

  it('refuses a project the account does not own', async () => {
    const env = makeEnv();
    principal.accountId = 'a1';
    expect((await call(env, '/brand-kit?projectId=nope')).status).toBe(404);
    expect((await call(env, '/brand-kit', 'PUT', { ...KIT, projectId: 'nope' })).status).toBe(404);
  });

  it('rejects a claim with no source, a bad archetype, and a third hook', async () => {
    const env = makeEnv();
    principal.accountId = 'a1';
    expect((await call(env, '/brand-kit', 'PUT', { approvedClaims: [{ text: 'We are great' }] })).status).toBe(400);
    expect((await call(env, '/brand-kit', 'PUT', { archetype: 'villain' })).status).toBe(400);
    expect((await call(env, '/brand-kit', 'PUT', { emotionalHooks: ['a', 'b', 'c'] })).status).toBe(400);
    expect(parseBrandKit({ approvedClaims: [{ text: 'x', source: 'https://a.co', expiresAt: 'soon' }] }).ok).toBe(false);
  });

  it('checks an asset against the saved kit', async () => {
    const env = makeEnv();
    principal.accountId = 'a1';
    await call(env, '/brand-kit', 'PUT', KIT);
    const ok = await call(env, '/brand-kit/check', 'POST', {
      kind: 'social_post',
      segments: [{ kind: 'fact', text: 'Family owned for 18 years.', source_id: 'c1' }],
    });
    expect(ok.body.status).toBe('pass');
    const bad = await call(env, '/brand-kit/check', 'POST', {
      kind: 'social_post',
      segments: [{ kind: 'fact', text: 'Family owned for 30 years.', source_id: 'c1' }, { kind: 'puffery', text: 'Pure synergy.' }],
    });
    expect(bad.body.status).toBe('blocked');
    expect(bad.body.findings.map((f: { rule: string }) => f.rule).sort()).toEqual(['banned_word', 'invented_number']);
    expect((await call(env, '/brand-kit/check', 'POST', { kind: 'poster', segments: [] })).status).toBe(400);
  });

  it('ignores evidence, competitors and never-say lists sent in the request, and reads them from saved Business DNA', async () => {
    const env = makeEnv();
    principal.accountId = 'a1';
    await call(env, '/brand-kit', 'PUT', KIT);
    const forged = await call(env, '/brand-kit/check', 'POST', {
      kind: 'social_post',
      segments: [{ kind: 'fact', text: 'We ship to 40 countries.', source_id: 'e1' }],
      evidence: [{ id: 'e1', text: 'We ship to 40 countries.' }],
    });
    expect(forged.body.status).toBe('blocked');
    expect(forged.body.evidenceAccepted).toBe(false);
    const payload = JSON.stringify({ storage: { luminara_business_dna: JSON.stringify({ competitors: ['Rivalco'], negativeConstraints: ['carbon neutral'] }) } });
    (env.DB as any).sqlite.prepare(`INSERT INTO user_workspace (account_id, payload, updated_at) VALUES ('a1', ?, 1)`).run(payload);
    const saved = await call(env, '/brand-kit/check', 'POST', {
      kind: 'social_post',
      segments: [{ kind: 'puffery', text: 'Unlike Rivalco we are carbon neutral.' }],
      competitors: [],
      bannedClaims: [],
    });
    expect(saved.body.findings.map((f: { rule: string }) => f.rule).sort()).toEqual(['banned_claim', 'competitor_comparison']);
  });

  it('drops a trustedFor flag sent in a request', async () => {
    const env = makeEnv();
    principal.accountId = 'a1';
    const res = await call(env, '/brand-kit/check', 'POST', {
      kind: 'social_post',
      segments: [{ kind: 'puffery', text: 'The best.', trustedFor: ['superlative'] }],
    });
    expect(res.body.status).toBe('blocked');
  });

  it('puts the kit in the privacy export and removes it on erase, for that account only', async () => {
    const env = makeEnv();
    for (const account of ['a1', 'a2']) {
      principal.accountId = account;
      await call(env, '/brand-kit', 'PUT', KIT);
    }
    const payload = await collectExportPayload(env, 'a1');
    const rows = payload.brandKits as Array<{ account_id: string }>;
    expect(rows.map((r) => r.account_id)).toEqual(['a1']);
    await eraseAccountRows(env, 'a1');
    const left = (env.DB as any).sqlite.prepare(`SELECT account_id FROM brand_kits`).all();
    expect(left).toEqual([{ account_id: 'a2' }]);
  });
});
