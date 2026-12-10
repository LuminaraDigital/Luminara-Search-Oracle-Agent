/**
 * Search Console read client (MK-P). Server side only, read only.
 * Scope is webmasters.readonly (see gscOAuth.ts). One searchanalytics.query call per refresh returns the
 * property total for a date range, stored in mk_gsc_snapshots. Off unless GSC_READ_ENABLED is on.
 * Results are never sent to a model prompt.
 */
import type { Env } from './env';
import { decryptGscToken } from './gscOAuth';
import { flagEnabled } from './preprodFlags';
import { randomId } from '../services/projects/projectUtils';
import type { ProofGscReading } from '../services/reports/proofReport';

export const GSC_LAG_DAYS = 3;
export const GSC_WINDOW_DAYS = 28;
/** A refresh inside this window returns the stored row and calls Google zero times. */
export const GSC_CACHE_MS = 60 * 60 * 1000;
const DAY_MS = 86_400_000;

export function gscReadEnabled(env: { GSC_READ_ENABLED?: string }): boolean {
  return flagEnabled(env.GSC_READ_ENABLED);
}

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Last full day Google can have, and the 28 day window ending on it. */
export function gscWindow(now: number): { startDate: string; endDate: string } {
  const end = now - GSC_LAG_DAYS * DAY_MS;
  return { startDate: isoDay(end - (GSC_WINDOW_DAYS - 1) * DAY_MS), endDate: isoDay(end) };
}

function hostOf(domain: string): string {
  return domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
}

const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac']);
const HOST_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

/** Registrable domain, by a small rule (last two labels, three after co/com/org style second levels). Not the public suffix list. */
export function registrableDomain(host: string): string {
  const labels = host.split('.');
  if (labels.length <= 2) return host;
  const tld = labels[labels.length - 1] || '';
  const second = labels[labels.length - 2] || '';
  const keep = tld.length === 2 && SECOND_LEVEL.has(second) ? 3 : 2;
  return labels.slice(-keep).join('.');
}

/**
 * The property to query. Default is the registrable domain (a subdomain project usually has no sc-domain property of its own).
 * A supplied property must share the project's registrable domain. The stored value is normalized to lowercase.
 */
export function gscSiteUrlFor(domain: string, supplied?: string): { ok: true; siteUrl: string } | { ok: false; error: string } {
  const host = hostOf(domain);
  if (!host) return { ok: false, error: 'Project has no domain.' };
  const given = (supplied || '').trim();
  if (!given) return { ok: true, siteUrl: `sc-domain:${registrableDomain(host)}` };
  let givenHost = '';
  let normalized = '';
  if (given.toLowerCase().startsWith('sc-domain:')) {
    givenHost = given.slice('sc-domain:'.length).toLowerCase();
    if (!HOST_RE.test(givenHost)) return { ok: false, error: 'Property must be an https address or sc-domain.' };
    normalized = `sc-domain:${givenHost}`;
  } else {
    try {
      const url = new URL(given);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, error: 'Property must be an https address or sc-domain.' };
      givenHost = url.hostname.toLowerCase();
      normalized = `${url.protocol}//${givenHost}${url.port ? `:${url.port}` : ''}${url.pathname}`;
    } catch {
      return { ok: false, error: 'Property must be an https address or sc-domain.' };
    }
  }
  if (registrableDomain(givenHost.replace(/^www\./, '')) !== registrableDomain(host)) {
    return { ok: false, error: 'That property does not belong to this project domain.' };
  }
  return { ok: true, siteUrl: normalized };
}

export type GscReadResult =
  | { ok: true; reading: ProofGscReading; cached: boolean }
  | { ok: false; status: number; error: string; code?: string };

type Row = {
  id: string;
  site_url: string;
  start_date: string;
  end_date: string;
  measured_at: number;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
};

export function rowToReading(row: Row): ProofGscReading {
  return {
    rowId: row.id,
    siteUrl: row.site_url,
    startDate: row.start_date,
    endDate: row.end_date,
    measuredAt: row.measured_at,
    clicks: row.clicks,
    impressions: row.impressions,
    ctr: row.ctr,
    position: row.position,
  };
}

const COLUMNS = 'id, site_url, start_date, end_date, measured_at, clicks, impressions, ctr, position';

/**
 * The latest reading, then the newest earlier reading of the SAME property whose window ends before the latest starts.
 * Overlapping windows (refreshes on consecutive days) are never paired.
 */
export async function listGscReadings(env: Env, accountId: string, projectId: string): Promise<ProofGscReading[]> {
  if (!env.DB) return [];
  const latest = await env.DB.prepare(
    `SELECT ${COLUMNS} FROM mk_gsc_snapshots WHERE account_id = ? AND project_id = ?
     ORDER BY end_date DESC, measured_at DESC LIMIT 1`,
  ).bind(accountId, projectId).first<Row>();
  if (!latest) return [];
  const previous = await env.DB.prepare(
    `SELECT ${COLUMNS} FROM mk_gsc_snapshots
     WHERE account_id = ? AND project_id = ? AND site_url = ? AND end_date < ?
     ORDER BY end_date DESC, measured_at DESC LIMIT 1`,
  ).bind(accountId, projectId, latest.site_url, latest.start_date).first<Row>();
  return previous ? [rowToReading(latest), rowToReading(previous)] : [rowToReading(latest)];
}

