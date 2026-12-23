/**
 * Cron dispatch for the Worker's scheduled() handler.
 * Each expression in wrangler.jsonc `triggers.crons` maps to the jobs it owns, so adding a cron
 * for a new job never re-runs the others. Keep CRON_JOBS in step with wrangler.jsonc.
 * An unmapped expression runs no job, and the scheduled() handler reports it as an error. A
 * rollback to this code under a newer cron trigger must not run every job on the new cadence,
 * so a new cron and its CRON_JOBS entry ship in the same pull request (plan rule 2.20).
 */

export type ScheduledJobName =
  | 'sentinel'
  | 'privacy_purge'
  | 'domain_recheck'
  | 'stars_charge_sweep'
  | 'ton_pending_sweep'
  | 'payment_support_sweep'
  | 'weekly_decision_digest'
  | 'weekly_visibility_email'
  | 'rsi_skill_curator'
  | 'rsi_posting_reflection'
  | 'citation_watch'
  | 'recovery_campaign_sweep'
  | 'project_monitor'
  | 'mcp_oauth_refresh_prune'
  | 'outcome_followup'
  | 'visibility_watch'
  | 'crew_routines'
  | 'social_brief';

export const ALL_SCHEDULED_JOBS: readonly ScheduledJobName[] = [
  'sentinel',
  'privacy_purge',
  'domain_recheck',
  'stars_charge_sweep',
  'ton_pending_sweep',
  'payment_support_sweep',
  'weekly_decision_digest',
  'weekly_visibility_email',
  'rsi_skill_curator',
  'rsi_posting_reflection',
  'citation_watch',
  'recovery_campaign_sweep',
  'project_monitor',
  'mcp_oauth_refresh_prune',
  'outcome_followup',
  'visibility_watch',
  'crew_routines',
  'social_brief',
];

/**
 * Daily 08:00 UTC: Drift Sentinel scan, the expired privacy-delete purge, the
 * Trust Network domain re-check (each verified domain is re-checked every 7 days), and the
 * Stars charge sweep (settles charges a webhook left undecided and retries refunds), and the TON
 * pending-order sweep (re-checks unpaid orders inside their 48 hours), the payment support
 * sweep, the weekly decision digest, the weekly visibility email, the RSI jobs, Citation Watch,
 * and the project check schedule. That job checks at most 40 projects per fire (MONITOR_TICK_CAP in
 * worker/projectMonitor.ts) and pages the Monday weekly report on its own one-minute budget.
 * Outcome follow-ups (`outcome_followup`) run on this same expression: at most 12 due rows per fire,
 * 3 attempts, and 6 live re-checks per account per UTC day (worker/outcomeFollowups.ts).
 * wrangler.jsonc sets limits.cpu_ms to 120000 because the platform default is 30 seconds for the
 * whole scheduled invocation. Project checks email only accounts that opted in, and only when RESEND_API_KEY is set.
 * The visibility email sends only to accounts that opted in, and only when RESEND_API_KEY is set.
 * Citation Watch writes runs only when CITATION_WATCH_LIVE is "true".
 * Visibility Watch checks enrolled sites only when VISIBILITY_WATCH_ENABLED is on. Off, the job returns immediately.
 * The RSI jobs are owned by this expression so the account does not gain a cron trigger.
 * scheduled() starts them only when the fire falls on Monday UTC.
 */
export const DAILY_CRON = '0 8 * * *';
/** Once an hour, so an opted-in account is briefed at 08:00 in its own time zone. */
export const HOURLY_CRON = '0 * * * *';

const MONDAY_ONLY_JOBS = new Set<ScheduledJobName>(['rsi_skill_curator', 'rsi_posting_reflection']);

const CRON_JOBS: Record<string, readonly ScheduledJobName[]> = {
  [DAILY_CRON]: [
    'sentinel',
    'privacy_purge',
    'domain_recheck',
    'stars_charge_sweep',
    'ton_pending_sweep',
    'payment_support_sweep',
    'weekly_decision_digest',
    'weekly_visibility_email',
    'rsi_skill_curator',
    'rsi_posting_reflection',
    'citation_watch',
    'recovery_campaign_sweep',
    'project_monitor',
    'mcp_oauth_refresh_prune',
    'outcome_followup',
    'visibility_watch',
  ],
  [HOURLY_CRON]: ['social_brief', 'crew_routines'],
};

/** RSI maintenance runs on the daily trigger, and only on Monday UTC. */
export function shouldRunScheduledJob(name: ScheduledJobName, scheduledTime: number): boolean {
  if (!MONDAY_ONLY_JOBS.has(name)) return true;
  return new Date(scheduledTime).getUTCDay() === 1;
}

function cronKey(cron: string): string {
  return String(cron || '').trim().replace(/\s+/g, ' ');
}

/** True when the expression has an explicit entry in CRON_JOBS. */
export function isCronMapped(cron: string): boolean {
  return Object.hasOwn(CRON_JOBS, cronKey(cron));
}

/** Jobs owned by a cron expression. An unmapped expression gets none (the caller reports it). */
export function jobsForCron(cron: string): ScheduledJobName[] {
  return isCronMapped(cron) ? [...CRON_JOBS[cronKey(cron)]] : [];
}
