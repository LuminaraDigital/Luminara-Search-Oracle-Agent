/**
 * GET /api/activity: the Orbit Home feed (Track TM). The builder is tested on plain rows; the route is
 * tested through worker.fetch against the real migrations (tests/helpers/sqliteD1.ts), so the account
 * filters in the SQL are what is under test.
 */
import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import worker from '../worker/index';
import type { Env } from '../worker/env';
import { createApiKey } from '../worker/apiKeyService';
import { mintOpaqueSession } from '../worker/opaqueSession';
import { createProject } from '../worker/projectService';
import {
  buildActivityCards,
  cardHost,
  cardText,
  clampLimit,
  type ActivityInput,
  type ApprovalRow,
  type AuditRunRow,
} from '../worker/orbitActivityFeed';
import { isoWeekKey as weekKeyOf } from '../services/referrals/rules';
import { validateCard, type OrbitCard } from '../shared/cards';
import { createSqliteD1 } from './helpers/sqliteD1';

const isoWeekKey = (ms: number) => weekKeyOf(new Date(ms));
const botToken = '123456:ORBIT_ACTIVITY';
const NOW = Date.parse('2026-12-10T12:00:00Z');
const MIN = 60_000;

function signInitData(userId: number, firstName: string): string {
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: userId, first_name: firstName }),
  };
  const dcs = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = createHmac('sha256', secret).update(dcs).digest('hex');
  const p = new URLSearchParams(fields);
  p.set('hash', hash);
  return p.toString();
}

function mockKv(store: Map<string, string>) {
  return {
    get: async (key: string, type?: string) => {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === 'json' ? JSON.parse(v) : v;
    },
    put: async (key: string, value: string) => void store.set(key, value),
    delete: async (key: string) => void store.delete(key),
    list: async ({ prefix }: { prefix: string }) => ({
      keys: [...store.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name })),
    }),
  };
}

function makeEnv(flag: string | null = 'true') {
  const store = new Map<string, string>([
    ['sub:88001', JSON.stringify({ plan: 'growth', expiresAt: Date.now() + 86400_000 })],
    ['sub:88002', JSON.stringify({ plan: 'growth', expiresAt: Date.now() + 86400_000 })],
  ]);
  return {
    ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
    LUMINARA_KV: mockKv(store) as unknown as KVNamespace,
    DB: createSqliteD1(),
    WEBAPP_URL: 'https://luminarasuite.com/',
    ALLOWED_ORIGINS: 'https://luminarasuite.com',
    BOT_TOKEN: botToken,
    ...(flag === null ? {} : { ORBIT_ACTIVITY: flag }),
  } as Env;
}

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;

async function get(env: Env, query: string, user: number | null = 88001) {
  const headers = new Headers({ 'cf-connecting-ip': '203.0.113.60' });
  if (user !== null) headers.set('x-telegram-init-data', signInitData(user, `User${user}`));
  const res = await worker.fetch(new Request(`https://luminarasuite.com/api/activity${query}`, { headers }), env, ctx);
  const text = await res.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, body, text };
}

async function run(env: Env, sql: string, ...params: unknown[]) {
  await env.DB!.prepare(sql).bind(...params).run();
}

