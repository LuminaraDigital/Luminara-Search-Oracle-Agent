import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Env } from '../worker/env';
import { handleCompetitorGapRoute, refreshCompetitorGaps } from '../worker/competitorGaps';
import { recordAiAnswerSamples } from '../worker/aiAnswerSampleStore';
import { billingId, identify } from '../worker/workerUtils';
import { createProject } from '../worker/projectService';
import { collectExportPayload, eraseAccountRows } from '../worker/privacyService';
import { findingStableKey } from '../services/audit/findingStableKey';
import { deriveGaps, gapSeverity, type GapSample } from '../services/audit/competitorGapRules';
import type { AiAnswerSample } from '../services/audit/aiAnswerSample';
import { createSqliteD1 } from './helpers/sqliteD1';

const botToken = '123456:GAPS_TEST';
const OWNER = 4301;
const VIEWER = 4302;
const STRANGER = 4303;
const DAY = 24 * 60 * 60 * 1000;
// Relative to now: the 90 day read window and 180 day retention use the real clock.
const T0 = Date.now() - 20 * DAY;
const T0_DAY = new Date(T0).toISOString().slice(0, 10);

function signInitData(userId: number): string {
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: userId, first_name: `U${userId}` }),
  };
  const dcs = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const p = new URLSearchParams(fields);
  p.set('hash', createHmac('sha256', secret).update(dcs).digest('hex'));
  return p.toString();
}

function makeEnv(flag: string | null = 'true'): Env {
  const kv = new Map<string, string>();
  return {
    ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
    LUMINARA_KV: {
      get: async (key: string) => kv.get(key) ?? null,
      put: async (key: string, value: string) => void kv.set(key, value),
      delete: async (key: string) => void kv.delete(key),
    } as unknown as KVNamespace,
    DB: createSqliteD1(),
    WEBAPP_URL: 'https://luminarasuite.com/',
    ALLOWED_ORIGINS: 'https://luminarasuite.com',
    BOT_TOKEN: botToken,
    ...(flag === null ? {} : { MK_COMPETITOR_GAPS_ENABLED: flag }),
  } as Env;
}

function call(env: Env, userId: number, projectId: string, method: 'GET' | 'POST') {
  const suffix = method === 'POST' ? '/refresh' : '';
  const path = `/projects/${projectId}/competitor-gaps${suffix}`;
  return handleCompetitorGapRoute(
    new Request(`https://luminarasuite.com/api${path}`, {
      method,
      headers: { 'x-telegram-init-data': signInitData(userId) },
    }),
    env,
    path,
  );
}

async function saveDna(env: Env, accountId: string, competitors: string[]) {
  await env.DB!.prepare(`INSERT INTO user_workspace (account_id, payload, updated_at) VALUES (?, ?, 1)`)
    .bind(accountId, JSON.stringify({ storage: { luminara_business_dna: JSON.stringify({ competitors }) } }))
    .run();
}

function sample(host: string, answeredAt: number, prompts: Array<{ q: string; cited: string[]; own?: boolean }>): AiAnswerSample {
  return {
    status: 'measured',
    label: 'Sample',
    provider: 'Tavily',
    answeredAt: new Date(answeredAt).toISOString(),
    named: false,
    siteIsSource: prompts.some((p) => p.own),
    namesake: false,
    citedDomains: [],
    prompts: prompts.map((p) => ({
      prompt: p.q,
      answer: 'text',
      named: false,
      siteIsSource: p.own === true,
      namesake: false,
      citedDomains: p.cited,
    })),
    nextStep: '',
  };
}

async function seedOwner(env: Env, domain = 'harbour.example') {
  const owner = await handleProbe(env);
  const created = await createProject(env, owner, { domain, clientId: 'c1' });
  if (!created.ok) throw new Error(created.error);
  return { accountId: owner, project: created.project };
}

