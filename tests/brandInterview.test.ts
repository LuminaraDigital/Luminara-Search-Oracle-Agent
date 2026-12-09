/** Brand essence interview routes (Track MK-1b): flag, pre-fill, save, auth, isolation, and no effect on checks. */
import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker/env';
import { handleBrandKitRoute } from '../worker/brandKitRoutes';
import { buildDraftUserMessage } from '../services/marketing/draftPrompt';
import { parseBrandEssence } from '../services/marketing/brandKit';
import { createSqliteD1 } from './helpers/sqliteD1';
import { createProject } from '../worker/projectService';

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
function makeEnv(interview = 'true', kit = 'true'): Env {
  return { DB: createSqliteD1(), MK_ASSET_CHECK_ENABLED: kit, MK_BRAND_INTERVIEW_ENABLED: interview } as unknown as Env;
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

/** Account a1 owns a client project. Account a9 is an active client viewer for that client only. */
async function seedClientProject(env: Env): Promise<string> {
  const made = await createProject(env, 'a1', { domain: 'ada.example', name: 'Ada', clientId: 'ada' });
  if (!made.ok) throw new Error(made.error);
  const sqlite = (env.DB as any).sqlite;
  sqlite.prepare(`INSERT INTO client_workspaces (id, account_id, name, created_at, updated_at) VALUES ('w1', 'a1', 'Harbour', 1, 1)`).run();
  sqlite
    .prepare(`INSERT INTO client_workspace_members (workspace_id, email, user_id, role, client_id, status, invited_at) VALUES ('w1', 'viewer@example.com', 'u_a9', 'client_viewer', 'ada', 'active', 1)`)
    .run();
  return made.project.id;
}

function seedDna(env: Env, accountId: string, dna: object) {
  const payload = JSON.stringify({ storage: { luminara_business_dna: JSON.stringify(dna) } });
  (env.DB as any).sqlite.prepare(`INSERT INTO user_workspace (account_id, payload, updated_at) VALUES (?, ?, 1)`).run(accountId, payload);
}

const ANSWERS = {
  mission: 'Help local families buy a first home.',
  vision: 'Every street has a neighbour we helped.',
  values: ['Honesty', 'Care'],
  purpose: 'Make a big decision feel safe.',
  tone: 4,
  archetype: 'caregiver',
  emotionalHooks: ['belonging', 'relief'],
};

describe('brand essence interview', () => {
  it('answers 404 when its flag is off, even with the brand kit on, and leaves the kit routes working', async () => {
    principal.accountId = 'a1';
    const env = makeEnv('false');
    expect((await call(env, '/brand-kit/interview')).status).toBe(404);
    expect((await call(env, '/brand-kit/interview', 'PUT', ANSWERS)).status).toBe(404);
    expect((await call(env, '/brand-kit')).status).toBe(200);
    expect((await call(makeEnv('true', 'false'), '/brand-kit/interview')).status).toBe(404);
  });

  it('pre-fills the mission from saved Business DNA and offers nothing it does not hold', async () => {
    principal.accountId = 'a1';
    const env = makeEnv();
    const empty = await call(env, '/brand-kit/interview');
    expect(empty.body.prefill).toEqual({});
    expect(empty.body.essence).toEqual({ mission: '', vision: '', values: [], purpose: '', tone: null });
    seedDna(env, 'a1', { name: 'Harbour Homes', mission: 'Sell homes fairly.', usp: 'Fast', vision: 'ignored' });
    const filled = await call(env, '/brand-kit/interview');
    expect(filled.body.prefill).toEqual({ mission: 'Sell homes fairly.' });
    // A suggestion is not saved until the owner confirms it.
    expect(filled.body.essence.mission).toBe('');
    expect((await call(env, '/brand-kit')).body.kit.essence).toBeUndefined();
  });

  it('saves the answers, returns them from GET /brand-kit, and survives a plain kit save', async () => {
    principal.accountId = 'a1';
    const env = makeEnv();
    const saved = await call(env, '/brand-kit/interview', 'PUT', ANSWERS);
    expect(saved.status).toBe(200);
    const kit = (await call(env, '/brand-kit')).body.kit;
    expect(kit.essence).toEqual({ mission: ANSWERS.mission, vision: ANSWERS.vision, values: ANSWERS.values, purpose: ANSWERS.purpose, tone: 4 });
    expect(kit.archetype).toBe('caregiver');
    expect(kit.emotionalHooks).toEqual(['belonging', 'relief']);
    expect((await call(env, '/brand-kit/interview')).body.essence.tone).toBe(4);
    const plain = await call(env, '/brand-kit', 'PUT', { voiceRules: ['Be brief.'], essence: { mission: 'forged' } });
    expect(plain.body.kit.essence.mission).toBe(ANSWERS.mission);
    expect(plain.body.kit.voiceRules).toEqual(['Be brief.']);
  });

  it('rejects bad answers', async () => {
    principal.accountId = 'a1';
    const env = makeEnv();
    expect((await call(env, '/brand-kit/interview', 'PUT', { values: ['1', '2', '3', '4', '5', '6'] })).status).toBe(400);
    expect((await call(env, '/brand-kit/interview', 'PUT', { tone: 6 })).status).toBe(400);
    expect((await call(env, '/brand-kit/interview', 'PUT', { tone: 2.5 })).status).toBe(400);
    expect((await call(env, '/brand-kit/interview', 'PUT', { mission: 'x'.repeat(401) })).status).toBe(400);
    expect((await call(env, '/brand-kit/interview', 'PUT', { archetype: 'villain' })).status).toBe(400);
    expect(parseBrandEssence({ mission: 5 }).ok).toBe(false);
  });

  it('refuses a client viewer write with 403, lets them read, and gives another account 404', async () => {
    const env = makeEnv();
    const projectId = await seedClientProject(env);
    principal.accountId = 'a1';
    expect((await call(env, '/brand-kit/interview', 'PUT', { ...ANSWERS, projectId })).status).toBe(200);
    principal.accountId = 'a9';
    expect((await call(env, '/brand-kit/interview', 'PUT', { ...ANSWERS, projectId })).status).toBe(403);
    const read = await call(env, `/brand-kit/interview?projectId=${projectId}`);
    expect(read.status).toBe(200);
    expect(read.body.essence.mission).toBe(ANSWERS.mission);
    principal.accountId = 'a2';
    expect((await call(env, `/brand-kit/interview?projectId=${projectId}`)).status).toBe(404);
    expect((await call(env, '/brand-kit/interview', 'PUT', { ...ANSWERS, projectId })).status).toBe(404);
  });

  it('keeps each account to its own answers', async () => {
    const env = makeEnv();
    principal.accountId = 'a1';
    await call(env, '/brand-kit/interview', 'PUT', ANSWERS);
    principal.accountId = 'a2';
    expect((await call(env, '/brand-kit/interview')).body.essence.mission).toBe('');
  });

  it('never lets mission, vision, values or purpose text support a fact', async () => {
    principal.accountId = 'a1';
    const env = makeEnv();
    await call(env, '/brand-kit/interview', 'PUT', {
      ...ANSWERS,
      mission: 'We have served 4,000 families since 1998.',
      vision: 'The number one agency in Sydney.',
      values: ['Family owned for 18 years'],
      purpose: 'Ship to 40 countries.',
    });
    for (const text of ['We have served 4,000 families since 1998.', 'Family owned for 18 years.', 'We ship to 40 countries.']) {
      for (const source_id of [undefined, 'essence', 'mission', 'claim_1']) {
        const res = await call(env, '/brand-kit/check', 'POST', { kind: 'social_post', segments: [{ kind: 'fact', text, ...(source_id ? { source_id } : {}) }] });
        expect(res.body.status).not.toBe('pass');
      }
    }
  });

  it('puts the saved essence in the draft prompt as voice, and omits it when none is saved', () => {
    const base = { voiceRules: [], bannedWords: [], approvedClaims: [], archetype: 'caregiver' as const, emotionalHooks: ['relief'] };
    const input = { kind: 'social_post' as const, channel: 'linkedin' as const, goal: 'Add llms.txt', evidence: [] };
    const withEssence = buildDraftUserMessage({
      ...input,
      kit: { ...base, essence: { mission: 'Help local families buy a first home.', vision: '', values: ['Honesty', 'Care'], purpose: '', tone: 4 } },
    });
    const voice = withEssence.slice(withEssence.indexOf('VOICE'), withEssence.indexOf('AVOID'));
    expect(voice).toContain('Voice guidance only. None of this is a fact or a source.');
    expect(voice).toContain('fairly playful');
    expect(voice).toContain('Honesty, Care');
    expect(voice).toContain('Help local families buy a first home.');
    expect(voice).toContain('caregiver');
    expect(voice).toContain('relief');
    // The essence is not in the SOURCES section, so a fact cannot cite it.
    expect(withEssence.slice(withEssence.indexOf('SOURCES'))).not.toContain('Honesty');
    const without = buildDraftUserMessage({ ...input, kit: { ...base, essence: undefined } });
    expect(without).not.toContain('Tone:');
    expect(without).not.toContain('Mission, for the spirit');
  });
});
