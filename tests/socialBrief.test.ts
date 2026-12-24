import { describe, expect, it } from 'vitest';
import type { Env } from '../worker/env';
import { HOURLY_CRON, jobsForCron } from '../worker/scheduledJobs';
import {
  handleSocialBriefRoute,
  ideaBriefBody,
  localSlot,
  reviewBriefBody,
  runSocialBriefTick,
} from '../worker/socialBrief';
import { createSqliteD1 } from './helpers/sqliteD1';

const UTC_EIGHT = Date.UTC(2026, 11, 9, 8, 0, 0);
const UTC_MONDAY = Date.UTC(2026, 11, 14, 8, 0, 0);

function makeEnv(flag = 'true'): Env {
  return { DB: createSqliteD1(), CREW_SOCIAL_BRIEF_ENABLED: flag } as unknown as Env;
}

async function seed(env: Env, accountId: string, opts: { voice?: string | null; token?: string | null; opted?: number; zone?: string } = {}): Promise<void> {
  await env.DB!.prepare(
    `INSERT INTO social_accounts (account_id, voice_text, buffer_token_enc, brief_opt_in, time_zone, updated_at)
     VALUES (?, ?, ?, ?, ?, 1)`,
  ).bind(accountId, opts.voice ?? null, opts.token ?? null, opts.opted ?? 1, opts.zone ?? 'UTC').run();
}

describe('social brief schedule', () => {
  it('reads 08:00 in the account time zone', () => {
    expect(localSlot(UTC_EIGHT, 'UTC')).toEqual({ date: '2026-12-09', hour: 8, weekday: 'Wed' });
    expect(localSlot(UTC_EIGHT, 'Not/AZone')).toBeNull();
    expect(jobsForCron(HOURLY_CRON)).toEqual(['social_brief', 'crew_routines']);
  });

  it('writes one idea brief at local 08:00 and skips the next fire that day', async () => {
    const env = makeEnv();
    await seed(env, 'acct', { voice: 'warm and short' });
    expect(await runSocialBriefTick(env, UTC_EIGHT)).toEqual({ ideas: 1, reviews: 0 });
    expect(await runSocialBriefTick(env, UTC_EIGHT)).toEqual({ ideas: 0, reviews: 0 });
    const rows = await env.DB!.prepare(`SELECT body FROM social_briefs WHERE account_id = ?`).bind('acct').all<{ body: string }>();
    expect(rows.results).toEqual([{ body: ideaBriefBody() }]);
    expect(ideaBriefBody()).toContain('not measured');
  });

  it('skips an account that opted out, has no social activity, or is not at 08:00', async () => {
    const env = makeEnv();
    await seed(env, 'out', { voice: 'warm', opted: 0 });
    await seed(env, 'quiet', { voice: null, token: null });
    await seed(env, 'early', { voice: 'warm' });
    expect(await runSocialBriefTick(env, Date.UTC(2026, 11, 9, 7, 0, 0))).toEqual({ ideas: 0, reviews: 0 });
    const count = await env.DB!.prepare(`SELECT COUNT(*) AS n FROM social_briefs`).first<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  it('writes a Monday review from pulled numbers, or not measured when none were pulled', async () => {
    const env = makeEnv();
    await seed(env, 'acct', { token: 'stored-token' });
    expect(await runSocialBriefTick(env, UTC_MONDAY, async () => null)).toEqual({ ideas: 1, reviews: 1 });
    const first = await env.DB!.prepare(`SELECT kind, body FROM social_briefs WHERE account_id = ? ORDER BY kind`).bind('acct').all<{ kind: string; body: string }>();
    expect(first.results).toEqual([
      { kind: 'idea', body: ideaBriefBody() },
      { kind: 'review', body: reviewBriefBody(null) },
    ]);
    expect(reviewBriefBody(null)).toContain('not measured');
    expect(reviewBriefBody(null)).not.toMatch(/\d/);

    const env2 = makeEnv();
    await seed(env2, 'acct', { voice: 'warm' });
    await runSocialBriefTick(env2, UTC_MONDAY, async () => ({ impressions: 4 }));
    const pulled = await env2.DB!.prepare(`SELECT body FROM social_briefs WHERE account_id = ? AND kind = 'review'`).bind('acct').first<{ body: string }>();
    expect(pulled?.body).toBe(reviewBriefBody({ impressions: 4 }));
    expect(pulled?.body).toContain('impressions 4');
  });

  it('does nothing while the flag is off', async () => {
    const env = makeEnv('false');
    await seed(env, 'acct', { voice: 'warm' });
    expect(await runSocialBriefTick(env, UTC_MONDAY, async () => ({ impressions: 9 }))).toEqual({ ideas: 0, reviews: 0 });
    const response = await handleSocialBriefRoute(
      new Request('https://luminarasuite.com/api/social/brief', { method: 'POST', body: '{"enabled":true}' }),
      env,
      '/social/brief',
    );
    expect(response?.status).toBe(404);
  });
});