const seed = {
  approval: (env: Env, o: { id: string; user: string; tool?: string; project?: string | null; status?: string; expires?: number; created?: number; kind?: string; args?: string }) =>
    run(
      env,
      `INSERT INTO mcp_action_requests (id, user_id, project_id, tool_name, args_json, status, expires_at, created_at, kind)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      o.id, o.user, o.project ?? null, o.tool ?? 'prepare_cms_mcp_call', o.args ?? '{}', o.status ?? 'pending',
      o.expires ?? Date.now() + 20 * MIN, o.created ?? Date.now() - MIN, o.kind ?? 'tool',
    ),
  audit: (env: Env, o: { id: string; account: string; domain?: string; project?: string | null; status: string; created?: number; updated?: number | null; completed?: number | null; result?: string | null }) =>
    run(
      env,
      `INSERT INTO audit_runs (id, account_id, domain, focus, status, created_at, completed_at, project_id, result_json, updated_at)
       VALUES (?, ?, ?, 'queued_audit', ?, ?, ?, ?, ?, ?)`,
      o.id, o.account, o.domain ?? 'acme.io', o.status, o.created ?? Date.now() - 5 * MIN, o.completed ?? null,
      o.project ?? null, o.result ?? null, o.updated === undefined ? Date.now() - MIN : o.updated,
    ),
  decision: (env: Env, o: { id: string; account: string; domain?: string; project?: string | null; title?: string; why?: string; status?: string; week?: string; updated?: number }) =>
    run(
      env,
      `INSERT INTO weekly_decisions (id, account_id, project_id, domain, week_key, title, why_text, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      o.id, o.account, o.project ?? null, o.domain ?? 'acme.io', o.week ?? isoWeekKey(Date.now()), o.title ?? 'Add opening hours',
      o.why ?? 'Two checked answers got the hours wrong', o.status ?? 'open', Date.now(), o.updated ?? Date.now(),
    ),
  asset: (env: Env, o: { id: string; account: string; decision?: string | null; kind?: string; title?: string; status?: string; updated?: number }) =>
    run(
      env,
      `INSERT INTO prepared_assets (id, account_id, finding_id, weekly_decision_id, kind, title, body_md, status, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, 'body', ?, ?, ?)`,
      o.id, o.account, o.decision ?? null, o.kind ?? 'faq', o.title ?? 'Opening hours FAQ', o.status ?? 'draft', Date.now(), o.updated ?? Date.now(),
    ),
};

const toolInfo: ActivityInput['toolInfo'] = (name) =>
  name === 'prepare_cms_mcp_call' ? { risk: 'destructive' } : { risk: 'write' };

const approvalRow: ApprovalRow = {
  id: '3f1c9a52-8d4e-4b7a-9c1e-0a1b2c3d4e5f',
  tool_name: 'prepare_cms_mcp_call',
  status: 'pending',
  expires_at: NOW + 20 * MIN,
  created_at: NOW - MIN,
  domain: 'acme.io',
};
const runRow: AuditRunRow = {
  id: 'aud_abcdef123456',
  domain: 'acme.io',
  status: 'completed',
  created_at: NOW - 10 * MIN,
  updated_at: NOW - 5 * MIN,
  completed_at: NOW - 5 * MIN,
  measurement_status: 'measured',
};

function build(over: Partial<ActivityInput> = {}) {
  return buildActivityCards({
    now: NOW, limit: 20, approvals: [], runningRuns: [], finishedRuns: [], decisions: [], assets: [], toolInfo, ...over,
  });
}

describe('buildActivityCards', () => {
  it('builds one valid card of each kind a row can feed, with the stored fields', () => {
    const out = build({
      approvals: [approvalRow],
      runningRuns: [{ ...runRow, id: 'aud_running00001', status: 'running', completed_at: null, measurement_status: null }],
      finishedRuns: [runRow],
      decisions: [{ id: 'dec1', title: 'Add opening hours', why_text: 'Hours were wrong', status: 'open', week_key: isoWeekKey(NOW), updated_at: NOW - 2 * MIN }],
      assets: [{ id: 'asset001', kind: 'faq', title: 'Opening hours FAQ', status: 'ready', updated_at: NOW - 3 * MIN }],
    });
    expect(out.version).toBe(1);
    expect(out.generatedAt).toBe('2026-12-10T12:00:00.000Z');
    expect(out.cards.map((c) => c.kind).sort()).toEqual(['approval', 'progress', 'result', 'suggestion', 'suggestion']);
    for (const card of out.cards) expect(validateCard(card).ok, JSON.stringify(card)).toBe(true);
    const approval = out.cards.find((c) => c.kind === 'approval')!;
    expect(approval).toMatchObject({ id: `appr_${approvalRow.id}`, requestId: approvalRow.id, teammate: 'Fixer', target: 'acme.io', cost: null, risk: 'high' });
    expect(out.cards.find((c) => c.kind === 'result')).toMatchObject({ teammate: 'Auditor', checked: '2026-12-10', evidence: [] });
    expect(out.cards.filter((c) => c.kind === 'suggestion').map((c) => (c as { teammate: string }).teammate).sort()).toEqual(['Coach', 'Fixer']);
  });

  it('leaves a number that is not stored as null, never 0', () => {
    const out = build({
      approvals: [approvalRow],
      runningRuns: [{ ...runRow, id: 'aud_running00001', status: 'running', completed_at: null, measurement_status: null }],
      finishedRuns: [{ ...runRow, completed_at: null, measurement_status: null }],
    });
    const progress = out.cards.find((c) => c.kind === 'progress') as Extract<OrbitCard, { kind: 'progress' }>;
    expect([progress.done, progress.total]).toEqual([null, null]);
    const result = out.cards.find((c) => c.kind === 'result') as Extract<OrbitCard, { kind: 'result' }>;
    expect(result.checked).toBeNull();
    expect(result.verdict).toContain('was not measured');
    expect((out.cards.find((c) => c.kind === 'approval') as Extract<OrbitCard, { kind: 'approval' }>).cost).toBeNull();
  });

  it('leaves out expired and decided requests, and a run that only looks stuck', () => {
    const out = build({
      approvals: [
        { ...approvalRow, id: 'expired-0001', expires_at: NOW - 1 },
        { ...approvalRow, id: 'approved-0001', status: 'approved' },
        { ...approvalRow, id: 'denied-00001', status: 'denied' },
        { ...approvalRow, id: 'consumed-0001', status: 'consumed' },
      ],
      runningRuns: [
        { ...runRow, id: 'aud_stale000001', status: 'running', updated_at: NOW - 31 * MIN, completed_at: null },
        { ...runRow, id: 'aud_queued00001', status: 'queued', completed_at: null },
      ],
    });
    expect(out.cards).toEqual([]);
  });

  it('shows at most three suggestions, newest first, and only open decisions of this week', () => {
    const week = isoWeekKey(NOW);
    const out = build({
      decisions: [
        { id: 'decnew01', title: 'New', why_text: null, status: 'open', week_key: week, updated_at: NOW - MIN },
        { id: 'decold01', title: 'Old week', why_text: 'x', status: 'open', week_key: '2026-W01', updated_at: NOW },
        { id: 'decdone1', title: 'Done', why_text: 'x', status: 'done', week_key: week, updated_at: NOW },
      ],
      assets: [1, 2, 3, 4].map((n) => ({ id: `asset00${n}`, kind: 'faq', title: `Asset ${n}`, status: 'draft', updated_at: NOW - (n + 1) * MIN })),
    });
    const s = out.cards.filter((c) => c.kind === 'suggestion');
    expect(s).toHaveLength(3);
    expect(s.map((c) => c.id)).toEqual(['dec_decnew01', 'asset_asset001', 'asset_asset002']);
    expect((s[0] as Extract<OrbitCard, { kind: 'suggestion' }>).reason).toContain('no reason was stored');
  });

  it('turns stored text into text the card rule accepts', () => {
    const out = build({
      decisions: [{ id: 'decxss01', title: '<b>Fix</b> https://evil.test/x www.evil.test\u202e\u0000', why_text: '', status: 'open', week_key: isoWeekKey(NOW), updated_at: NOW }],
    });
    expect(out.cards).toHaveLength(1);
    expect(cardText('a://b www.c <d>', 50, 'x')).not.toMatch(/:\/\/|www\.|[<>]/i);
    expect(cardText('   ', 10, 'fallback')).toBe('fallback');
    expect([...cardText('é'.repeat(500), 400, 'x')]).toHaveLength(400);
  });

  it('keeps the same card id for the same row and drops a row with an unusable id', () => {
    const a = build({ approvals: [approvalRow] });
    const b = build({ approvals: [approvalRow], now: NOW + 1000 });
    expect(a.cards[0].id).toBe(b.cards[0].id);
    expect(build({ approvals: [{ ...approvalRow, id: 'bad id/with space' }] }).cards).toEqual([]);
  });

  it('clamps the limit', () => {
    expect([clampLimit(null), clampLimit(''), clampLimit('abc'), clampLimit('0'), clampLimit('-4'), clampLimit('7.9'), clampLimit('500')]).toEqual([20, 20, 20, 1, 1, 7, 50]);
    const many = Array.from({ length: 60 }, (_, i) => ({ ...approvalRow, id: `req-${String(i).padStart(8, '0')}`, created_at: NOW - i * 1000 }));
    expect(build({ approvals: many, limit: 5 }).cards).toHaveLength(5);
  });
  it('words an approval as a pointer: plain action, card-safe why, and never the project as the site a browser visits', () => {
    const out = build({
      approvals: [
        approvalRow,
        { ...approvalRow, id: 'req-browse-0001', tool_name: 'browse_goal', created_at: NOW - 2 * MIN },
        { ...approvalRow, id: 'req-browse-0002', tool_name: 'browse_goal', domain: null, created_at: NOW - 3 * MIN },
        { ...approvalRow, id: 'req-other-00001', tool_name: 'some_new_tool', created_at: NOW - 4 * MIN },
      ],
    });
    const by = (id: string) => out.cards.find((c) => c.id === `appr_${id}`) as Extract<OrbitCard, { kind: 'approval' }>;
    expect(by(approvalRow.id)).toMatchObject({ action: 'prepare a change to your website', target: 'acme.io' });
    expect(by('req-browse-0001')).toMatchObject({ action: 'let the hosted browser carry out a goal', target: 'for your project acme.io', teammate: 'Auditor' });
    expect(by('req-browse-0002').target).toBe('for no project');
    expect(by('req-other-00001').action).toBe('run some new tool');
    for (const c of out.cards) {
      const a = c as Extract<OrbitCard, { kind: 'approval' }>;
      expect(a.why).toMatch(/Open it to see the details before you decide\.$/);
      expect(a.why).not.toMatch(/below/i);
    }
  });

  it('strips Markdown link and code syntax and risky schemes, but keeps bare hosts', () => {
    expect(cardText('[click](javascript:alert(1)) now', 100, 'x')).not.toMatch(/[[\]`]|javascript:|\]\(/i);
    expect(cardText('see `code` and [a]', 100, 'x')).toBe('see code and a');
    expect(cardText('[a](b) and (c)', 100, 'x')).toBe('a b and (c)');
    expect(cardText('Mail MAILTO:a@b.io or JavaScript:void(0)', 100, 'x')).not.toMatch(/mailto:|javascript:/i);
    expect(cardText('fix robots.txt and schema.org markup (today)', 100, 'x')).toBe('fix robots.txt and schema.org markup (today)');
    const out = build({ decisions: [{ id: 'decmd001', title: 'Update [home](mailto:a@b.io) `now`', why_text: null, status: 'open', week_key: isoWeekKey(NOW), updated_at: NOW }] });
    expect((out.cards[0] as Extract<OrbitCard, { kind: 'suggestion' }>).action).not.toMatch(/[[\]`]|mailto:/i);
  });

  it('passes a stored hostname through a hostname check instead of the text cleaner', () => {
    expect(cardHost('www.acme.io', 'f')).toBe('acme.io');
    expect(cardHost(' Acme.IO ', 'f')).toBe('acme.io');
    expect(cardHost('xn--bcher-kva.example', 'f')).toBe('xn--bcher-kva.example');
    for (const bad of ['evil.io/<b>', 'a b.io', 'https://x.io', 'a.www.b.io', '-bad.io', '', null]) expect(cardHost(bad, 'f')).toBe('f');
    const out = build({
      runningRuns: [{ ...runRow, id: 'aud_running00001', domain: 'www.acme.io', status: 'running', completed_at: null }],
      finishedRuns: [{ ...runRow, domain: 'bad host!' }],
    });
    expect((out.cards.find((c) => c.kind === 'progress') as Extract<OrbitCard, { kind: 'progress' }>).project).toBe('acme.io');
    expect((out.cards.find((c) => c.kind === 'result') as Extract<OrbitCard, { kind: 'result' }>).verdict).toContain('audit of your site');
  });

  it('words failed and estimated runs', () => {
    const out = build({
      finishedRuns: [
        { ...runRow, id: 'aud_failed000001', status: 'failed', measurement_status: null },
        { ...runRow, id: 'aud_estimated001', measurement_status: 'estimated', completed_at: NOW - 6 * MIN },
      ],
    });
    const verdict = (id: string) => (out.cards.find((c) => c.id === `result_${id}`) as Extract<OrbitCard, { kind: 'result' }>).verdict;
    expect(verdict('aud_failed000001')).toBe('The audit of acme.io could not finish.');
    expect(verdict('aud_estimated001')).toContain('was estimated');
    expect(verdict('aud_estimated001')).not.toContain('not measured');
  });

  it('uses the ISO week across year boundaries', () => {
    const cases: Array<[string, string]> = [
      ['2026-12-31T12:00:00Z', '2026-W53'],
      ['2027-01-01T00:00:00Z', '2026-W53'],
      ['2027-01-04T00:00:00Z', '2027-W01'],
      ['2024-12-30T12:00:00Z', '2025-W01'],
    ];
    for (const [at, week] of cases) {
      const now = Date.parse(at);
      expect(isoWeekKey(now), at).toBe(week);
      const out = build({ now, decisions: [{ id: 'decweek1', title: 'T', why_text: 'w', status: 'open', week_key: week, updated_at: now - MIN }] });
      expect(out.cards, at).toHaveLength(1);
    }
  });
});

describe('GET /api/activity', () => {
  it('answers 404 like an unknown route when ORBIT_ACTIVITY is off, absent or not "true"', async () => {
    for (const flag of ['false', null, '', 'maybe']) {
      const env = makeEnv(flag);
      const signedIn = await get(env, '');
      expect(signedIn.status, String(flag)).toBe(404);
      const signedOut = await get(env, '', null);
      expect(signedOut.status, String(flag)).toBe(404);
    }
  });

  it('answers 401 without a session', async () => {
    const res = await get(makeEnv(), '', null);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('AUTH_REQUIRED');
  });

  it('rejects a malformed project and answers another account project like a missing one', async () => {
    const env = makeEnv();
    for (const bad of ['', 'a b', '../x', 'x'.repeat(65), "p'; DROP TABLE projects;--"]) {
      const res = await get(env, `?project=${encodeURIComponent(bad)}`);
      expect(res.status, bad).toBe(400);
      expect(res.body.code).toBe('BAD_REQUEST');
    }
    const theirs = await createProject(env, '88002', { domain: 'beta.io', name: 'Beta' });
    if (!theirs.ok) throw new Error('setup');
    const other = await get(env, `?project=${theirs.project.id}`);
    const missing = await get(env, '?project=proj_doesnotexist');
    expect(other.status).toBe(404);
    expect(other.text).toBe(missing.text);
    expect((await get(env, `?project=${theirs.project.id}`, 88002)).status).toBe(200);
  });

  it('returns each card kind from stored rows, newest first, without raw arguments', async () => {
    const env = makeEnv();
    const now = Date.now();
    await seed.approval(env, { id: 'req-pending-0001', user: '88001', args: '{"token":"SECRET-ARG-VALUE","domain":"acme.io"}', created: now - 4 * MIN });
    await seed.audit(env, { id: 'aud_running00001', account: '88001', status: 'running', created: now - 3 * MIN });
    await seed.audit(env, { id: 'aud_done00000001', account: '88001', status: 'completed', created: now - 20 * MIN, completed: now - 2 * MIN, result: JSON.stringify({ measurementStatus: 'measured' }) });
    await seed.audit(env, { id: 'aud_badjson00001', account: '88001', status: 'completed', created: now - 30 * MIN, completed: now - 25 * MIN, result: 'not json' });
    await seed.decision(env, { id: 'dec-0001', account: '88001', updated: now - MIN });
    await seed.asset(env, { id: 'asset-0001', account: '88001', updated: now - 5 * MIN });
    const res = await get(env, '');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['cards', 'generatedAt', 'version']);
    const cards = res.body.cards as OrbitCard[];
    expect(cards.map((c) => c.id).sort()).toEqual(['appr_req-pending-0001', 'asset_asset-0001', 'dec_dec-0001', 'prog_aud_running00001', 'result_aud_badjson00001', 'result_aud_done00000001']);
    expect(cards.map((c) => c.createdAt)).toEqual([...cards.map((c) => c.createdAt)].sort().reverse());
    expect(cards).toHaveLength(6);
    for (const card of cards) expect(validateCard(card).ok, JSON.stringify(card)).toBe(true);
    expect(res.text).not.toContain('SECRET-ARG-VALUE');
    const bad = cards.find((c) => c.id === 'result_aud_badjson00001') as Extract<OrbitCard, { kind: 'result' }>;
    expect(bad.verdict).toContain('not measured');
    const again = await get(env, '');
    expect((again.body.cards as OrbitCard[]).map((c) => c.id)).toEqual(cards.map((c) => c.id));
  });

  it('leaves out expired, decided and budget requests', async () => {
    const env = makeEnv();
    await seed.approval(env, { id: 'req-live-0001', user: '88001' });
    await seed.approval(env, { id: 'req-expired-001', user: '88001', expires: Date.now() - 1000 });
    await seed.approval(env, { id: 'req-approved-01', user: '88001', status: 'approved' });
    await seed.approval(env, { id: 'req-denied-001', user: '88001', status: 'denied' });
    await seed.approval(env, { id: 'req-budget-001', user: '88001', kind: 'budget_override' });
    const res = await get(env, '');
    expect((res.body.cards as OrbitCard[]).map((c) => c.id)).toEqual(['appr_req-live-0001']);
  });

  it('never shows another account rows, with or without a project', async () => {
    const env = makeEnv();
    const mine = await createProject(env, '88001', { domain: 'acme.io', name: 'Acme' });
    const theirs = await createProject(env, '88002', { domain: 'acme.io', name: 'Acme again' });
    if (!mine.ok || !theirs.ok) throw new Error('setup');
    for (const [user, tag, project] of [['88001', 'mine', mine.project.id], ['88002', 'theirs', theirs.project.id]] as const) {
      await seed.approval(env, { id: `req-${tag}-0001`, user, project });
      await seed.audit(env, { id: `aud_${tag}_run001`, account: user, status: 'running', project });
      await seed.audit(env, { id: `aud_${tag}_don001`, account: user, status: 'completed', completed: Date.now(), project });
      await seed.decision(env, { id: `dec-${tag}-001`, account: user, project });
      await seed.asset(env, { id: `asset-${tag}-001`, account: user, decision: `dec-${tag}-001` });
    }
    const all = await get(env, '');
    const scoped = await get(env, `?project=${mine.project.id}`);
    for (const res of [all, scoped]) {
      const ids = (res.body.cards as OrbitCard[]).map((c) => c.id).sort();
      expect(ids, res.text).toEqual(['appr_req-mine-0001', 'asset_asset-mine-001', 'dec_dec-mine-001', 'prog_aud_mine_run001', 'result_aud_mine_don001'].sort());
      expect(res.text).not.toContain('theirs');
    }
    const theirsView = await get(env, '', 88002);
    expect(theirsView.text).not.toContain('mine');
  });

  it('keeps one project own rows apart from the account other projects', async () => {
    const env = makeEnv();
    const a = await createProject(env, '88001', { domain: 'acme.io', name: 'Acme' });
    const b = await createProject(env, '88001', { domain: 'beta.io', name: 'Beta' });
    if (!a.ok || !b.ok) throw new Error('setup');
    await seed.approval(env, { id: 'req-acme-00001', user: '88001', project: a.project.id });
    await seed.approval(env, { id: 'req-beta-00001', user: '88001', project: b.project.id });
    await seed.audit(env, { id: 'aud_acme_000001', account: '88001', status: 'completed', completed: Date.now(), domain: 'acme.io' });
    await seed.audit(env, { id: 'aud_beta_000001', account: '88001', status: 'completed', completed: Date.now(), domain: 'beta.io' });
    await seed.decision(env, { id: 'dec-acme-0001', account: '88001', domain: 'www.acme.io' });
    await seed.decision(env, { id: 'dec-beta-0001', account: '88001', domain: 'beta.io' });
    await seed.asset(env, { id: 'asset-acme-001', account: '88001', decision: 'dec-acme-0001' });
    await seed.asset(env, { id: 'asset-beta-001', account: '88001', decision: 'dec-beta-0001' });
    const res = await get(env, `?project=${a.project.id}`);
    const ids = (res.body.cards as OrbitCard[]).map((c) => c.id).sort();
    expect(ids).toEqual(['appr_req-acme-00001', 'asset_asset-acme-001', 'dec_dec-acme-0001', 'result_aud_acme_000001']);
    const approval = (res.body.cards as OrbitCard[]).find((c) => c.kind === 'approval') as Extract<OrbitCard, { kind: 'approval' }>;
    expect(approval.target).toBe('acme.io');
  });

  it('clamps limit to 1..50 with a default of 20', async () => {
    const env = makeEnv();
    for (let i = 0; i < 60; i++) await seed.approval(env, { id: `req-bulk-${String(i).padStart(4, '0')}`, user: '88001', created: Date.now() - i * 1000 });
    const count = async (q: string) => ((await get(env, q)).body.cards as unknown[]).length;
    expect(await count('')).toBe(20);
    expect(await count('?limit=500')).toBe(50);
    expect(await count('?limit=0')).toBe(1);
    expect(await count('?limit=-3')).toBe(1);
    expect(await count('?limit=abc')).toBe(20);
    expect(await count('?limit=7')).toBe(7);
  });

  it('filters expired and decided requests in the query, so they cannot crowd out a live one at limit 1', async () => {
    const env = makeEnv();
    const now = Date.now();
    await seed.approval(env, { id: 'req-live-0001', user: '88001', created: now - 60 * MIN });
    for (let i = 0; i < 4; i++) {
      await seed.approval(env, { id: `req-old-${i}-0001`, user: '88001', expires: now - 1000, created: now - i * 1000 });
      await seed.approval(env, { id: `req-done-${i}-001`, user: '88001', status: 'approved', created: now - i * 1000 });
      await seed.approval(env, { id: `req-budg-${i}-001`, user: '88001', kind: 'budget_override', created: now - i * 1000 });
    }
    const res = await get(env, '?limit=1');
    expect((res.body.cards as OrbitCard[]).map((c) => c.id)).toEqual(['appr_req-live-0001']);
  });

  it('does not reach another account decision through a prepared asset', async () => {
    const env = makeEnv();
    const mine = await createProject(env, '88001', { domain: 'acme.io', name: 'Acme' });
    if (!mine.ok) throw new Error('setup');
    await seed.decision(env, { id: 'dec-theirs-001', account: '88002', domain: 'acme.io' });
    await seed.asset(env, { id: 'asset-mine-0001', account: '88001', decision: 'dec-theirs-001' });
    const scoped = await get(env, `?project=${mine.project.id}`);
    expect(scoped.body.cards).toEqual([]);
  });

  it('keeps two projects on one domain apart, and shows a row with no project to both', async () => {
    const env = makeEnv();
    const a = await createProject(env, '88001', { domain: 'acme.io', name: 'Acme A', clientId: 'client-a' });
    const b = await createProject(env, '88001', { domain: 'acme.io', name: 'Acme B', clientId: 'client-b' });
    if (!a.ok || !b.ok) throw new Error('setup');
    expect(a.project.id).not.toBe(b.project.id);
    await seed.approval(env, { id: 'req-a-000001', user: '88001', project: a.project.id });
    await seed.audit(env, { id: 'aud_a_0000001', account: '88001', status: 'completed', completed: Date.now(), project: a.project.id, domain: 'acme.io' });
    await seed.audit(env, { id: 'aud_none_00001', account: '88001', status: 'completed', completed: Date.now(), project: null, domain: 'acme.io' });
    await seed.decision(env, { id: 'dec-a-000001', account: '88001', project: a.project.id, domain: 'acme.io' });
    await seed.asset(env, { id: 'asset-a-00001', account: '88001', decision: 'dec-a-000001' });
    const ids = async (project: string) => ((await get(env, `?project=${project}`)).body.cards as OrbitCard[]).map((c) => c.id).sort();
    expect(await ids(a.project.id)).toEqual(['appr_req-a-000001', 'asset_asset-a-00001', 'dec_dec-a-000001', 'result_aud_a_0000001', 'result_aud_none_00001']);
    expect(await ids(b.project.id)).toEqual(['result_aud_none_00001']);
  });

  it('still answers when one source fails, and logs only the table name', async () => {
    const env = makeEnv();
    await seed.approval(env, { id: 'req-live-0001', user: '88001' });
    await seed.decision(env, { id: 'dec-0001', account: '88001' });
    await seed.asset(env, { id: 'asset-0001', account: '88001' });
    (env.DB as unknown as { sqlite: { exec: (s: string) => void } }).sqlite.exec('DROP TABLE prepared_assets');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await get(env, '');
      expect(res.status).toBe(200);
      expect((res.body.cards as OrbitCard[]).map((c) => c.id).sort()).toEqual(['appr_req-live-0001', 'dec_dec-0001']);
      const logged = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('orbit_activity_source_failed'));
      expect(logged).toEqual([JSON.stringify({ event: 'orbit_activity_source_failed', table: 'prepared_assets' })]);
    } finally {
      warn.mockRestore();
    }
  });

  it('bounds the running query in SQL, so stale running rows cannot push out a live one', async () => {
    const env = makeEnv();
    const now = Date.now();
    await seed.audit(env, { id: 'aud_live_000001', account: '88001', status: 'running', created: now - 40 * MIN, updated: now - MIN });
    for (let i = 0; i < 3; i++) {
      await seed.audit(env, { id: `aud_stale_00000${i}`, account: '88001', status: 'running', created: now - (5 + i) * MIN, updated: now - (35 + i) * MIN });
    }
    await seed.audit(env, { id: 'aud_nullupd_0001', account: '88001', status: 'running', created: now - 90 * MIN, updated: null });
    const res = await get(env, '?limit=1');
    expect((res.body.cards as OrbitCard[]).map((c) => c.id)).toEqual(['prog_aud_live_000001']);
  });

  it('answers 429 after 60 requests a minute from one account', async () => {
    const env = makeEnv();
    const call = async (n: number) => {
      const headers = new Headers({ 'cf-connecting-ip': `203.0.113.${n % 250}`, 'x-telegram-init-data': signInitData(88001, 'Owner') });
      return worker.fetch(new Request('https://luminarasuite.com/api/activity', { headers }), env, ctx);
    };
    for (let i = 0; i < 60; i++) expect((await call(i)).status, `request ${i + 1}`).toBe(200);
    const limited = await call(61);
    expect(limited.status).toBe(429);
    // Another account is not limited by this one.
    expect((await get(env, '', 88002)).status).toBe(200);
  });

  it('answers 405 to a non-GET method when the flag is on, and 404 when it is off', async () => {
    for (const [flag, status] of [['true', 405], ['false', 404]] as const) {
      const env = makeEnv(flag);
      const res = await worker.fetch(
        new Request('https://luminarasuite.com/api/activity', {
          method: 'POST',
          headers: { 'cf-connecting-ip': '203.0.113.61', 'x-telegram-init-data': signInitData(88001, 'Owner') },
        }),
        env,
        ctx,
      );
      expect(res.status).toBe(status);
    }
  });

  it('refuses an MCP token, an API key and a habitat token, and accepts cookie sessions', async () => {
    const env = makeEnv();
    await seed.approval(env, { id: 'req-tg-000001', user: '88001' });
    await seed.approval(env, { id: 'req-fb-000001', user: 'fb:uid-1' });
    const key = await createApiKey(env, { id: '88001', source: 'telegram' } as never, 'test');
    if (!key.ok) throw new Error('setup');
    const minted = await worker.fetch(
      new Request('https://luminarasuite.com/api/agent-habitat/tokens', {
        method: 'POST',
        headers: { 'cf-connecting-ip': '203.0.113.62', 'x-telegram-init-data': signInitData(88001, 'Owner'), 'content-type': 'application/json' },
        body: JSON.stringify({ domain: 'acme.io', maxRisk: 'read' }),
      }),
      env,
      ctx,
    );
    const habitat = ((await minted.json()) as { token?: string }).token;
    const bearer = async (token: string) => {
      const res = await worker.fetch(
        new Request('https://luminarasuite.com/api/activity', { headers: { 'cf-connecting-ip': '203.0.113.63', authorization: `Bearer ${token}` } }),
        env,
        ctx,
      );
      return res.status;
    };
    expect(await bearer(key.key)).toBe(401);
    expect(await bearer(habitat ?? 'lm_hab_missing')).toBe(401);
    expect(await bearer('mcp_0123456789abcdef0123456789abcdef')).toBe(401);
    const cookie = async (uid: string) => {
      const sid = await mintOpaqueSession(env, { uid });
      const res = await worker.fetch(
        new Request('https://luminarasuite.com/api/activity', { headers: { 'cf-connecting-ip': '203.0.113.64', cookie: `__session=${sid}` } }),
        env,
        ctx,
      );
      return { status: res.status, ids: ((await res.json()) as { cards?: OrbitCard[] }).cards?.map((c) => c.id) };
    };
    expect(await cookie('tg:88001')).toEqual({ status: 200, ids: ['appr_req-tg-000001'] });
    expect(await cookie('uid-1')).toEqual({ status: 200, ids: ['appr_req-fb-000001'] });
  });

  it('writes card text a client can show as plain text', async () => {
    const env = makeEnv();
    await seed.decision(env, { id: 'dec-md-0001', account: '88001', title: 'Fix [home](javascript:alert(1)) `now`' });
    const res = await get(env, '');
    expect(res.text).not.toMatch(/\]\(|`|javascript:/i);
  });

  it('runs the same number of queries however many rows exist', async () => {
    const countQueries = async (rowsPerTable: number) => {
      const env = makeEnv();
      const proj = await createProject(env, '88001', { domain: 'acme.io', name: 'Acme' });
      if (!proj.ok) throw new Error('setup');
      for (let i = 0; i < rowsPerTable; i++) {
        await seed.approval(env, { id: `req-n-${String(i).padStart(6, '0')}`, user: '88001', project: proj.project.id });
        await seed.audit(env, { id: `aud_n_${String(i).padStart(6, '0')}`, account: '88001', status: 'completed', completed: Date.now(), project: proj.project.id });
      }
      let prepared = 0;
      const sqls: string[] = [];
      const db = env.DB!;
      const original = db.prepare.bind(db);
      db.prepare = ((sql: string) => {
        prepared++;
        sqls.push(sql);
        return original(sql);
      }) as typeof db.prepare;
      const res = await get(env, `?project=${proj.project.id}`);
      expect(res.status).toBe(200);
      // Raw arguments are never selected, so they cannot reach a card.
      expect(sqls.some((q) => q.includes('args_json'))).toBe(false);
      return prepared;
    };
    expect(await countQueries(30)).toBe(await countQueries(1));
  });
});
