/**
 * Keeps each AI answer sample of a signed-in account in D1 (migration 0068), so later work reads
 * stored rows and never asks a model or search engine again. Only the question, the date and the
 * cited domains are kept. The answer text stays out.
 */
import type { AiAnswerSample } from '../services/audit/aiAnswerSample';
import type { Env } from './env';
import { safeLog } from './logRedaction';
import { flagEnabled } from './preprodFlags';
import { listVisibleProjects, openProject } from './tenantGate';
import type { HostedIdentity } from './userTypes';

/** Rows older than this are deleted whenever the same account stores a new sample. */
export const SAMPLE_RETENTION_MS = 180 * 24 * 60 * 60 * 1000;

/** Same host form on write and read: lower case, no scheme, no www, no path. */
export function sampleHost(raw: string): string {
  return raw
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .split('/')[0]
    .toLowerCase()
    .trim();
}

/**
 * The account the gap read will use. A staff member sampling a client's site is saved under the
 * client project's account when exactly one project they can write to has that domain. Otherwise
 * the caller's own account.
 */
async function storageAccount(env: Env, accountId: string, domain: string, user?: HostedIdentity): Promise<string> {
  if (!user) return accountId;
  try {
    const matches = (await listVisibleProjects(env, user)).filter((project) => sampleHost(project.domain) === domain);
    const writable: string[] = [];
    for (const project of matches) {
      const opened = await openProject(env, user, project.id, true);
      if (opened.ok) writable.push(opened.accountId);
    }
    return writable.length === 1 ? writable[0] : accountId;
  } catch {
    return accountId;
  }
}

/** One row per buyer question. The same account, site, question and answer time is stored once. */
export async function recordAiAnswerSamples(
  env: Env,
  accountId: string,
  host: string,
  sample: AiAnswerSample,
  user?: HostedIdentity,
): Promise<void> {
  // Collection is part of the feature: nothing is stored while MK_COMPETITOR_GAPS_ENABLED is off.
  if (!flagEnabled(env.MK_COMPETITOR_GAPS_ENABLED)) return;
  if (!env.DB || !accountId || sample.status !== 'measured') return;
  const answeredAt = Date.parse(sample.answeredAt);
  const domain = sampleHost(host);
  if (!Number.isFinite(answeredAt) || !domain) return;
  try {
    const owner = await storageAccount(env, accountId, domain, user);
    const insert = env.DB.prepare(
      `INSERT OR IGNORE INTO ai_answer_samples
         (id, account_id, domain, query, provider, business_cited, cited_domains_json, answered_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const prune = env.DB.prepare(`DELETE FROM ai_answer_samples WHERE account_id = ? AND answered_at < ?`)
      .bind(owner, Date.now() - SAMPLE_RETENTION_MS);
    await env.DB.batch([
      prune,
      ...sample.prompts.map((prompt) =>
        insert.bind(
          `aas_${crypto.randomUUID()}`,
          owner,
          domain,
          prompt.prompt.slice(0, 500),
          sample.provider,
          prompt.siteIsSource ? 1 : 0,
          JSON.stringify(prompt.citedDomains.slice(0, 8)),
          answeredAt,
          Date.now(),
        ),
      ),
    ]);
  } catch {
    safeLog('ai_answer_sample_store', { outcome: 'failed' });
  }
}
