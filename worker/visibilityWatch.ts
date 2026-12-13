/**
 * Visibility Watch: daily plain-code diff of site-check signals.
 * A model runs only after a pass/fail flip, and only while the agency is under its UTC-month cap.
 * Approve and reject record a decision. They do not publish to the client site.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { buildSiteCheckReport } from './mcpSiteCheck';
import { loadCrawlerSnapshot } from './llmCrawlerRoute';
import { readHomepage } from './probeCrawlRoute';
import { flagEnabled } from './preprodFlags';
import { MAX_SMALL_BODY_BYTES, readBody } from './security';
import { safePublicHostname } from '../services/security/publicHostname';
import { decideApproval, isApprovalStatus } from '../services/visibilityWatch/approval';
import { readCents, utcPeriodKey } from '../services/visibilityWatch/budget';
import { cleanProposal, parseStoredSignals, plainProposal, type SignalChange, type SignalRead, type WatchSignal } from '../services/visibilityWatch/changeCheck';
import { planWatchCycle, type WatchOutcome } from '../services/visibilityWatch/cycle';
import { eventTime, suiteSiteChecked } from '../services/suiteLsi/events';
import type { HostedIdentity } from './userTypes';
import { billingId, json } from './workerUtils';
import { runMondayBriefings } from './visibilityBriefing';
import { sendSuiteEvent, suiteLsiBridgeEnabled, type SuiteLsiEnv } from './suiteLsiBridge';

export type VisibilityWatchEnv = SuiteLsiEnv & {
  VISIBILITY_WATCH_ENABLED?: string;
  VISIBILITY_WATCH_BUDGET_CENTS?: string;
  VISIBILITY_WATCH_LLM_CENTS?: string;
};

type WatchDeps = {
  /** Cron scheduled time, unix ms. The next run is anchored here. */
  now?: number;
  readSignals?: (domain: string) => Promise<SignalRead>;
  callModel?: (input: { accountId: string; domain: string; changes: SignalChange[] }) => Promise<string>;
};

const DAY_MS = 86_400_000;
/** shortcut: one fire checks 20 sites, the next daily fire continues */
const TICK_CAP = 20;
/** shortcut: 20 domains per account until a plan cap exists */
const MAX_WATCHES = 20;
const DEFAULT_CAP_CENTS = 200;
const DEFAULT_LLM_CENTS = 5;

export function visibilityWatchEnabled(env: { VISIBILITY_WATCH_ENABLED?: string }): boolean {
  return flagEnabled(env.VISIBILITY_WATCH_ENABLED);
}