async function accessToken(env: Env, accountId: string, fetcher: typeof fetch): Promise<{ ok: true; token: string } | { ok: false; status: number; error: string }> {
  if (!env.GOOGLE_OAUTH_CLIENT_ID?.trim() || !env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() || !env.GSC_TOKEN_KEY?.trim()) {
    return { ok: false, status: 503, error: 'Search Console read is not configured on this Worker.' };
  }
  const stored = await env.DB!.prepare(`SELECT refresh_token_enc FROM gsc_oauth_tokens WHERE account_id = ?`)
    .bind(accountId).first<{ refresh_token_enc: string }>();
  if (!stored) return { ok: false, status: 409, error: 'Connect Search Console first.' };
  const refresh = await decryptGscToken(env.GSC_TOKEN_KEY.trim(), stored.refresh_token_enc);
  if (!refresh) return { ok: false, status: 409, error: 'The stored Search Console connection cannot be read. Connect again.' };
  try {
    const res = await fetcher('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refresh,
        client_id: env.GOOGLE_OAUTH_CLIENT_ID.trim(),
        client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET.trim(),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { access_token?: unknown };
    if (!res.ok || typeof data.access_token !== 'string' || !data.access_token) {
      return { ok: false, status: 502, error: 'Google did not accept the stored Search Console connection. Connect again.' };
    }
    return { ok: true, token: data.access_token };
  } catch {
    return { ok: false, status: 502, error: 'Could not reach Google.' };
  }
}

type QueryRow = { clicks?: unknown; impressions?: unknown; ctr?: unknown; position?: unknown };

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Fetch (or reuse) the 28 day total for a project's property and store it.
 * No dimensions are requested, so Google returns one aggregate row. An empty answer means no data: nothing is
 * stored (never a zero reading) and the result is NO_DATA. Any other bad answer also stores nothing.
 */
export async function readGscTotals(
  env: Env,
  args: { accountId: string; projectId: string; domain: string; siteUrl?: string; now?: number; fetcher?: typeof fetch },
): Promise<GscReadResult> {
  if (!gscReadEnabled(env)) return { ok: false, status: 404, error: 'Search Console read is off.' };
  if (!env.DB) return { ok: false, status: 503, error: 'Database unavailable' };
  const now = args.now ?? Date.now();
  const fetcher = args.fetcher ?? fetch;
  const site = gscSiteUrlFor(args.domain, args.siteUrl);
  if (!site.ok) return { ok: false, status: 400, error: site.error };
  const { startDate, endDate } = gscWindow(now);

  const fresh = await env.DB.prepare(
    `SELECT ${COLUMNS} FROM mk_gsc_snapshots
     WHERE account_id = ? AND project_id = ? AND site_url = ? AND measured_at >= ?
     ORDER BY measured_at DESC LIMIT 1`,
  ).bind(args.accountId, args.projectId, site.siteUrl, now - GSC_CACHE_MS).first<Row>();
  if (fresh) return { ok: true, reading: rowToReading(fresh), cached: true };

  const auth = await accessToken(env, args.accountId, fetcher);
  if (!auth.ok) return auth;
  let rows: QueryRow[];
  try {
    const res = await fetcher(
      `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site.siteUrl)}/searchAnalytics/query`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${auth.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ startDate, endDate, dataState: 'final' }),
      },
    );
    if (res.status === 429) return { ok: false, status: 429, error: 'Google is rate limiting Search Console reads. Try again later.' };
    if (res.status === 403 || res.status === 404) {
      const detail = (await res.json().catch(() => null)) as { error?: { errors?: Array<{ reason?: string }>; status?: string } } | null;
      const reasons = (detail?.error?.errors || []).map((item) => item.reason || '');
      if (reasons.some((reason) => /ratelimit|quotaexceeded/i.test(reason)) || detail?.error?.status === 'RESOURCE_EXHAUSTED') {
        return { ok: false, status: 429, error: 'Google is rate limiting Search Console reads. Try again later.' };
      }
      return { ok: false, status: 409, error: 'Google says this account has no access to that Search Console property. Pick a property you own.' };
    }
    if (!res.ok) return { ok: false, status: 502, error: 'Search Console did not answer.' };
    const data = (await res.json().catch(() => null)) as { rows?: unknown } | null;
    if (!data || (data.rows !== undefined && !Array.isArray(data.rows))) {
      return { ok: false, status: 502, error: 'Search Console sent an answer we could not read.' };
    }
    rows = (data.rows as QueryRow[] | undefined) ?? [];
  } catch {
    return { ok: false, status: 502, error: 'Could not reach Google.' };
  }
  const total = rows[0];
  if (!total) {
    return { ok: false, status: 409, code: 'NO_DATA', error: 'Search Console has no data for this property and period yet.' };
  }
  const clicks = num(total.clicks);
  const impressions = num(total.impressions);
  const ctr = num(total.ctr);
  const position = num(total.position);
  if (clicks === null || impressions === null || ctr === null || position === null || ctr > 1) {
    return { ok: false, status: 502, error: 'Search Console sent an answer we could not read.' };
  }
  const id = randomId('gsc');
  await env.DB.prepare(
    `INSERT INTO mk_gsc_snapshots
       (id, account_id, project_id, site_url, start_date, end_date, measured_at, clicks, impressions, ctr, position, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(account_id, project_id, site_url, start_date, end_date) DO UPDATE SET
       measured_at = excluded.measured_at, clicks = excluded.clicks, impressions = excluded.impressions,
       ctr = excluded.ctr, position = excluded.position`,
  ).bind(id, args.accountId, args.projectId, site.siteUrl, startDate, endDate, now, Math.round(clicks), Math.round(impressions), ctr, position, now).run();
  const saved = await env.DB.prepare(
    `SELECT ${COLUMNS} FROM mk_gsc_snapshots
     WHERE account_id = ? AND project_id = ? AND site_url = ? AND start_date = ? AND end_date = ?`,
  ).bind(args.accountId, args.projectId, site.siteUrl, startDate, endDate).first<Row>();
  if (!saved) return { ok: false, status: 500, error: 'Could not store the Search Console reading.' };
  return { ok: true, reading: rowToReading(saved), cached: false };
}
