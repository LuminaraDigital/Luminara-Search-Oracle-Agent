/**
 * Crew board and the Fixer publish step.
 * Off unless VISIBILITY_CREW_ENABLED is on. Approval is checked again here, so a pending item cannot publish.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { CREW_ROLES } from '../services/visibilityCrew/roles';
import { runFixerLoop, type PublishPlatform, type SitePublisher } from '../services/visibilityCrew/fixerLoop';
import { hostedBrowserConfigured, readHostedPage } from '../services/browserAction/hostedBrowser';
import { gscAdapter, gbpAdapter } from '../services/visibilityCrew/adapters';
import { flagEnabled } from './preprodFlags';
import { MAX_SMALL_BODY_BYTES, readBody, safePublicUrl } from './security';
import type { HostedIdentity } from './userTypes';
import { billingId, json } from './workerUtils';
import type { VisibilityWatchEnv } from './visibilityWatch';

export type VisibilityCrewEnv = VisibilityWatchEnv & {
  VISIBILITY_CREW_ENABLED?: string;
  LUMINARA_BROWSER_RUNS_ENABLED?: string;
  LUMINARA_BROWSER_API_KEY?: string;
  LUMINARA_BROWSER_API_URL?: string;
  GSC_OAUTH_ENABLED?: string;
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  GBP_OAUTH_CLIENT_ID?: string;
  GBP_OAUTH_CLIENT_SECRET?: string;
  GBP_OAUTH_REFRESH_TOKEN?: string;
};

function isPlatform(value: string): value is PublishPlatform {
  return value === 'wordpress' || value === 'webflow' || value === 'github_pr';
}

export function visibilityCrewEnabled(env: { VISIBILITY_CREW_ENABLED?: string }): boolean {
  return flagEnabled(env.VISIBILITY_CREW_ENABLED);
}

function newId(): string {
  return `vc_${crypto.randomUUID().replace(/-/g, '')}`;
}

function field(row: unknown, key: string): unknown {
  if (!row || typeof row !== 'object') return undefined;
  for (const [name, value] of Object.entries(row)) {
    if (name === key) return value;
  }
  return undefined;
}

async function logAction(db: D1Database, accountId: string, role: string, action: string, detail: string): Promise<void> {
  await db
    .prepare(`INSERT INTO visibility_crew_log (id, account_id, role, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(newId(), accountId, role, action, detail.slice(0, 480), Date.now())
    .run();
}

/** WordPress, Webflow and GitHub use the same fetch. A missing credential publishes nothing. */
export function fetchPublisher(fetcher: typeof fetch, creds: { endpoint?: string; token?: string; repo?: string }): SitePublisher {
  return {
    async publish(job) {
      if (!creds.token) return { ok: false, detail: 'No credential was provided, so nothing was sent.' };
      if (job.platform === 'wordpress') {
        const endpoint = safePublicUrl(creds.endpoint || '');
        if (!endpoint) return { ok: false, detail: 'WordPress endpoint is not a public https URL.' };
        const res = await fetcher(`${endpoint.origin}/wp-json/wp/v2/settings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Basic ${btoa(creds.token)}` },
          body: JSON.stringify({ luminara_aeo_schema: job.schemaJsonLd }),
        });
        return { ok: res.ok, detail: res.ok ? 'WordPress accepted the settings write.' : `WordPress answered ${res.status}.` };
      }
      if (job.platform === 'webflow') {
        const res = await fetcher('https://api.webflow.com/v2/sites/current/custom_code', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${creds.token}`, 'accept-version': '2.0.0' },
          body: JSON.stringify({ sourceCode: job.schemaJsonLd, displayName: job.title }),
        });
        return { ok: res.ok, detail: res.ok ? 'Webflow accepted the custom code request.' : `Webflow answered ${res.status}.` };
      }
      const repo = creds.repo || '';
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return { ok: false, detail: 'GitHub repo must look like owner/name.' };
      const res = await fetcher(`https://api.github.com/repos/${repo}/pulls`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${creds.token}`, accept: 'application/vnd.github+json' },
        body: JSON.stringify({ title: job.title, head: 'luminara-schema', base: 'main', body: job.schemaJsonLd }),
      });
      return { ok: res.ok, detail: res.ok ? 'GitHub accepted the pull request request.' : `GitHub answered ${res.status}.` };
    },
    async readBack(pageUrl: string) {
      const url = safePublicUrl(pageUrl);
      if (!url) return { body: '' };
      const res = await fetcher(url.toString());
      if (!res.ok) return { body: '' };
      return { body: await res.text() };
    },
  };
}

export async function handleVisibilityCrewRoute(
  request: Request,
  env: VisibilityCrewEnv,
  user: HostedIdentity,
  path: string,
  deps: { publisher?: SitePublisher } = {},
): Promise<Response> {
  if (!visibilityCrewEnabled(env)) return json({ ok: false, error: 'Not found' }, 404);
  if (!env.DB) return json({ ok: false, error: 'Database is not configured.', code: 'NO_DATABASE' }, 503);
  const accountId = billingId(user);
  if (path === '/visibility-board' && request.method === 'GET') return board(env, accountId);
  if (path === '/visibility-fixes/run' && request.method === 'POST') return runFix(request, env, accountId, deps.publisher);
  if (path === '/visibility-signals' && request.method === 'GET') return signals(env, new URL(request.url).searchParams.get('domain') || '');
  return json({ ok: false, error: 'Not found' }, 404);
}

