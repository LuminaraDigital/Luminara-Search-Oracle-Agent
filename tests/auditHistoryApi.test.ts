import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmpiricalEvidenceDrawer } from '../components/audit/EmpiricalEvidenceDrawer';
import { GuestScoutSummaryPanel } from '../components/audit/GuestScoutSummaryPanel';
import { ReportDisplay } from '../components/audit/ReportDisplay';
import { restoreSavedAudit } from '../services/audit/savedAuditView';
import { handleAuditHistoryRoute } from '../worker/auditHistoryRoute';
import { eraseAccountRows } from '../worker/privacyService';
import { createProject } from '../worker/projectService';
import type { Env } from '../worker/env';
import { createSqliteD1 } from './helpers/sqliteD1';

const botToken = '123456:AUDIT_HISTORY_TEST';
const ORIGIN = 'https://luminarasuite.com';

function initDataFor(userId: number): string {
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: userId, first_name: 'Owner' }),
  };
  const dcs = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const p = new URLSearchParams(fields);
  p.set('hash', createHmac('sha256', secret).update(dcs).digest('hex'));
  return p.toString();
}

function makeEnv(): Env {
  return {
    ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
    DB: createSqliteD1(),
    WEBAPP_URL: `${ORIGIN}/`,
    ALLOWED_ORIGINS: ORIGIN,
    BOT_TOKEN: botToken,
  } as Env;
}

const luminaraSavedView = {
  domain: 'luminara.digital',
  brand: 'Luminara',
  verdict: 'The brand is mentioned in 7 of 9 web results.',
  verdictMarkdown: 'The brand is mentioned in 7 of 9 web results.',
  evidenceUsed: 'Pages with text or schema: 1. Found 9 web results.',
  topFix: 'Add Organization schema.',
  nextStep: 'Save the strategy to a project if you want it kept.',
  badges: [
    { label: 'Citation rate', status: 'measured', value: 'mentioned in 7 of 9 web results' },
    { label: 'Page health', status: 'measured', value: '3 of 4 checks passed, 1 failed' },
  ],
  crawlerChecks: [
    { id: 'llms_txt', label: 'AI guide file', status: 'pass', detail: 'Present.' },
    { id: 'llms_structure', label: 'AI guide file shape', status: 'pass', detail: 'Headings found.' },
    { id: 'ai_bot_directives', label: 'Crawler access', status: 'pass', detail: 'Bots allowed.' },
    { id: 'cite_paths', label: 'Pages crawlers can open', status: 'pass', detail: 'Home is open.' },
    { id: 'ai_txt', label: 'Optional AI notes file', status: 'pass', detail: 'Present.' },
  ],
  failed: [],
  failureCodes: [],
  evidenceEmpty: false,
  degraded: false,
  measurementStatus: 'measured',
  healthSite: false,
  sources: [{ uri: 'https://luminara.digital/', title: 'Home' }],
  findings: [{
    id: 'fix-schema',
    title: 'Add Organization schema.',
    description: 'The home page has no Organization schema.',
    severity: 'high',
    status: 'open',
  }],
  mentions: { mentioned: 7, total: 9 },
};

function entry(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    domain: 'https://www.Acme.example/pricing',
    focus: 'AEO',
    measuredAt: 1_760_000_000_000,
    healthScore: 72,
    citationRatePercent: null,
    schemaGapCount: 2,
    topCompetitor: null,
    competitorsMentioned: ['Rival'],
    title: 'AEO audit · acme.example',
    summary: 'Organization schema is missing on the home page.',
    reportExcerpt: '# Report\n\nHealth Score: 72/100',
    clientId: null,
    tags: ['aeo', 'acme.example'],
    ...overrides,
  };
}

