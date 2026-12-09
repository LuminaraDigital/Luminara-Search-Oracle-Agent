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

/** The property to query. A supplied property must belong to the project's own domain. */
export function gscSiteUrlFor(domain: string, supplied?: string): { ok: true; siteUrl: string } | { ok: false; error: string } {
  const host = hostOf(domain);
  if (!host) return { ok: false, error: 'Project has no domain.' };
  const given = (supplied || '').trim();
  if (!given) return { ok: true, siteUrl: `sc-domain:${host}` };
  let givenHost = '';
  if (given.startsWith('sc-domain:')) givenHost = given.slice('sc-domain:'.length).toLowerCase();
  else {
    try {
      const url = new URL(given);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, error: 'Property must be an https address or sc-domain.' };
      givenHost = url.hostname.toLowerCase();
    } catch {
      return { ok: false, error: 'Property must be an https address or sc-domain.' };
    }
  }
  const bare = givenHost.replace(/^www\./, '');
  if (bare !== host && !bare.endsWith(`.${host}`)) return { ok: false, error: 'That property does not belong to this project domain.' };
  return { ok: true, siteUrl: given };
}

export type GscReadResult =
  | { ok: true; reading: ProofGscReading; cached: boolean }
  | { ok: false; status: number; error: string };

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

export async function listGscReadings(env: Env, accountId: string, projectId: string, limit = 2): Promise<ProofGscReading[]> {
  if (!env.DB) return [];
  const res = await env.DB.prepare(
    `SELECT ${COLUMNS} FROM mk_gsc_snapshots WHERE account_id = ? AND project_id = ?
     ORDER BY end_date DESC, measured_at DESC LIMIT ?`,
  ).bind(accountId, projectId, limit).all<Row>();
  return (res.results || []).map(rowToReading);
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
 * No dimensions are requested, so Google returns one aggregate row. Zero rows means no data, stored as zeros
 * only when Google answered with 200 and an empty list; any other answer stores nothing.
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
    if (res.status === 403 || res.status === 404) {
      return { ok: false, status: 409, error: 'Google says this account has no access to that Search Console property.' };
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
  const clicks = total ? num(total.clicks) : 0;
  const impressions = total ? num(total.impressions) : 0;
  const ctr = total ? num(total.ctr) : 0;
  const position = total ? num(total.position) : 0;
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