/** Inbox stays reachable when either the watch or the LSI bridge is on. */
export function visibilityApiEnabled(env: VisibilityWatchEnv): boolean {
  return visibilityWatchEnabled(env) || suiteLsiBridgeEnabled(env);
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

function isUnique(err: unknown): boolean {
  return /unique/i.test(err instanceof Error ? err.message : String(err));
}

function missingTable(err: unknown): boolean {
  return /no such table/i.test(err instanceof Error ? err.message : String(err));
}

function isDueRow(row: unknown): row is { id: string; account_id: string; domain: string } {
  if (!row || typeof row !== 'object') return false;
  if (!('id' in row) || !('account_id' in row) || !('domain' in row)) return false;
  return typeof row.id === 'string' && typeof row.account_id === 'string' && typeof row.domain === 'string';
}

function spentOf(row: unknown): number {
  if (!row || typeof row !== 'object' || !('spent_cents' in row)) return 0;
  return typeof row.spent_cents === 'number' && Number.isInteger(row.spent_cents) && row.spent_cents >= 0 ? row.spent_cents : 0;
}

function changesOf(result: { meta?: { changes?: number } }): number {
  const n = result.meta?.changes;
  return typeof n === 'number' ? n : 0;
}

async function readLiveSignals(domain: string): Promise<SignalRead> {
  const origin = `https://${domain}`;
  const loaded = await loadCrawlerSnapshot(origin);
  if (!loaded.ok) return { signals: [], fixes: [] };
  const homepage = await readHomepage(origin);
  const report = buildSiteCheckReport({
    host: domain,
    origin,
    snapshot: loaded.snapshot,
    homepage,
    usage: null,
  });
  return {
    signals: report.checks.map((check) => ({ id: check.id, status: check.status })),
    fixes: report.fixes
      .filter((fix) => !fix.optional)
      .map((fix) => ({ id: fix.id, title: fix.title, detail: fix.detail })),
  };
}

async function spentCents(db: D1Database, accountId: string, period: string): Promise<number> {
  const row = await db
    .prepare(`SELECT spent_cents FROM visibility_watch_spend WHERE account_id = ? AND period_key = ?`)
    .bind(accountId, period)
    .first();
  return spentOf(row);
}

async function reserveSpend(db: D1Database, accountId: string, period: string, cap: number, cost: number): Promise<boolean> {
  if (cost <= 0) return true;
  const updated = await db
    .prepare(
      `UPDATE visibility_watch_spend SET spent_cents = spent_cents + ? WHERE account_id = ? AND period_key = ? AND spent_cents + ? <= ?`,
    )
    .bind(cost, accountId, period, cost, cap)
    .run();
  if (changesOf(updated) === 1) return true;
  const existing = await spentCents(db, accountId, period);
  if (existing > 0 || (await hasSpendRow(db, accountId, period))) return false;
  try {
    await db
      .prepare(`INSERT INTO visibility_watch_spend (account_id, period_key, spent_cents) VALUES (?, ?, ?)`)
      .bind(accountId, period, cost)
      .run();
    return true;
  } catch (err) {
    if (!isUnique(err)) throw err;
    const retry = await db
      .prepare(
        `UPDATE visibility_watch_spend SET spent_cents = spent_cents + ? WHERE account_id = ? AND period_key = ? AND spent_cents + ? <= ?`,
      )
      .bind(cost, accountId, period, cost, cap)
      .run();
    return changesOf(retry) === 1;
  }
}

async function hasSpendRow(db: D1Database, accountId: string, period: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT account_id FROM visibility_watch_spend WHERE account_id = ? AND period_key = ?`)
    .bind(accountId, period)
    .first();
  return !!row;
}

async function refundSpend(db: D1Database, accountId: string, period: string, cost: number): Promise<void> {
  if (cost <= 0) return;
  await db
    .prepare(
      `UPDATE visibility_watch_spend SET spent_cents = spent_cents - ? WHERE account_id = ? AND period_key = ? AND spent_cents >= ?`,
    )
    .bind(cost, accountId, period, cost)
    .run();
}

async function previousSignals(db: D1Database, watchId: string): Promise<WatchSignal[] | null> {
  const row = await db.prepare(`SELECT signals_json FROM visibility_watch_snapshots WHERE watch_id = ?`).bind(watchId).first();
  if (!row || typeof row !== 'object' || !('signals_json' in row) || typeof row.signals_json !== 'string') return null;
  return parseStoredSignals(row.signals_json);
}

type RunRow = {
  accountId: string;
  watchId: string;
  outcome: WatchOutcome | 'error';
  costCents: number;
  llmCalled: boolean;
  detail: string;
  at: number;
};

async function finishWatch(
  db: D1Database,
  input: RunRow & { snapshot: WatchSignal[] | null; finding: { id: string; changes: SignalChange[]; summary: string } | null },
): Promise<void> {
  const statements = [
    db
      .prepare(`UPDATE visibility_watches SET last_run_at = ?, next_run_at = ? WHERE id = ? AND account_id = ?`)
      .bind(input.at, input.at + DAY_MS, input.watchId, input.accountId),
    db
      .prepare(
        `INSERT INTO visibility_watch_runs (id, account_id, watch_id, outcome, cost_cents, llm_called, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(newId('vr'), input.accountId, input.watchId, input.outcome, input.costCents, input.llmCalled ? 1 : 0, input.detail, input.at),
  ];
  if (input.snapshot) {
    statements.push(
      db
        .prepare(
          `INSERT INTO visibility_watch_snapshots (watch_id, account_id, signals_json, checked_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(watch_id) DO UPDATE SET signals_json = excluded.signals_json, checked_at = excluded.checked_at`,
        )
        .bind(input.watchId, input.accountId, JSON.stringify(input.snapshot), input.at),
    );
  }
  if (input.finding) {
    statements.push(
      db
        .prepare(
          `INSERT INTO visibility_watch_findings (id, account_id, watch_id, changes_json, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(input.finding.id, input.accountId, input.watchId, JSON.stringify(input.finding.changes), input.finding.summary, input.at),
      db
        .prepare(
          `INSERT INTO visibility_approvals (id, account_id, finding_id, kind, status, summary, payload_json, created_at) VALUES (?, ?, ?, 'proposed_fix', 'pending', ?, ?, ?)`,
        )
        .bind(
          newId('va'),
          input.accountId,
          input.finding.id,
          input.finding.summary,
          JSON.stringify({ changes: input.finding.changes, proposal: input.finding.summary }),
          input.at,
        ),
    );
  }
  await db.batch(statements);
}

async function runOne(
  env: VisibilityWatchEnv,
  db: D1Database,
  watch: { id: string; accountId: string; domain: string },
  at: number,
  deps: WatchDeps,
): Promise<{ finding: boolean; llmCalled: boolean }> {
  const read = deps.readSignals ?? readLiveSignals;
  let signals: SignalRead;
  try {
    signals = await read(watch.domain);
  } catch (err) {
    if (missingTable(err)) throw err;
    await finishWatch(db, {
      accountId: watch.accountId,
      watchId: watch.id,
      outcome: 'error',
      costCents: 0,
      llmCalled: false,
      detail: 'signal_read_failed',
      at,
      snapshot: null,
      finding: null,
    });
    return { finding: false, llmCalled: false };
  }
  const previous = await previousSignals(db, watch.id);
  const cap = readCents(env.VISIBILITY_WATCH_BUDGET_CENTS, DEFAULT_CAP_CENTS);
  const llmCost = readCents(env.VISIBILITY_WATCH_LLM_CENTS, DEFAULT_LLM_CENTS);
  const period = utcPeriodKey(at);
  const plan = planWatchCycle({
    previous,
    current: signals.signals,
    budget: { capCents: cap, spentCents: await spentCents(db, watch.accountId, period) },
    llmCostCents: llmCost,
    modelAvailable: Boolean(deps.callModel),
  });
  let outcome: RunRow['outcome'] = plan.outcome;
  let proposal = plainProposal(plan.changes, signals.fixes);
  let llmCalled = false;
  let cost = 0;
  let detail = '';
  if (plan.callModel && deps.callModel) {
    const reserved = plan.costCents > 0 ? await reserveSpend(db, watch.accountId, period, cap, plan.costCents) : true;
    if (!reserved) {
      outcome = 'changed_llm_blocked';
    } else {
      try {
        const text = cleanProposal(await deps.callModel({ accountId: watch.accountId, domain: watch.domain, changes: plan.changes }));
        llmCalled = true;
        cost = plan.costCents;
        if (text) proposal = text;
      } catch {
        if (plan.costCents > 0) await refundSpend(db, watch.accountId, period, plan.costCents);
        detail = 'model_failed';
      }
    }
  }
  const changed = outcome === 'changed' || outcome === 'changed_llm_blocked';
  const findingId = newId('vf');
  await finishWatch(db, {
    accountId: watch.accountId,
    watchId: watch.id,
    outcome,
    costCents: cost,
    llmCalled,
    detail,
    at,
    snapshot: plan.snapshot,
    finding: changed ? { id: findingId, changes: plan.changes, summary: proposal } : null,
  });
  if (changed) {
    const event = suiteSiteChecked({
      id: findingId,
      at: eventTime(at),
      accountId: watch.accountId,
      domain: watch.domain,
      outcome: outcome === 'changed_llm_blocked' ? 'changed_llm_blocked' : 'changed',
      changedSignalIds: plan.changes.map((change) => change.id),
    });
    if (event) await sendSuiteEvent(env, event).catch(() => undefined);
  }
  return { finding: changed, llmCalled };
}

export async function runVisibilityWatchTick(
  env: VisibilityWatchEnv,
  deps: WatchDeps = {},
): Promise<{ checked: number; findings: number; llmCalls: number }> {
  if (!visibilityWatchEnabled(env) || !env.DB) return { checked: 0, findings: 0, llmCalls: 0 };
  const db = env.DB;
  const at = deps.now ?? Date.now();
  let rows: unknown[] = [];
  try {
    const listed = await db
      .prepare(
        `SELECT id, account_id, domain FROM visibility_watches WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at LIMIT ?`,
      )
      .bind(at, TICK_CAP)
      .all();
    rows = listed.results ?? [];
  } catch (err) {
    if (missingTable(err)) return { checked: 0, findings: 0, llmCalls: 0 };
    throw err;
  }
  let findings = 0;
  let llmCalls = 0;
  let checked = 0;
  for (const row of rows) {
    if (!isDueRow(row)) continue;
    checked += 1;
    try {
      const result = await runOne(env, db, { id: row.id, accountId: row.account_id, domain: row.domain }, at, deps);
      if (result.finding) findings += 1;
      if (result.llmCalled) llmCalls += 1;
    } catch (err) {
      if (missingTable(err)) return { checked, findings, llmCalls };
      console.error(`[visibility-watch] site failed ${row.id}: ${err instanceof Error ? err.message : 'unknown'}`);
    }
  }
  await runMondayBriefings(env, at).catch((err) => {
    console.error(`[visibility-watch] briefing failed: ${err instanceof Error ? err.message : 'unknown'}`);
  });
  return { checked, findings, llmCalls };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export async function handleVisibilityWatchRoute(
  request: Request,
  env: VisibilityWatchEnv,
  user: HostedIdentity,
  path: string,
): Promise<Response> {
  if (!visibilityApiEnabled(env)) return json({ ok: false, error: 'Not found' }, 404);
  if (!env.DB) return json({ ok: false, error: 'Database is not configured.', code: 'NO_DATABASE' }, 503);
  const accountId = billingId(user);
  if (!/^[A-Za-z0-9:_-]{1,128}$/.test(accountId)) {
    return json({ ok: false, error: 'Account id is not valid.', code: 'BAD_ACCOUNT' }, 400);
  }
  if (path === '/visibility-watches' || path.startsWith('/visibility-watches/')) {
    if (!visibilityWatchEnabled(env)) return json({ ok: false, error: 'Not found' }, 404);
  }
  if (path === '/visibility-watches' && request.method === 'GET') return listWatches(env.DB, accountId);
  if (path === '/visibility-watches' && request.method === 'POST') return createWatch(request, env.DB, accountId);
  if (path === '/visibility-inbox' && request.method === 'GET') return listInbox(env.DB, accountId);
  const decision = path.match(/^\/visibility-inbox\/([A-Za-z0-9_-]{8,80})\/(approve|reject)$/);
  if (decision && request.method === 'POST') {
    return decideInbox(env.DB, accountId, user.id, decision[1], decision[2] === 'approve' ? 'approve' : 'reject');
  }
  if (path === '/visibility-watches' || path === '/visibility-inbox' || path.startsWith('/visibility-inbox/')) {
    return json({ ok: false, error: 'Method not allowed' }, 405);
  }
  return json({ ok: false, error: 'Not found' }, 404);
}

async function listWatches(db: D1Database, accountId: string): Promise<Response> {
  const listed = await db
    .prepare(
      `SELECT id, domain, project_id, enabled, next_run_at, last_run_at FROM visibility_watches WHERE account_id = ? ORDER BY created_at DESC LIMIT 50`,
    )
    .bind(accountId)
    .all();
  const watches = (listed.results ?? []).flatMap((row) => {
    if (!row || typeof row !== 'object') return [];
    if (!('id' in row) || typeof row.id !== 'string' || !('domain' in row) || typeof row.domain !== 'string') return [];
    return [{
      id: row.id,
      domain: row.domain,
      projectId: 'project_id' in row && typeof row.project_id === 'string' ? row.project_id : null,
      enabled: 'enabled' in row ? row.enabled === 1 : true,
      nextRunAt: 'next_run_at' in row && typeof row.next_run_at === 'number' ? row.next_run_at : null,
      lastRunAt: 'last_run_at' in row && typeof row.last_run_at === 'number' ? row.last_run_at : null,
    }];
  });
  return json({ ok: true, watches });
}

async function createWatch(request: Request, db: D1Database, accountId: string): Promise<Response> {
  const body = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  if (!isObject(body.value) || typeof body.value.domain !== 'string') {
    return json({ ok: false, error: 'Send { domain } for a public site.', code: 'BAD_BODY' }, 400);
  }
  const domain = safePublicHostname(body.value.domain);
  if (!domain) return json({ ok: false, error: 'Domain is not a public site.', code: 'BAD_DOMAIN' }, 400);
  let projectId: string | null = null;
  if (body.value.projectId !== undefined && body.value.projectId !== null) {
    if (typeof body.value.projectId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(body.value.projectId)) {
      return json({ ok: false, error: 'projectId is not valid.', code: 'BAD_PROJECT' }, 400);
    }
    projectId = body.value.projectId;
  }
  const existing = await db
    .prepare(`SELECT id, domain, next_run_at FROM visibility_watches WHERE account_id = ? AND domain = ?`)
    .bind(accountId, domain)
    .first();
  if (existing && typeof existing === 'object' && 'id' in existing && typeof existing.id === 'string') {
    return json({
      ok: true,
      created: false,
      watch: {
        id: existing.id,
        domain,
        nextRunAt: 'next_run_at' in existing && typeof existing.next_run_at === 'number' ? existing.next_run_at : null,
      },
    });
  }
  const countRow = await db.prepare(`SELECT COUNT(*) AS n FROM visibility_watches WHERE account_id = ?`).bind(accountId).first();
  const count = countRow && typeof countRow === 'object' && 'n' in countRow && typeof countRow.n === 'number' ? countRow.n : 0;
  if (count >= MAX_WATCHES) {
    return json({ ok: false, error: 'This account already has 20 watches.', code: 'WATCH_CAP' }, 429);
  }
  const id = newId('vw');
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO visibility_watches (id, account_id, domain, project_id, enabled, next_run_at, created_at) VALUES (?, ?, ?, ?, 1, ?, ?)`,
    )
    .bind(id, accountId, domain, projectId, now, now)
    .run();
  return json({ ok: true, created: true, watch: { id, domain, nextRunAt: now } }, 201);
}

async function listInbox(db: D1Database, accountId: string): Promise<Response> {
  const listed = await db
    .prepare(
      `SELECT id, kind, status, summary, payload_json, finding_id, created_at, decided_at FROM visibility_approvals WHERE account_id = ? ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 50`,
    )
    .bind(accountId)
    .all();
  const items = (listed.results ?? []).flatMap((row) => {
    if (!row || typeof row !== 'object') return [];
    if (!('id' in row) || typeof row.id !== 'string' || !('status' in row) || typeof row.status !== 'string') return [];
    if (!isApprovalStatus(row.status) || !('summary' in row) || typeof row.summary !== 'string') return [];
    let payload: unknown = null;
    if ('payload_json' in row && typeof row.payload_json === 'string') {
      try {
        payload = JSON.parse(row.payload_json);
      } catch {
        payload = null;
      }
    }
    return [{
      id: row.id,
      kind: 'kind' in row && typeof row.kind === 'string' ? row.kind : 'proposed_fix',
      status: row.status,
      summary: row.summary,
      payload,
      findingId: 'finding_id' in row && typeof row.finding_id === 'string' ? row.finding_id : null,
      createdAt: 'created_at' in row && typeof row.created_at === 'number' ? row.created_at : null,
      decidedAt: 'decided_at' in row && typeof row.decided_at === 'number' ? row.decided_at : null,
    }];
  });
  return json({ ok: true, items });
}

async function decideInbox(
  db: D1Database,
  accountId: string,
  userId: string,
  id: string,
  decision: 'approve' | 'reject',
): Promise<Response> {
  const row = await db
    .prepare(`SELECT status FROM visibility_approvals WHERE id = ? AND account_id = ?`)
    .bind(id, accountId)
    .first();
  if (!row || typeof row !== 'object' || !('status' in row) || typeof row.status !== 'string' || !isApprovalStatus(row.status)) {
    return json({ ok: false, error: 'Not found' }, 404);
  }
  const next = decideApproval(row.status, decision);
  if (!next.ok) return json({ ok: false, error: 'This item is already decided.', code: 'ALREADY_DECIDED' }, 409);
  const updated = await db
    .prepare(
      `UPDATE visibility_approvals SET status = ?, decided_at = ?, decided_by = ? WHERE id = ? AND account_id = ? AND status = 'pending'`,
    )
    .bind(next.status, Date.now(), userId, id, accountId)
    .run();
  if (changesOf(updated) !== 1) {
    return json({ ok: false, error: 'This item is already decided.', code: 'ALREADY_DECIDED' }, 409);
  }
  return json({ ok: true, id, status: next.status });
}