async function call(env: Env, userId: number | null, method: string, query = '', body?: unknown) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (userId !== null) headers['x-telegram-init-data'] = initDataFor(userId);
  const res = await handleAuditHistoryRoute(
    new Request(`${ORIGIN}/api/audits/history${query}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
  return { status: res.status, body: (await res.json()) as any };
}

describe('audit history API (D1)', () => {
  it('refuses callers who are not signed in', async () => {
    const env = makeEnv();
    expect((await call(env, null, 'GET')).status).toBe(401);
    expect((await call(env, null, 'PUT', '', { entry: entry('audit-1') })).status).toBe(401);
  });

  it('upserts by id, keeps the first measuredAt, and lists newest first', async () => {
    const env = makeEnv();
    const first = await call(env, 42, 'PUT', '', { entry: entry('audit-1') });
    expect(first.status).toBe(200);
    expect(first.body.entry.domain).toBe('acme.example');

    await call(env, 42, 'PUT', '', { entry: entry('audit-2', { measuredAt: 1_760_000_100_000 }) });
    const resave = await call(env, 42, 'PUT', '', {
      entry: entry('audit-1', { measuredAt: 1_760_000_900_000, summary: 'Updated summary' }),
    });
    expect(resave.body.entry.measuredAt).toBe(1_760_000_000_000);
    expect(resave.body.entry.summary).toBe('Updated summary');

    const list = await call(env, 42, 'GET');
    expect(list.status).toBe(200);
    expect(list.body.entries.map((e: { id: string }) => e.id)).toEqual(['audit-2', 'audit-1']);
    expect(list.body.entries[1].reportExcerpt).toContain('Health Score: 72/100');

    const limited = await call(env, 42, 'GET', '?limit=1');
    expect(limited.body.entries).toHaveLength(1);
    const byDomain = await call(env, 42, 'GET', '?domain=other.example');
    expect(byDomain.body.entries).toHaveLength(0);
  });

  it('keeps each account to its own rows, even for the same audit id', async () => {
    const env = makeEnv();
    await call(env, 42, 'PUT', '', { entry: entry('audit-1') });
    await call(env, 77, 'PUT', '', { entry: entry('audit-1', { summary: 'Second account' }) });
    const mine = await call(env, 42, 'GET');
    const theirs = await call(env, 77, 'GET');
    expect(mine.body.entries).toHaveLength(1);
    expect(mine.body.entries[0].summary).toBe('Organization schema is missing on the home page.');
    expect(theirs.body.entries[0].summary).toBe('Second account');
  });

  it('rejects bad entries and does not store keys the client made up', async () => {
    const env = makeEnv();
    expect((await call(env, 42, 'PUT', '', {})).status).toBe(400);
    expect((await call(env, 42, 'PUT', '', { entry: entry('bad id with spaces') })).status).toBe(400);
    expect((await call(env, 42, 'PUT', '', { entry: entry('audit-1', { domain: '' }) })).status).toBe(400);
    expect((await call(env, 42, 'PUT', '', { entry: entry('audit-1', { measuredAt: 'today' }) })).status).toBe(400);
    expect((await call(env, 42, 'PUT', '', { entry: entry('audit-1', { reportExcerpt: 'x'.repeat(80_001) }) })).status).toBe(400);

    const saved = await call(env, 42, 'PUT', '', { entry: entry('audit-1', { injected: '<script>' }) });
    expect(saved.status).toBe(200);
    expect(saved.body.entry).not.toHaveProperty('injected');
  });

  it('rejects scores outside 0 to 100 and schema gap counts that are not a whole number from 0 to 500', async () => {
    const env = makeEnv();
    const health = await call(env, 42, 'PUT', '', { entry: entry('audit-1', { healthScore: 140 }) });
    expect(health.status).toBe(400);
    expect(health.body.error).toBe('entry.healthScore must be a number from 0 to 100, or null');
    const rate = await call(env, 42, 'PUT', '', { entry: entry('audit-1', { citationRatePercent: -1 }) });
    expect(rate.status).toBe(400);
    expect(rate.body.error).toBe('entry.citationRatePercent must be a number from 0 to 100, or null');
    const gaps = await call(env, 42, 'PUT', '', { entry: entry('audit-1', { schemaGapCount: 2.5 }) });
    expect(gaps.status).toBe(400);
    expect(gaps.body.error).toBe('entry.schemaGapCount must be a whole number from 0 to 500, or null');
    const kept = await call(env, 42, 'GET');
    expect(kept.body.entries).toEqual([]);
    const edges = await call(env, 42, 'PUT', '', { entry: entry('audit-edges', { healthScore: 0, citationRatePercent: 100, schemaGapCount: 500 }) });
    expect(edges.status).toBe(200);
    expect(edges.body.entry.healthScore).toBe(0);
    expect(edges.body.entry.citationRatePercent).toBe(100);
    expect(edges.body.entry.schemaGapCount).toBe(500);
  });

  it('returns the saved scout after a reload of the same audit', async () => {
    const env = makeEnv();
    const put = await call(env, 42, 'PUT', '', { entry: entry('audit-1795933688830-1', { savedView: luminaraSavedView }) });
    expect(put.status).toBe(200);
    expect(put.body.entry.savedView).toEqual(luminaraSavedView);
    const list = await call(env, 42, 'GET');
    expect(list.body.entries[0].savedView).toEqual(luminaraSavedView);
    expect(list.body.entries[0].reportExcerpt).toContain('Health Score: 72/100');
  });

  it('returns 200 when the follow-up snapshot throws after the audit row is stored', async () => {
    const env = makeEnv();
    const first = await call(env, 42, 'PUT', '', { entry: entry('audit-1') });
    expect(first.status).toBe(200);
    const accountId = (await env.DB!.prepare(`SELECT account_id FROM audit_history`).first<{ account_id: string }>())!.account_id;
    const owned = await createProject(env, accountId, { domain: 'acme.example' });
    expect(owned.ok).toBe(true);
    const db = env.DB!;
    const prepare = db.prepare.bind(db);
    let threw = false;
    db.prepare = (sql: string) => {
      if (/INSERT INTO project_measurement_snapshots/i.test(sql)) {
        threw = true;
        throw new Error('snapshot write failed');
      }
      return prepare(sql);
    };
    const again = await call(env, 42, 'PUT', '', { entry: entry('audit-2', { measuredAt: 1_760_000_100_000 }) });
    expect(threw).toBe(true);
    expect(again.status).toBe(200);
    expect(again.body.entry.id).toBe('audit-2');
    const list = await call(env, 42, 'GET');
    expect(list.body.entries.map((row: { id: string }) => row.id)).toEqual(['audit-2', 'audit-1']);
  });

  it('keeps the newest 500 rows per account', async () => {
    const env = makeEnv();
    await call(env, 42, 'PUT', '', { entry: entry('audit-seed') });
    const accountId = (await env.DB!.prepare(`SELECT account_id FROM audit_history`).first<{ account_id: string }>())!.account_id;
    for (let i = 0; i < 500; i += 1) {
      await env.DB!.prepare(
        `INSERT INTO audit_history (account_id, id, domain, measured_at, entry_json, updated_at) VALUES (?, ?, 'acme.example', ?, '{}', 0)`,
      ).bind(accountId, `bulk-${i}`, 1_800_000_000_000 + i).run();
    }
    await call(env, 42, 'PUT', '', { entry: entry('audit-new', { measuredAt: 1_900_000_000_000 }) });
    const rows = await env.DB!.prepare(`SELECT id FROM audit_history WHERE account_id = ?`).bind(accountId).all<{ id: string }>();
    const ids = (rows.results || []).map((r) => r.id);
    expect(ids).toHaveLength(500);
    expect(ids).toContain('audit-new');
    expect(ids).not.toContain('audit-seed');
    expect(ids).not.toContain('bulk-0');
  });

  it('is deleted with the account', async () => {
    const env = makeEnv();
    await call(env, 42, 'PUT', '', { entry: entry('audit-1') });
    const before = await env.DB!.prepare(`SELECT COUNT(*) AS n FROM audit_history`).first<{ n: number }>();
    expect(before?.n).toBe(1);
    const accountId = (await env.DB!.prepare(`SELECT account_id FROM audit_history`).first<{ account_id: string }>())!.account_id;
    await eraseAccountRows(env, accountId);
    const after = await env.DB!.prepare(`SELECT COUNT(*) AS n FROM audit_history`).first<{ n: number }>();
    expect(after?.n).toBe(0);
  });
});

// Client: the browser list loads from the API first and uploads browser-only entries.
const routeEnv = { current: makeEnv() };
const signedIn = { current: true };
const workspaceOwner: { current: string | undefined } = { current: undefined };
const historyTransport: {
  current: ((url: string, init?: RequestInit) => Promise<Response>) | null;
} = { current: null };

vi.mock('../services/apiClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/apiClient')>();
  return {
    ...actual,
    apiBase: () => ORIGIN,
    accountKnownSignedIn: () => signedIn.current,
    workerFetchWithAuthRetry: async (url: string, init: RequestInit = {}) => {
      if (historyTransport.current) return historyTransport.current(url, init);
      const headers = new Headers(init.headers || {});
      headers.set('x-telegram-init-data', initDataFor(42));
      return handleAuditHistoryRoute(new Request(url, { ...init, headers }), routeEnv.current);
    },
  };
});

vi.mock('../services/sync/workspaceSyncService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/sync/workspaceSyncService')>();
  return {
    ...actual,
    workspaceHistoryReady: () => true,
    workspaceAccountId: () => workspaceOwner.current,
    flushWorkspacePush: async () => {},
    noteWorkspaceDirty: () => {},
  };
});

const { auditHistoryService, pushAuditToServer } = await import('../services/audit/auditHistoryService');

describe('audit history client (API first)', () => {
  beforeEach(async () => {
    routeEnv.current = makeEnv();
    signedIn.current = true;
    auditHistoryService.clear();
    // The account id the API reports for Telegram user 42, so the browser copy can be marked as its own.
    workspaceOwner.current = (await call(routeEnv.current, 42, 'GET')).body.accountId;
  });
  afterEach(() => {
    historyTransport.current = null;
    auditHistoryService.clear();
  });

  it('saves a new audit to the account history', async () => {
    const saved = auditHistoryService.record({ domain: 'acme.example', focus: 'AEO', reportText: 'Health Score: 64/100' });
    await vi.waitFor(async () => {
      const list = await call(routeEnv.current, 42, 'GET');
      expect(list.body.entries.map((e: { id: string }) => e.id)).toEqual([saved.id]);
    });
  });

  it('loads reports saved on another device into this browser', async () => {
    await call(routeEnv.current, 42, 'PUT', '', { entry: entry('audit-remote') });
    expect(auditHistoryService.list()).toHaveLength(0);
    const result = await auditHistoryService.syncFromServer(8);
    expect(result.ok).toBe(true);
    expect(auditHistoryService.list().map((e) => e.id)).toEqual(['audit-remote']);
    expect(auditHistoryService.get('audit-remote')?.reportExcerpt).toContain('Health Score: 72/100');
  });

  it('uploads browser-only reports it finds while loading', async () => {
    signedIn.current = false;
    const local = auditHistoryService.record({ domain: 'acme.example', focus: 'SEO', reportText: 'Health Score: 50/100' });
    signedIn.current = true;
    const result = await auditHistoryService.syncFromServer(8);
    expect(result.ok).toBe(true);
    await vi.waitFor(async () => {
      const list = await call(routeEnv.current, 42, 'GET');
      expect(list.body.entries.map((e: { id: string }) => e.id)).toContain(local.id);
    });
  });

  it('does not upload a browser copy that belongs to another account, and replaces it', async () => {
    signedIn.current = false;
    const other = auditHistoryService.record({ domain: 'previous.example', focus: 'SEO', reportText: 'Health Score: 40/100' });
    signedIn.current = true;
    workspaceOwner.current = 'acct_someone_else';
    await call(routeEnv.current, 42, 'PUT', '', { entry: entry('audit-remote') });
    const result = await auditHistoryService.syncFromServer(8);
    expect(result.ok).toBe(true);
    expect(auditHistoryService.list().map((e) => e.id)).toEqual(['audit-remote']);
    await new Promise((done) => setTimeout(done, 20));
    const list = await call(routeEnv.current, 42, 'GET');
    expect(list.body.entries.map((e: { id: string }) => e.id)).not.toContain(other.id);
  });

  it('does not adopt a guest copy into the account', async () => {
    signedIn.current = false;
    const guest = auditHistoryService.record({ domain: 'guest.example', focus: 'SEO', reportText: 'Health Score: 40/100' });
    signedIn.current = true;
    workspaceOwner.current = undefined;
    await auditHistoryService.syncFromServer(8);
    await new Promise((done) => setTimeout(done, 20));
    const list = await call(routeEnv.current, 42, 'GET');
    expect(list.body.entries.map((e: { id: string }) => e.id)).not.toContain(guest.id);
    expect(auditHistoryService.get(guest.id)).not.toBeNull();
  });

  it('does not resend browser reports older than a full server page', async () => {
    signedIn.current = false;
    const old = auditHistoryService.record({ domain: 'acme.example', focus: 'SEO', reportText: 'x', measuredAt: 1_000 });
    signedIn.current = true;
    await call(routeEnv.current, 42, 'PUT', '', { entry: entry('audit-newer') });
    await auditHistoryService.syncFromServer(1);
    await new Promise((done) => setTimeout(done, 20));
    const list = await call(routeEnv.current, 42, 'GET');
    expect(list.body.entries.map((e: { id: string }) => e.id)).not.toContain(old.id);
  });

  it('reports a failed load and keeps the browser copy', async () => {
    routeEnv.current = { ...makeEnv(), DB: undefined } as Env;
    signedIn.current = false;
    auditHistoryService.record({ domain: 'acme.example', focus: 'SEO', reportText: 'Health Score: 50/100' });
    signedIn.current = true;
    const result = await auditHistoryService.syncFromServer(8);
    expect(result.ok).toBe(false);
    expect(auditHistoryService.list()).toHaveLength(1);
  });

  it('does not call the API for guests', async () => {
    signedIn.current = false;
    expect(await pushAuditToServer(entry('audit-1') as never)).toEqual({ ok: false, skipped: true });
    const result = await auditHistoryService.syncFromServer(8);
    expect(result.ok).toBe(false);
  });

  it('retries one Cloudflare HTML 403 and stores the scout when the next try works', async () => {
    let calls = 0;
    historyTransport.current = async (url, init) => {
      calls += 1;
      if (calls === 1) {
        return new Response('<!DOCTYPE html><html>blocked</html>', {
          status: 403,
          headers: { 'content-type': 'text/html' },
        });
      }
      const headers = new Headers(init?.headers || {});
      headers.set('x-telegram-init-data', initDataFor(42));
      return handleAuditHistoryRoute(new Request(url, { ...init, headers }), routeEnv.current);
    };
    auditHistoryService.record({
      id: 'audit-retry',
      domain: 'luminara.digital',
      focus: 'AEO',
      reportText: 'The brand is mentioned in 7 of 9 web results.',
      savedView: luminaraSavedView,
    } as Parameters<typeof auditHistoryService.record>[0]);
    await vi.waitFor(async () => {
      const list = await call(routeEnv.current, 42, 'GET');
      expect(list.body.entries.map((row: { id: string }) => row.id)).toEqual(['audit-retry']);
    });
    expect(calls).toBe(2);
    expect((await call(routeEnv.current, 42, 'GET')).body.entries[0].savedView).toEqual(luminaraSavedView);
  });

  it('does not retry a rejected score and says what was wrong', async () => {
    let calls = 0;
    historyTransport.current = async (url, init) => {
      calls += 1;
      const headers = new Headers(init?.headers || {});
      headers.set('x-telegram-init-data', initDataFor(42));
      return handleAuditHistoryRoute(new Request(url, { ...init, headers }), routeEnv.current);
    };
    const result = await pushAuditToServer({ ...entry('audit-bad'), healthScore: 140 } as never);
    expect(calls).toBe(1);
    expect(result).toEqual({
      ok: false,
      error: 'entry.healthScore must be a number from 0 to 100, or null. This report is still in this browser.',
    });
  });

  it('saves the scout, clears this browser, and reloads the same scout', async () => {
    const saved = auditHistoryService.record({
      id: 'audit-1795933688830-1',
      domain: 'luminara.digital',
      focus: 'AEO',
      reportText: 'The brand is mentioned in 7 of 9 web results. 3 of 4 checks passed.',
      measuredAt: 1_795_933_688_830,
      healthScore: 72,
      savedView: luminaraSavedView,
    } as Parameters<typeof auditHistoryService.record>[0]);
    await vi.waitFor(async () => {
      const list = await call(routeEnv.current, 42, 'GET');
      expect(list.body.entries[0]?.savedView).toEqual(luminaraSavedView);
    });
    auditHistoryService.clear();
    expect(auditHistoryService.get(saved.id)).toBeNull();
    const reloaded = await auditHistoryService.syncFromServer(8);
    expect(reloaded.ok).toBe(true);
    const loaded = auditHistoryService.get(saved.id);
    expect(loaded?.savedView).toEqual(luminaraSavedView);
    expect(loaded?.reportExcerpt).toContain('3 of 4 checks passed');
    const restored = restoreSavedAudit(loaded!);
    expect(restored.scout?.badges).toEqual(luminaraSavedView.badges);
    expect(restored.scout?.crawlerChecks.filter((check) => check.status === 'pass')).toHaveLength(5);
    expect(restored.scout?.evidenceUsed).toBe('Pages with text or schema: 1. Found 9 web results.');
    expect(restored.scout?.topFix).toBe('Add Organization schema.');
    expect(restored.findings.map((finding) => finding.title)).toEqual(['Add Organization schema.']);
    expect(restored.findings[0]).not.toHaveProperty('category');
    expect(restored.report).not.toHaveProperty('empiricalSummary');
    expect(restored.scout?.badges[0]?.value).toBe('mentioned in 7 of 9 web results');
    expect(restored.report.text).toContain('3 of 4 checks passed');
    const html = renderToStaticMarkup(createElement(GuestScoutSummaryPanel, {
      summary: restored.scout!,
      auditFindings: restored.findings,
    }));
    expect(html).toContain('mentioned in 7 of 9 web results');
    expect(html).toContain('3 of 4 checks passed, 1 failed');
    expect(html).toContain('AI guide file');
    expect(html).toContain('Add Organization schema.');
    const view = readFileSync(new URL('../components/audit/InstantAuditView.tsx', import.meta.url), 'utf8');
    expect(view).toContain('const restored = restoreSavedAudit(entry)');
    expect(view).toContain('setScoutSummary(restored.scout)');
  });

  it('keeps a schema finding as schema and never renders 0 of 0', async () => {
    const env = makeEnv();
    const savedView = {
      ...luminaraSavedView,
      findings: [
        { ...luminaraSavedView.findings[0], category: 'schema' },
        { ...luminaraSavedView.findings[0], id: 'fix-other', title: 'Rewrite the intro.', category: 'not_a_category' },
      ],
    };
    const put = await call(env, 42, 'PUT', '', {
      entry: entry('audit-schema', { savedView, citationRatePercent: 70 }),
    });
    expect(put.status).toBe(200);
    expect(put.body.entry.savedView.findings[0].category).toBe('schema');
    expect(put.body.entry.savedView.findings[1]).not.toHaveProperty('category');
    const restored = restoreSavedAudit({ ...put.body.entry, citationRatePercent: 70 });
    expect(restored.findings[0]?.category).toBe('schema');
    expect(restored.findings[1]).not.toHaveProperty('category');
    expect(restored.scout?.badges.map((badge) => badge.value)).toContain('mentioned in 7 of 9 web results');
    const attached = Object.getOwnPropertyDescriptor(restored.report, 'empiricalSummary')?.value;
    const reportHtml = renderToStaticMarkup(createElement(ReportDisplay, {
      markdownText: restored.report.text,
      sources: restored.report.sources,
      healthSite: restored.report.healthSite,
      targetDomain: restored.domain,
      empiricalSummary: attached,
    }));
    const drawerHtml = attached
      ? renderToStaticMarkup(createElement(EmpiricalEvidenceDrawer, {
        isOpen: true,
        onClose: () => {},
        summary: attached,
      }))
      : '';
    expect(`${reportHtml}${drawerHtml}`).not.toContain('0 of 0');
    expect(`${reportHtml}${drawerHtml}`).not.toContain('Probed across 0');
  });
});
