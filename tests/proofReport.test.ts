import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker/env';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';
import { createProject } from '../worker/projectService';
import { handleProofReportRoute } from '../worker/proofReportRoute';
import { readGscTotals, gscSiteUrlFor, gscWindow, listGscReadings } from '../worker/gscSearchClient';
import { encryptGscToken } from '../worker/gscOAuth';
import { openProject } from '../worker/tenantGate';
import { collectExportPayload, eraseAccountRows } from '../worker/privacyService';
import { renderProofReportMarkdown } from '../services/reports/proofReport';

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const DAY = 86_400_000;

function envWith(db: SqliteD1, extra: Partial<Env> = {}): Env {
  return {
    DB: db,
    MK_PROOF_REPORT_ENABLED: 'true',
    GOOGLE_OAUTH_CLIENT_ID: 'client-id',
    GOOGLE_OAUTH_CLIENT_SECRET: 'client-secret',
    GSC_TOKEN_KEY: 'k'.repeat(40),
    ...extra,
  } as unknown as Env;
}

async function seed(db: SqliteD1, env: Env, accountId = 'acct1', clientId = 'c1', domain = 'example.com') {
  const created = await createProject(env, accountId, { domain, name: 'Example', clientId });
  if (!created.ok) throw new Error(created.error);
  const projectId = created.project.id;
  const t = (days: number) => NOW - days * DAY;
  db.sqlite.exec(`
    INSERT INTO weekly_decisions (id, account_id, project_id, domain, week_key, title, created_at, updated_at)
      VALUES ('dec1', '${accountId}', '${projectId}', '${domain}', '2026-W49', 'Add FAQ schema to the services page', ${t(5)}, ${t(5)});
    INSERT INTO prepared_assets (id, account_id, weekly_decision_id, kind, title, status, created_at, updated_at)
      VALUES ('asset1', '${accountId}', 'dec1', 'faq_block', 'FAQ block draft', 'ready', ${t(4)}, ${t(4)});
    INSERT INTO project_measurement_snapshots (id, account_id, project_id, kind, measured_at, source_ref, signals_json, created_at)
      VALUES ('snapB', '${accountId}', '${projectId}', 'audit', ${t(20)}, 'ref-b', '{}', ${t(20)}),
             ('snapA', '${accountId}', '${projectId}', 'audit', ${t(2)}, 'ref-a', '{}', ${t(2)}),
             ('snapF', '${accountId}', '${projectId}', 'audit', ${t(1)}, 'ref-f', '{}', ${t(1)});
    INSERT INTO project_action_outcomes (id, account_id, project_id, action_key, title, kind, status, metric,
        before_snapshot_id, after_snapshot_id, before_value, after_value, lift, data_label, subject, recommended_at, resolved_at)
      VALUES ('out1', '${accountId}', '${projectId}', 'k1', 'Fix the robots file', 'audit', 'done', 'crawler_status',
        'snapB', 'snapA', 40, 55, 15, 'measured', '', ${t(21)}, ${t(2)}),
        ('out2', '${accountId}', '${projectId}', 'k2', 'Rewrite the title tags', 'audit', 'recommended', 'citation_rate',
        NULL, NULL, NULL, NULL, NULL, 'too_little_data', '', ${t(3)}, NULL);
    INSERT INTO project_outcome_followups (id, account_id, project_id, outcome_id, horizon_days, due_at, status, baseline_snapshot_id,
        followup_snapshot_id, before_value, after_value, delta, source_ref, baseline_measured_at, measured_at, judged_at, note, created_at, updated_at)
      VALUES ('fu30', '${accountId}', '${projectId}', 'out1', 30, ${t(1)}, 'measured', 'snapB', 'snapF', 40, 58, 18, 'ref-f', ${t(20)}, ${t(1)}, ${t(1)}, '', ${t(21)}, ${t(1)}),
             ('fu60', '${accountId}', '${projectId}', 'out1', 60, ${NOW + 30 * DAY}, 'pending', NULL, NULL, NULL, NULL, NULL, '', NULL, NULL, NULL, '', ${t(21)}, ${t(21)}),
             ('fu30b', '${accountId}', '${projectId}', 'out2', 30, ${t(1)}, 'not_measured', NULL, NULL, NULL, NULL, NULL, 'ref', NULL, NULL, ${t(1)}, 'Not measured', ${t(3)}, ${t(1)});
  `);
  return projectId;
}