async function board(env: VisibilityCrewEnv, accountId: string): Promise<Response> {
  const db = env.DB;
  if (!db) return json({ ok: false, error: 'Database is not configured.' }, 503);
  const pending = await db
    .prepare(`SELECT id, summary, status FROM visibility_approvals WHERE account_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 20`)
    .bind(accountId)
    .all();
  const log = await db
    .prepare(`SELECT role, action, detail, created_at FROM visibility_crew_log WHERE account_id = ? ORDER BY created_at DESC LIMIT 40`)
    .bind(accountId)
    .all();
  return json({ ok: true, roles: CREW_ROLES, pending: pending.results ?? [], log: log.results ?? [] });
}

async function signals(env: VisibilityCrewEnv, domain: string): Promise<Response> {
  const host = safePublicUrl(domain.startsWith('http') ? domain : `https://${domain}`);
  const name = host?.hostname || '';
  if (!name) return json({ ok: false, error: 'Domain is not a public site.', code: 'BAD_DOMAIN' }, 400);
  const gsc = await gscAdapter(env).read(name);
  const gbp = await gbpAdapter(env).read(name);
  return json({ ok: true, domain: name, signals: [gsc, gbp].map((row, i) => ({ id: i === 0 ? 'gsc' : 'gbp', ...row })) });
}

async function runFix(
  request: Request,
  env: VisibilityCrewEnv,
  accountId: string,
  publisher: SitePublisher | undefined,
): Promise<Response> {
  const db = env.DB;
  if (!db) return json({ ok: false, error: 'Database is not configured.' }, 503);
  const body = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  if (!body.value || typeof body.value !== 'object' || Array.isArray(body.value)) {
    return json({ ok: false, error: 'Expected a JSON object.', code: 'BAD_BODY' }, 400);
  }
  const raw = body.value as Record<string, unknown>;
  const approvalId = typeof raw.approvalId === 'string' ? raw.approvalId : '';
  const platform = typeof raw.platform === 'string' && isPlatform(raw.platform) ? raw.platform : null;
  const pageUrl = typeof raw.pageUrl === 'string' ? raw.pageUrl : '';
  const schemaJsonLd = typeof raw.schemaJsonLd === 'string' ? raw.schemaJsonLd.slice(0, 8000) : '';
  const title = typeof raw.title === 'string' ? raw.title.slice(0, 120) : 'Schema fix';
  if (!/^[\w-]{8,80}$/.test(approvalId) || !platform || !safePublicUrl(pageUrl) || schemaJsonLd.length < 8) {
    return json({ ok: false, error: 'approvalId, platform, pageUrl and schemaJsonLd are required.', code: 'BAD_BODY' }, 400);
  }
  const row = await db
    .prepare(`SELECT status FROM visibility_approvals WHERE id = ? AND account_id = ?`)
    .bind(approvalId, accountId)
    .first();
  const status = field(row, 'status');
  if (status !== 'pending' && status !== 'approved' && status !== 'rejected') {
    return json({ ok: false, error: 'Not found' }, 404);
  }
  const endpoint = typeof raw.endpoint === 'string' ? raw.endpoint : '';
  const token = typeof raw.token === 'string' ? raw.token : '';
  const repo = typeof raw.repo === 'string' ? raw.repo : '';
  const used = publisher ?? fetchPublisher(fetch, { endpoint, token, repo });
  let publishCalls = 0;
  let readSource: string | null = null;
  const guarded: SitePublisher = {
    async publish(job) {
      publishCalls += 1;
      return used.publish(job);
    },
    async readBack(url) {
      if (hostedBrowserConfigured(env)) {
        const page = await readHostedPage(env, url, fetch);
        readSource = page.verdict === 'measured' ? 'hosted_api' : page.verdict;
        if (page.verdict === 'measured') return { body: page.text };
        if (page.verdict !== 'unavailable') return { body: '' };
      }
      readSource = readSource || 'direct';
      return used.readBack(url);
    },
  };
  const result = await runFixerLoop({
    status,
    job: { platform, pageUrl, schemaJsonLd, title },
    publisher: guarded,
  });
  if (status !== 'approved' && publishCalls !== 0) {
    return json({ ok: false, error: 'Publish was attempted without approval.' }, 500);
  }
  await logAction(db, accountId, result.audit.role, result.audit.action, result.audit.detail);
  if (result.check) await logAction(db, accountId, result.check.role, result.check.action, result.check.detail);
  return json({
    ok: true,
    published: result.published,
    grade: result.grade,
    reason: result.reason,
    ...(readSource ? { readSource } : {}),
  });
}