/** The account id the route resolves for the owner login. */
async function handleProbe(env: Env): Promise<string> {
  const who = await identify(
    new Request('https://luminarasuite.com/api/x', { headers: { 'x-telegram-init-data': signInitData(OWNER) } }),
    env,
  );
  return billingId(who.user!);
}

type Refresh = { ok: boolean; created: number; updated: number; samples: number; findings: Array<{ id: string; severity: string; category: string; stableKey: string; description: string; evidence: Record<string, unknown> }> };

describe('MK-2b competitor gaps', () => {
  it('creates a gap from competitor-cited samples', async () => {
    const env = makeEnv();
    const { accountId, project } = await seedOwner(env);
    await saveDna(env, accountId, ['https://www.rival.example/about']);
    await recordAiAnswerSamples(env, accountId, 'harbour.example', sample('harbour.example', T0, [
      { q: 'best agent in Richmond', cited: ['rival.example', 'news.example'] },
    ]));
    const res = await call(env, OWNER, project.id, 'POST');
    expect(res?.status).toBe(200);
    const body = (await res!.json()) as Refresh;
    expect(body.created).toBe(1);
    const finding = body.findings[0];
    expect(finding.category).toBe('competitor_gap');
    expect(finding.severity).toBe('low');
    expect(finding.evidence.competitors).toEqual(['rival.example']);
    expect(finding.evidence.sampleDate).toBe(T0_DAY);
    expect(finding.description).toBe(`A Tavily answer to "best agent in Richmond" cited competitor rival.example, not harbour.example (latest ${T0_DAY}).`);
  });

  it('makes no gap when the business is cited', async () => {
    const env = makeEnv();
    const { accountId, project } = await seedOwner(env);
    await saveDna(env, accountId, ['rival.example']);
    await recordAiAnswerSamples(env, accountId, 'harbour.example', sample('harbour.example', T0, [
      { q: 'best agent in Richmond', cited: ['rival.example'], own: true },
    ]));
    const body = (await (await call(env, OWNER, project.id, 'POST'))!.json()) as Refresh;
    expect(body.findings).toEqual([]);
    expect(body.samples).toBe(1);
  });

  it('makes no gap when the newest sample cites the business, even if older ones did not', () => {
    const rows: GapSample[] = [
      { id: 'a', query: 'q', citedDomains: ['rival.example'], businessCited: false, answeredAt: T0, provider: 'Tavily' },
      { id: 'b', query: 'q', citedDomains: ['rival.example'], businessCited: true, answeredAt: T0 + DAY, provider: 'Tavily' },
    ];
    expect(deriveGaps({ samples: rows, ownDomain: 'harbour.example', competitors: ['rival.example'] })).toEqual([]);
  });

  it('needs two samples for a frequently cited site that is not in Business DNA', async () => {
    const env = makeEnv();
    const { accountId, project } = await seedOwner(env);
    // blog.example is cited under two questions, but each question has only one sample.
    await recordAiAnswerSamples(env, accountId, 'harbour.example', sample('harbour.example', T0, [
      { q: 'q one', cited: ['blog.example'] },
      { q: 'q two', cited: ['blog.example'] },
    ]));
    const below = (await (await call(env, OWNER, project.id, 'POST'))!.json()) as Refresh;
    expect(below.findings).toEqual([]);
    await recordAiAnswerSamples(env, accountId, 'harbour.example', sample('harbour.example', T0 + DAY, [
      { q: 'q one', cited: ['blog.example'] },
    ]));
    const enough = (await (await call(env, OWNER, project.id, 'POST'))!.json()) as Refresh;
    expect(enough.findings).toHaveLength(1);
    expect(enough.findings[0].evidence.frequentSites).toEqual(['blog.example']);
    expect(enough.findings[0].evidence.competitors).toEqual([]);
    expect(enough.findings[0].description).toContain('2 Tavily answers to "q one" cited frequently cited site blog.example');
  });

  it('does not duplicate on rerun and keeps the work status', async () => {
    const env = makeEnv();
    const { accountId, project } = await seedOwner(env);
    await saveDna(env, accountId, ['rival.example']);
    await recordAiAnswerSamples(env, accountId, 'harbour.example', sample('harbour.example', T0, [
      { q: 'Best Agent in Richmond', cited: ['rival.example'] },
    ]));
    const first = (await (await call(env, OWNER, project.id, 'POST'))!.json()) as Refresh;
    await env.DB!.prepare(`UPDATE audit_findings SET status = 'done' WHERE id = ?`).bind(first.findings[0].id).run();
    await recordAiAnswerSamples(env, accountId, 'harbour.example', sample('harbour.example', T0 + DAY, [
      { q: 'best agent in richmond', cited: ['rival.example'] },
    ]));
    const second = (await (await call(env, OWNER, project.id, 'POST'))!.json()) as Refresh;
    expect(second.created).toBe(0);
    expect(second.updated).toBe(1);
    expect(second.findings[0].id).toBe(first.findings[0].id);
    expect(second.findings[0].stableKey).toBe(findingStableKey('harbour.example', 'competitor_gap', 'topic best agent in richmond'));
    const rows = await env.DB!.prepare(`SELECT status FROM audit_findings WHERE category = 'competitor_gap'`).all<{ status: string }>();
    expect(rows.results).toEqual([{ status: 'done' }]);
  });

  it('lists exact sample ids that trace to stored rows', async () => {
    const env = makeEnv();
    const { accountId, project } = await seedOwner(env);
    await saveDna(env, accountId, ['rival.example']);
    await recordAiAnswerSamples(env, accountId, 'harbour.example', sample('harbour.example', T0, [{ q: 'q1', cited: ['rival.example'] }]));
    await recordAiAnswerSamples(env, accountId, 'harbour.example', sample('harbour.example', T0 + DAY, [{ q: 'q1', cited: ['rival.example'] }]));
    const body = (await (await call(env, OWNER, project.id, 'POST'))!.json()) as Refresh;
    const ids = body.findings[0].evidence.sampleIds as string[];
    expect(ids).toHaveLength(2);
    for (const id of ids) {
      const row = await env.DB!.prepare(`SELECT query, cited_domains_json, answered_at FROM ai_answer_samples WHERE id = ? AND account_id = ?`)
        .bind(id, accountId)
        .first<{ query: string; cited_domains_json: string; answered_at: number }>();
      expect(row?.query).toBe('q1');
      expect(JSON.parse(row!.cited_domains_json)).toEqual(['rival.example']);
    }
    expect(body.findings[0].evidence.evidenceCount).toBe(2);
    expect(body.findings[0].severity).toBe('medium');
  });

  it('stores one row per question and sample time', async () => {
    const env = makeEnv();
    const { accountId } = await seedOwner(env);
    const once = sample('harbour.example', T0, [{ q: 'q1', cited: ['rival.example'] }]);
    await recordAiAnswerSamples(env, accountId, 'https://www.harbour.example/', once);
    await recordAiAnswerSamples(env, accountId, 'harbour.example', once);
    const count = await env.DB!.prepare(`SELECT COUNT(*) AS n, MIN(domain) AS d FROM ai_answer_samples`).first<{ n: number; d: string }>();
    expect(count).toEqual({ n: 1, d: 'harbour.example' });
  });

  it('writes no sample rows while the flag is off, N rows when on, and nothing new on a cached reuse', async () => {
    const three = sample('harbour.example', T0, [
      { q: 'q1', cited: ['a.example'] },
      { q: 'q2', cited: ['b.example'] },
      { q: 'q3', cited: [] },
    ]);
    const count = async (env: Env) =>
      (await env.DB!.prepare(`SELECT COUNT(*) AS n FROM ai_answer_samples`).first<{ n: number }>())!.n;
    for (const flag of [null, 'false']) {
      const off = makeEnv(flag);
      await recordAiAnswerSamples(off, 'acct', 'harbour.example', three);
      expect(await count(off)).toBe(0);
    }
    const on = makeEnv();
    await recordAiAnswerSamples(on, 'acct', 'harbour.example', three);
    expect(await count(on)).toBe(3);
    await recordAiAnswerSamples(on, 'acct', 'harbour.example', three);
    expect(await count(on)).toBe(3);
  });

  it('closes an open gap when a later sample cites the business, and leaves done and wont_fix alone', async () => {
    const env = makeEnv();
    const { accountId, project } = await seedOwner(env);
    await saveDna(env, accountId, ['rival.example']);
    await recordAiAnswerSamples(env, accountId, 'harbour.example', sample('harbour.example', T0, [
      { q: 'q open', cited: ['rival.example'] },
      { q: 'q done', cited: ['rival.example'] },
      { q: 'q wont', cited: ['rival.example'] },
    ]));
    const first = (await (await call(env, OWNER, project.id, 'POST'))!.json()) as Refresh;
    expect(first.findings).toHaveLength(3);
    const byQuery = (q: string) => first.findings.find((f) => f.evidence.query === q)!;
    await env.DB!.prepare(`UPDATE audit_findings SET status = 'done' WHERE id = ?`).bind(byQuery('q done').id).run();
    await env.DB!.prepare(`UPDATE audit_findings SET status = 'wont_fix' WHERE id = ?`).bind(byQuery('q wont').id).run();
    await recordAiAnswerSamples(env, accountId, 'harbour.example', sample('harbour.example', T0 + DAY, [
      { q: 'q open', cited: ['rival.example'], own: true },
      { q: 'q done', cited: ['rival.example'], own: true },
      { q: 'q wont', cited: ['rival.example'], own: true },
    ]));
    const second = (await (await call(env, OWNER, project.id, 'POST'))!.json()) as Refresh;
    expect(second.findings).toEqual([]);
    expect(second.closed).toBe(1);
    const rows = await env.DB!.prepare(`SELECT id, status, evidence_json FROM audit_findings`).all<{ id: string; status: string; evidence_json: string }>();
    const status = Object.fromEntries((rows.results || []).map((r) => [r.id, r.status]));
    expect(status[byQuery('q open').id]).toBe('done');
    expect(status[byQuery('q done').id]).toBe('done');
    expect(status[byQuery('q wont').id]).toBe('wont_fix');
    const closedRow = (rows.results || []).find((r) => r.id === byQuery('q open').id)!;
    const newest = await env.DB!.prepare(`SELECT id FROM ai_answer_samples WHERE query = 'q open' AND business_cited = 1`).first<{ id: string }>();
    const evidence = JSON.parse(closedRow.evidence_json) as { closed: { reason: string; sampleId: string; note: string } };
    expect(evidence.closed.reason).toBe('business_cited');
    expect(evidence.closed.sampleId).toBe(newest!.id);
    expect(evidence.closed.note).toBe(
      `Closed automatically: the newest AI answer (sample ${newest!.id}, ${new Date(T0 + DAY).toISOString().slice(0, 10)}) cited harbour.example.`,
    );
    // The untouched ones keep their old evidence.
    const keptDone = (rows.results || []).find((r) => r.id === byQuery('q done').id)!;
    expect(JSON.parse(keptDone.evidence_json).closed).toBeUndefined();
  });

  it('deletes this account\'s samples older than 180 days when it stores a new one', async () => {
    const env = makeEnv();
    const insert = (id: string, acct: string, at: number) =>
      env.DB!.prepare(
        `INSERT INTO ai_answer_samples (id, account_id, domain, query, provider, business_cited, cited_domains_json, answered_at, created_at)
         VALUES (?, ?, 'harbour.example', 'q', 'Tavily', 0, '[]', ?, 1)`,
      ).bind(id, acct, at).run();
    await insert('old-mine', 'acct', Date.now() - 200 * DAY);
    await insert('recent-mine', 'acct', Date.now() - 170 * DAY);
    await insert('old-other', 'other', Date.now() - 200 * DAY);
    await recordAiAnswerSamples(env, 'acct', 'harbour.example', sample('harbour.example', Date.now(), [{ q: 'q', cited: [] }]));
    const ids = ((await env.DB!.prepare(`SELECT id FROM ai_answer_samples ORDER BY id`).all<{ id: string }>()).results || []).map((r) => r.id);
    expect(ids).toHaveLength(3);
    expect(ids).toContain('recent-mine');
    expect(ids).toContain('old-other');
    expect(ids).not.toContain('old-mine');
  });

  it('keeps an older topic in view when a recent topic has many samples', async () => {
    const env = makeEnv();
    const { accountId, project } = await seedOwner(env);
    await saveDna(env, accountId, ['rival.example']);
    const now = Date.now();
    const insert = env.DB!.prepare(
      `INSERT INTO ai_answer_samples (id, account_id, domain, query, provider, business_cited, cited_domains_json, answered_at, created_at)
       VALUES (?, ?, 'harbour.example', ?, 'Tavily', 0, '["rival.example"]', ?, 1)`,
    );
    await env.DB!.batch([
      insert.bind('old-topic', accountId, 'quiet question', now - 60 * DAY),
      ...Array.from({ length: 400 }, (_, i) => insert.bind(`busy-${i}`, accountId, 'busy question', now - i * 60_000)),
    ]);
    const body = (await (await call(env, OWNER, project.id, 'POST'))!.json()) as Refresh;
    const queries = body.findings.map((f) => f.evidence.query).sort();
    expect(queries).toEqual(['busy question', 'quiet question']);
    const busy = body.findings.find((f) => f.evidence.query === 'busy question')!;
    expect(busy.evidence.evidenceCount).toBe(10);
    expect(busy.severity).toBe('high');
    expect(body.samples).toBe(11);
  });

  it('stores a staff member\'s sample under the client project account', async () => {
    const env = makeEnv();
    const { accountId } = await seedOwner(env, 'client.example');
    await env.DB!.prepare(`INSERT INTO client_workspaces (id, account_id, name, created_at, updated_at) VALUES ('ws1', ?, 'Agency', 1, 1)`).bind(accountId).run();
    await env.DB!.prepare(
      `INSERT INTO client_workspace_members (workspace_id, email, user_id, role, client_id, status, invited_at)
       VALUES ('ws1', 's@example.com', ?, 'staff', NULL, 'active', 1)`,
    ).bind(String(VIEWER)).run();
    const staff = { id: String(VIEWER), source: 'telegram', accountId: String(VIEWER) } as const;
    await recordAiAnswerSamples(env, staff.accountId, 'client.example', sample('client.example', T0, [{ q: 'q', cited: [] }]), staff);
    await recordAiAnswerSamples(env, staff.accountId, 'unrelated.example', sample('unrelated.example', T0, [{ q: 'q', cited: [] }]), staff);
    const rows = (await env.DB!.prepare(`SELECT domain, account_id FROM ai_answer_samples ORDER BY domain`).all<{ domain: string; account_id: string }>()).results;
    expect(rows).toEqual([
      { domain: 'client.example', account_id: accountId },
      { domain: 'unrelated.example', account_id: String(VIEWER) },
    ]);
  });

  it('rejects a client-viewer with 403 and another account with 404', async () => {
    const env = makeEnv();
    const { accountId, project } = await seedOwner(env);
    await env.DB!.prepare(`INSERT INTO client_workspaces (id, account_id, name, created_at, updated_at) VALUES ('ws1', ?, 'Agency', 1, 1)`).bind(accountId).run();
    await env.DB!.prepare(
      `INSERT INTO client_workspace_members (workspace_id, email, user_id, role, client_id, status, invited_at)
       VALUES ('ws1', 'v@example.com', ?, 'client_viewer', 'c1', 'active', 1)`,
    ).bind(String(VIEWER)).run();
    const viewer = await call(env, VIEWER, project.id, 'POST');
    expect(viewer?.status).toBe(403);
    const stranger = await call(env, STRANGER, project.id, 'POST');
    expect(stranger?.status).toBe(404);
    expect((await call(env, STRANGER, project.id, 'GET'))?.status).toBe(404);
    const read = await call(env, VIEWER, project.id, 'GET');
    expect(read?.status).toBe(200);
    const count = await env.DB!.prepare(`SELECT COUNT(*) AS n FROM audit_findings`).first<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  it('is off by default: POST is 404 and GET reports disabled', async () => {
    for (const flag of [null, 'false']) {
      const env = makeEnv(flag);
      const { accountId, project } = await seedOwner(env);
      await saveDna(env, accountId, ['rival.example']);
      await recordAiAnswerSamples(env, accountId, 'harbour.example', sample('harbour.example', T0, [{ q: 'q1', cited: ['rival.example'] }]));
      expect((await call(env, OWNER, project.id, 'POST'))?.status).toBe(404);
      const read = await call(env, OWNER, project.id, 'GET');
      expect(await read!.json()).toEqual({ ok: true, enabled: false, gaps: [] });
      const count = await env.DB!.prepare(`SELECT COUNT(*) AS n FROM audit_findings`).first<{ n: number }>();
      expect(count?.n).toBe(0);
    }
  });

  it('GET returns the saved gap findings', async () => {
    const env = makeEnv();
    const { accountId, project } = await seedOwner(env);
    await saveDna(env, accountId, ['rival.example']);
    await recordAiAnswerSamples(env, accountId, 'harbour.example', sample('harbour.example', T0, [{ q: 'q1', cited: ['rival.example'] }]));
    await refreshCompetitorGaps(env, project);
    const body = (await (await call(env, OWNER, project.id, 'GET'))!.json()) as { enabled: boolean; gaps: Array<{ category: string }> };
    expect(body.enabled).toBe(true);
    expect(body.gaps.map((g) => g.category)).toEqual(['competitor_gap']);
  });

  it('maps evidence count to severity: 1 low, 2-3 medium, 4+ high', () => {
    expect([0, 1, 2, 3, 4, 7].map(gapSeverity)).toEqual(['low', 'low', 'medium', 'medium', 'high', 'high']);
    const rows: GapSample[] = [0, 1, 2, 3].map((i) => ({
      id: `s${i}`, query: 'q', citedDomains: ['rival.example'], businessCited: false, answeredAt: T0 + i * DAY, provider: 'Tavily',
    }));
    const gaps = deriveGaps({ samples: rows, ownDomain: 'harbour.example', competitors: ['rival.example'] });
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({ evidenceCount: 4, severity: 'high', sampleIds: ['s3', 's2', 's1', 's0'] });
  });

  it('exports and erases stored samples with the account', async () => {
    const env = makeEnv();
    const { accountId } = await seedOwner(env);
    await recordAiAnswerSamples(env, accountId, 'harbour.example', sample('harbour.example', T0, [{ q: 'q1', cited: ['rival.example'] }]));
    const exported = (await collectExportPayload(env, accountId)) as unknown as { data?: Record<string, unknown[]> } & Record<string, unknown>;
    const rows = (exported.data ?? exported).aiAnswerSamples as Array<{ query: string }>;
    expect(rows.map((row) => row.query)).toEqual(['q1']);
    await eraseAccountRows(env, accountId);
    const left = await env.DB!.prepare(`SELECT COUNT(*) AS n FROM ai_answer_samples`).first<{ n: number }>();
    expect(left?.n).toBe(0);
  });
});
