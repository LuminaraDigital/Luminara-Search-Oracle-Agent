/**
 * Opt-in daily idea brief at local 08:00, and a Monday review in the same hour.
 * Off unless CREW_SOCIAL_BRIEF_ENABLED is on. One row per account per local day.
 * Accounts with no saved voice and no Buffer token are skipped.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { identifiedForRequest } from './authMiddleware';
import { billingId, identify, json } from './workerUtils';
import { flagEnabled } from './preprodFlags';
import { CREW_SKILLS } from '../services/prompts/crew';

export type LocalSlot = { date: string; hour: number; weekday: string };

export type PulledMetrics = { impressions: number };

export function socialBriefEnabled(env: { CREW_SOCIAL_BRIEF_ENABLED?: string }): boolean {
  return flagEnabled(env.CREW_SOCIAL_BRIEF_ENABLED);
}

export function localSlot(nowMs: number, timeZone: string): LocalSlot | null {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      weekday: 'short',
    }).formatToParts(new Date(nowMs));
  } catch {
    return null;
  }
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const hour = Number(get('hour'));
  if (!Number.isInteger(hour)) return null;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: hour === 24 ? 0 : hour,
    weekday: get('weekday'),
  };
}

function skillTitle(slug: string): string {
  return CREW_SKILLS.find((skill) => skill.slug === slug)?.title ?? slug;
}

export function ideaBriefBody(): string {
  return `${skillTitle('post-ideas')}: not measured. No sourced items were pulled.`;
}

export function reviewBriefBody(metrics: PulledMetrics | null): string {
  if (!metrics) return `${skillTitle('weekly-post-review')}: not measured.`;
  return `${skillTitle('weekly-post-review')}: impressions ${metrics.impressions}.`;
}

type AccountRow = {
  account_id: string;
  voice_text: string | null;
  buffer_token_enc: string | null;
  time_zone: string;
  last_brief_on: string | null;
  last_review_on: string | null;
};

export async function runSocialBriefTick(
  env: Env,
  nowMs: number,
  pull: (row: AccountRow) => Promise<PulledMetrics | null> = async () => null,
): Promise<{ ideas: number; reviews: number }> {
  if (!socialBriefEnabled(env) || !env.DB) return { ideas: 0, reviews: 0 };
  const listed = await env.DB.prepare(
    `SELECT account_id, voice_text, buffer_token_enc, time_zone, last_brief_on, last_review_on
     FROM social_accounts WHERE brief_opt_in = 1`,
  ).all<AccountRow>();
  let ideas = 0;
  let reviews = 0;
  for (const row of listed.results ?? []) {
    const slot = localSlot(nowMs, row.time_zone || 'UTC');
    if (!slot || slot.hour !== 8) continue;
    if (!row.voice_text?.trim() && !row.buffer_token_enc) continue;
    if (row.last_brief_on !== slot.date) {
      await writeBrief(env, row.account_id, 'idea', slot.date, ideaBriefBody());
      ideas += 1;
    }
    if (slot.weekday === 'Mon' && row.last_review_on !== slot.date) {
      const metrics = await pull(row);
      await writeBrief(env, row.account_id, 'review', slot.date, reviewBriefBody(metrics));
      reviews += 1;
    }
  }
  return { ideas, reviews };
}

async function writeBrief(env: Env, accountId: string, kind: 'idea' | 'review', localOn: string, body: string): Promise<void> {
  const column = kind === 'idea' ? 'last_brief_on' : 'last_review_on';
  await env.DB!.prepare(
    `INSERT INTO social_briefs (id, account_id, kind, local_on, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), accountId, kind, localOn, body, Date.now()).run();
  await env.DB!.prepare(
    `UPDATE social_accounts SET ${column} = ?, updated_at = ? WHERE account_id = ?`,
  ).bind(localOn, Date.now(), accountId).run();
}

async function signedIn(request: Request, env: Env): Promise<HostedIdentity | Response> {
  const who = identifiedForRequest(request) ?? await identify(request, env);
  if (!who.user) return json({ ok: false, error: who.error || 'Sign in required.' }, 401);
  return who.user;
}

export async function handleSocialBriefRoute(request: Request, env: Env, path: string): Promise<Response | null> {
  if (path !== '/social/brief') return null;
  if (!socialBriefEnabled(env)) {
    if (request.method === 'GET') return json({ ok: true, enabled: false });
    return json({ ok: false, error: 'Social briefs are off.', code: 'OFF' }, 404);
  }
  const user = await signedIn(request, env);
  if (user instanceof Response) return user;
  const accountId = billingId(user);
  if (!env.DB) return json({ ok: false, error: 'Social brief storage is unavailable.', code: 'NO_STORAGE' }, 503);

  if (request.method === 'GET') {
    const row = await env.DB.prepare(
      `SELECT brief_opt_in, time_zone FROM social_accounts WHERE account_id = ?`,
    ).bind(accountId).first<{ brief_opt_in: number; time_zone: string }>();
    return json({ ok: true, enabled: true, optedIn: row?.brief_opt_in === 1, timeZone: row?.time_zone ?? 'UTC' });
  }

  if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed.' }, 405);
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const optedIn = body.enabled === true;
  const timeZone = typeof body.timeZone === 'string' && body.timeZone.trim() ? body.timeZone.trim() : 'UTC';
  if (optedIn && !localSlot(Date.now(), timeZone)) {
    return json({ ok: false, error: 'Send a time zone such as Australia/Sydney.', code: 'BAD_ZONE' }, 400);
  }
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO social_accounts (account_id, brief_opt_in, time_zone, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(account_id) DO UPDATE SET brief_opt_in = excluded.brief_opt_in, time_zone = excluded.time_zone, updated_at = excluded.updated_at`,
  ).bind(accountId, optedIn ? 1 : 0, timeZone, now).run();
  return json({ ok: true, optedIn, timeZone });
}