async function getReport(env: Env, projectId: string, accountId = 'acct1') {
  const res = await handleProofReportRoute(
    new Request(`https://x.test/projects/${projectId}/proof-report`),
    env,
    `/projects/${projectId}/proof-report`,
    accountId,
  );
  return res!;
}

describe('proof report assembly', () => {
  it('builds the report from stored rows and traces every number to a row id', async () => {
    const db = createSqliteD1();
    const env = envWith(db);
    const projectId = await seed(db, env);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    try {
      const body = (await (await getReport(env, projectId)).json()) as any;
      expect(body.enabled).toBe(true);
      const { report } = body;
      expect(report.decisions.map((d: any) => d.id)).toEqual(['dec1']);
      expect(report.assets.map((a: any) => a.id)).toEqual(['asset1']);
      const out1 = report.outcomes.find((o: any) => o.id === 'out1');
      expect(out1.label).toBe('measured');
      expect(out1.before).toEqual({ value: 40, rowId: 'snapB', measuredAt: NOW - 20 * DAY });
      expect(out1.after).toEqual({ value: 55, rowId: 'snapA', measuredAt: NOW - 2 * DAY });
      expect(out1.observedChange).toBe(15);
      const fu30 = out1.followUps.find((f: any) => f.horizonDays === 30);
      expect(fu30.status).toBe('measured');
      expect(fu30.observedChange).toBe(18);
      expect(fu30.after.rowId).toBe('snapF');
      // every reading in the report carries a row id that is in traceIds
      for (const outcome of report.outcomes) {
        for (const item of [outcome.before, outcome.after]) if (item) expect(report.traceIds).toContain(item.rowId);
        for (const f of outcome.followUps) for (const item of [f.before, f.after]) if (item) expect(report.traceIds).toContain(item.rowId);
      }
      const rowIds = new Set(
        (db.sqlite.prepare(`SELECT id FROM project_measurement_snapshots UNION SELECT id FROM project_outcome_followups UNION SELECT id FROM project_action_outcomes`).all() as Array<{ id: string }>).map((r) => r.id),
      );
      for (const id of report.traceIds) expect(rowIds.has(id)).toBe(true);
      const md: string = body.markdownText;
      expect(md).toContain('Observed change: +15');
      expect(md).not.toMatch(/\brow\b|snapB/);
      expect(md.toLowerCase()).not.toContain('caused by');
      expect(md).not.toMatch(/%|ROI/);
      expect(md.includes('\u2014')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says not_measured where there is no reading', async () => {
    const db = createSqliteD1();
    const env = envWith(db, { GSC_READ_ENABLED: 'true' });
    const projectId = await seed(db, env);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    try {
      const body = (await (await getReport(env, projectId)).json()) as any;
      const out2 = body.report.outcomes.find((o: any) => o.id === 'out2');
      expect(out2.label).toBe('not_measured');
      expect(out2.before).toBeNull();
      expect(out2.after).toBeNull();
      expect(out2.observedChange).toBeNull();
      expect(out2.followUps[0].status).toBe('not_measured');
      expect(out2.followUps[0].observedChange).toBeNull();
      const pending = body.report.outcomes.find((o: any) => o.id === 'out1').followUps.find((f: any) => f.horizonDays === 60);
      expect(pending.status).toBe('pending');
      expect(body.report.gsc.state).toBe('not_measured');
      expect(body.markdownText).toContain('Not measured: there is no pair of readings');
      expect(body.markdownText).toContain('## Google Search Console');
    } finally {
      vi.useRealTimers();
    }
  });

  it('downgrades a measured outcome whose snapshot id is missing', () => {
    const md = renderProofReportMarkdown(
      {
        version: 1, project: { id: 'p', name: 'P', domain: 'p.com' }, periodStart: 0, periodEnd: DAY, generatedAt: DAY,
        decisions: [], assets: [], outcomes: [], gsc: { state: 'off' }, traceIds: [],
      },
      'Agency',
    );
    expect(md).toContain('No action was tracked');
    expect(md).not.toContain('Google Search Console');
  });

  it('leaves the Search Console column off the report while GSC_READ_ENABLED is off', async () => {
    const db = createSqliteD1();
    const env = envWith(db);
    const projectId = await seed(db, env);
    const body = (await (await getReport(env, projectId)).json()) as any;
    expect(body.report.gsc).toEqual({ state: 'off' });
    expect(body.markdownText).not.toContain('Search Console');
  });
});

describe('flags', () => {
  it('answers disabled and reads nothing when MK_PROOF_REPORT_ENABLED is off', async () => {
    const db = createSqliteD1();
    const env = envWith(db, { MK_PROOF_REPORT_ENABLED: 'false' });
    const prepare = vi.spyOn(db, 'prepare');
    const res = await getReport(env, 'proj_x');
    expect(await res.json()).toEqual({ ok: true, enabled: false });
    expect(prepare).not.toHaveBeenCalled();
  });

  it('answers 404 and fetches nothing when GSC_READ_ENABLED is off', async () => {
    const db = createSqliteD1();
    const env = envWith(db);
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    try {
      const res = await handleProofReportRoute(
        new Request('https://x.test/projects/proj_x/proof-report/gsc', { method: 'POST', body: '{}' }),
        env,
        '/projects/proj_x/proof-report/gsc',
        'acct1',
      );
      expect(res!.status).toBe(404);
      expect(((await res!.json()) as any).code).toBe('GSC_READ_DISABLED');
      const direct = await readGscTotals(env, { accountId: 'acct1', projectId: 'p', domain: 'example.com', fetcher });
      expect(direct.ok).toBe(false);
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('client viewer isolation', () => {
  it('lets a client viewer open only their own client and never write', async () => {
    const db = createSqliteD1();
    const env = envWith(db);
    const own = await seed(db, env, 'owner1', 'ada', 'ada.example');
    const other = (await createProject(env, 'owner1', { domain: 'bea.example', name: 'Bea', clientId: 'bea' })) as any;
    db.sqlite.exec(`
      INSERT INTO client_workspaces (id, account_id, name, created_at, updated_at) VALUES ('ws1', 'owner1', 'Agency', 1, 1);
      INSERT INTO client_workspace_members (workspace_id, email, user_id, role, client_id, status, invited_at)
        VALUES ('ws1', 'v@example.com', 'viewer1', 'client_viewer', 'ada', 'active', 1);
    `);
    const viewer = { id: 'viewer1', source: 'firebase', accountId: 'viewer1' } as any;
    expect((await openProject(env, viewer, own, false)).ok).toBe(true);
    const denied = await openProject(env, viewer, other.project.id, false);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.status).toBe(404);
    const write = await openProject(env, viewer, own, true);
    expect(write.ok).toBe(false);
    if (!write.ok) expect(write.status).toBe(403);
  });
});

describe('Search Console read client', () => {
  async function seedToken(db: SqliteD1, env: Env) {
    const enc = await encryptGscToken(env.GSC_TOKEN_KEY!, 'refresh-secret');
    db.sqlite.exec(`INSERT INTO gsc_oauth_tokens (account_id, refresh_token_enc, scopes, updated_at) VALUES ('acct1', '${enc}', 'x', 1)`);
  }

  it('refreshes a token, queries one property read-only, and stores the total', async () => {
    const db = createSqliteD1();
    const env = envWith(db, { GSC_READ_ENABLED: 'true' });
    await seedToken(db, env);
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'at-1' }), { status: 200 });
      }
      return new Response(JSON.stringify({ rows: [{ clicks: 120, impressions: 4000, ctr: 0.03, position: 8.4 }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const result = await readGscTotals(env, { accountId: 'acct1', projectId: 'proj1', domain: 'www.example.com', now: NOW, fetcher });
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe('https://oauth2.googleapis.com/token');
    const form = new URLSearchParams(String(calls[0].init.body));
    expect(form.get('grant_type')).toBe('refresh_token');
    expect(form.get('refresh_token')).toBe('refresh-secret');
    expect(form.get('scope')).toBeNull();
    expect(calls[1].url).toBe('https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query');
    expect(calls[1].init.method).toBe('POST');
    expect((calls[1].init.headers as Record<string, string>).authorization).toBe('Bearer at-1');
    const sent = JSON.parse(String(calls[1].init.body));
    expect(sent).toEqual({ startDate: '2026-11-09', endDate: '2026-12-06', dataState: 'final' });
    expect(gscWindow(NOW)).toEqual({ startDate: '2026-11-09', endDate: '2026-12-06' });
    if (!result.ok) return;
    expect(result.cached).toBe(false);
    expect(result.reading).toMatchObject({ clicks: 120, impressions: 4000, ctr: 0.03, position: 8.4, endDate: '2026-12-06', measuredAt: NOW });
    const again = await readGscTotals(env, { accountId: 'acct1', projectId: 'proj1', domain: 'www.example.com', now: NOW + 60_000, fetcher });
    expect(again.ok && again.cached).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('stores nothing when Google refuses or answers badly', async () => {
    const db = createSqliteD1();
    const env = envWith(db, { GSC_READ_ENABLED: 'true' });
    await seedToken(db, env);
    const tokenOk = () => new Response(JSON.stringify({ access_token: 'at' }), { status: 200 });
    for (const status of [403, 500]) {
      const fetcher = vi.fn(async (url: string) =>
        String(url).includes('oauth2') ? tokenOk() : new Response('{}', { status })) as unknown as typeof fetch;
      const res = await readGscTotals(env, { accountId: 'acct1', projectId: 'proj1', domain: 'example.com', now: NOW, fetcher });
      expect(res.ok).toBe(false);
    }
    const bad = vi.fn(async (url: string) =>
      String(url).includes('oauth2') ? tokenOk() : new Response(JSON.stringify({ rows: [{ clicks: 'x' }] }), { status: 200 })) as unknown as typeof fetch;
    expect((await readGscTotals(env, { accountId: 'acct1', projectId: 'proj1', domain: 'example.com', now: NOW, fetcher: bad })).ok).toBe(false);
    expect((db.sqlite.prepare(`SELECT COUNT(*) AS n FROM mk_gsc_snapshots`).get() as { n: number }).n).toBe(0);
  });

  it('needs a stored connection and only queries the project domain', async () => {
    const db = createSqliteD1();
    const env = envWith(db, { GSC_READ_ENABLED: 'true' });
    const fetcher = vi.fn() as unknown as typeof fetch;
    const none = await readGscTotals(env, { accountId: 'acct1', projectId: 'p', domain: 'example.com', now: NOW, fetcher });
    expect(none.ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(gscSiteUrlFor('example.com', 'sc-domain:other.com').ok).toBe(false);
    expect(gscSiteUrlFor('example.com', 'https://evil.com/').ok).toBe(false);
    expect(gscSiteUrlFor('example.com', 'https://blog.example.com/')).toEqual({ ok: true, siteUrl: 'https://blog.example.com/' });
    expect(gscSiteUrlFor('Example.com')).toEqual({ ok: true, siteUrl: 'sc-domain:example.com' });
  });

  it('shows the latest reading with its fetch date and an observed change against an earlier window', async () => {
    const db = createSqliteD1();
    const env = envWith(db, { GSC_READ_ENABLED: 'true' });
    const projectId = await seed(db, env);
    db.sqlite.exec(`
      INSERT INTO mk_gsc_snapshots (id, account_id, project_id, site_url, start_date, end_date, measured_at, clicks, impressions, ctr, position, created_at)
      VALUES ('g1', 'acct1', '${projectId}', 'sc-domain:example.com', '2026-10-12', '2026-11-08', ${NOW - 30 * DAY}, 100, 3000, 0.03, 9, 1),
             ('g2', 'acct1', '${projectId}', 'sc-domain:example.com', '2026-11-09', '2026-12-06', ${NOW}, 130, 3500, 0.04, 8, 2);
    `);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    try {
      const body = (await (await getReport(env, projectId)).json()) as any;
      expect(body.report.gsc.state).toBe('measured');
      expect(body.report.gsc.latest.rowId).toBe('g2');
      expect(body.report.gsc.clicksChange).toBe(30);
      expect(body.report.traceIds).toEqual(expect.arrayContaining(['g1', 'g2']));
      expect(body.markdownText).toContain('2 to 3 days late');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Search Console pairing and honesty', () => {
  const ins = (db: SqliteD1, id: string, site: string, start: string, end: string) =>
    db.sqlite.exec(`INSERT INTO mk_gsc_snapshots (id, account_id, project_id, site_url, start_date, end_date, measured_at, clicks, impressions, ctr, position, created_at)
      VALUES ('${id}', 'acct1', 'p1', '${site}', '${start}', '${end}', 1, 1, 2, 0.5, 3, 1)`);

  it('pairs the latest reading with a non-overlapping one of the same property', async () => {
    const db = createSqliteD1();
    const env = envWith(db, { GSC_READ_ENABLED: 'true' });
    ins(db, 'old', 'sc-domain:example.com', '2026-10-01', '2026-10-28');
    ins(db, 'other', 'https://example.com/', '2026-10-15', '2026-11-11');
    ins(db, 'ov1', 'sc-domain:example.com', '2026-11-08', '2026-12-05');
    ins(db, 'ov2', 'sc-domain:example.com', '2026-11-09', '2026-12-06');
    const rows = await listGscReadings(env, 'acct1', 'p1');
    expect(rows.map((r) => r.rowId)).toEqual(['ov2', 'old']);
  });

  it('stores nothing and answers NO_DATA when Google returns no rows', async () => {
    const db = createSqliteD1();
    const env = envWith(db, { GSC_READ_ENABLED: 'true' });
    const enc = await encryptGscToken(env.GSC_TOKEN_KEY!, 'r');
    db.sqlite.exec(`INSERT INTO gsc_oauth_tokens (account_id, refresh_token_enc, scopes, updated_at) VALUES ('acct1', '${enc}', 'x', 1)`);
    const fetcher = vi.fn(async (url: string) =>
      String(url).includes('oauth2') ? new Response(JSON.stringify({ access_token: 'a' }), { status: 200 }) : new Response('{}', { status: 200 })) as unknown as typeof fetch;
    const res = await readGscTotals(env, { accountId: 'acct1', projectId: 'p1', domain: 'example.com', now: NOW, fetcher });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('NO_DATA');
    expect((db.sqlite.prepare(`SELECT COUNT(*) AS n FROM mk_gsc_snapshots`).get() as { n: number }).n).toBe(0);
  });

  it('treats rate limits as try again later', async () => {
    const db = createSqliteD1();
    const env = envWith(db, { GSC_READ_ENABLED: 'true' });
    const enc = await encryptGscToken(env.GSC_TOKEN_KEY!, 'r');
    db.sqlite.exec(`INSERT INTO gsc_oauth_tokens (account_id, refresh_token_enc, scopes, updated_at) VALUES ('acct1', '${enc}', 'x', 1)`);
    for (const [status, body] of [[429, '{}'], [403, JSON.stringify({ error: { errors: [{ reason: 'rateLimitExceeded' }] } })]] as const) {
      const fetcher = vi.fn(async (url: string) =>
        String(url).includes('oauth2') ? new Response(JSON.stringify({ access_token: 'a' }), { status: 200 }) : new Response(body, { status })) as unknown as typeof fetch;
      const res = await readGscTotals(env, { accountId: 'acct1', projectId: 'p1', domain: 'example.com', now: NOW, fetcher });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.status).toBe(429);
    }
  });

  it('validates the sc-domain host and defaults a subdomain project to its registrable domain', () => {
    expect(gscSiteUrlFor('example.com', 'sc-domain:evil.com#.example.com').ok).toBe(false);
    expect(gscSiteUrlFor('example.com', 'sc-domain:evil.com/.example.com').ok).toBe(false);
    expect(gscSiteUrlFor('example.com', 'SC-DOMAIN:Example.COM')).toEqual({ ok: true, siteUrl: 'sc-domain:example.com' });
    expect(gscSiteUrlFor('shop.example.com')).toEqual({ ok: true, siteUrl: 'sc-domain:example.com' });
    expect(gscSiteUrlFor('shop.example.com.au')).toEqual({ ok: true, siteUrl: 'sc-domain:example.com.au' });
    expect(gscSiteUrlFor('shop.example.com', 'https://Shop.Example.com/').ok).toBe(true);
  });
});

describe('privacy for mk_gsc_snapshots', () => {
  it('exports and erases the rows of one account only', async () => {
    const db = createSqliteD1();
    for (const account of ['acct', 'other']) {
      db.sqlite.exec(`INSERT INTO mk_gsc_snapshots (id, account_id, project_id, site_url, start_date, end_date, measured_at, clicks, impressions, ctr, position, created_at)
        VALUES ('g-${account}', '${account}', 'p', 'sc-domain:a.com', '2026-11-01', '2026-11-28', 5, 1, 2, 0.5, 3, 5)`);
    }
    const env = { DB: db } as unknown as Env;
    const payload = (await collectExportPayload(env, 'acct')) as Record<string, any>;
    expect(payload.gscSearchSnapshots.map((r: any) => r.id)).toEqual(['g-acct']);
    await eraseAccountRows(env, 'acct');
    const left = db.sqlite.prepare(`SELECT account_id FROM mk_gsc_snapshots`).all() as Array<{ account_id: string }>;
    expect(left.map((r) => r.account_id)).toEqual(['other']);
  });
});
