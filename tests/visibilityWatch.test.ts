import { describe, expect, it } from 'vitest';
import { decideApproval } from '../services/visibilityWatch/approval';
import { decideBudget } from '../services/visibilityWatch/budget';
import { diffSignals, type SignalRead } from '../services/visibilityWatch/changeCheck';
import { planWatchCycle } from '../services/visibilityWatch/cycle';
import type { HostedIdentity } from '../worker/userTypes';
import { handleVisibilityWatchRoute, runVisibilityWatchTick } from '../worker/visibilityWatch';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';

const user: HostedIdentity = { id: 'fb:u1', source: 'firebase', accountId: 'acct' };
const DAY = 86_400_000;
const at = Date.UTC(2026, 11, 13, 8, 0, 0);

const pass: SignalRead = { signals: [{ id: 'llms_txt', status: 'pass' }], fixes: [] };
const fail: SignalRead = {
  signals: [{ id: 'llms_txt', status: 'fail' }],
  fixes: [{ id: 'llms', title: 'Add an AI guide', detail: 'Publish /llms.txt.' }],
};

function envOf(db: SqliteD1, extra: Record<string, string> = {}) {
  return {
    DB: db,
    VISIBILITY_WATCH_ENABLED: 'true',
    VISIBILITY_WATCH_BUDGET_CENTS: '200',
    VISIBILITY_WATCH_LLM_CENTS: '5',
    ...extra,
  };
}

async function enroll(db: SqliteD1) {
  const res = await handleVisibilityWatchRoute(
    new Request('http://localhost/api/visibility-watches', {
      method: 'POST',
      body: JSON.stringify({ domain: 'https://acme.io/path' }),
    }),
    envOf(db),
    user,
    '/visibility-watches',
  );
  expect(res.status).toBe(201);
  db.sqlite.prepare(`UPDATE visibility_watches SET next_run_at = ?`).run(at);
}

describe('visibility watch change check and budget', () => {
  it('treats the first snapshot as a baseline and ignores an unread signal', () => {
    expect(diffSignals(null, pass.signals).kind).toBe('baseline');
    const kept = diffSignals([{ id: 'llms_txt', status: 'pass' }], [{ id: 'llms_txt', status: 'not_measured' }]);
    expect(kept.kind).toBe('unchanged');
    expect(kept.snapshot).toEqual([{ id: 'llms_txt', status: 'pass' }]);
  });

  it('blocks a model call once the agency has spent the cap', () => {
    expect(decideBudget({ capCents: 200, spentCents: 195 }, 5).kind).toBe('allowed');
    expect(decideBudget({ capCents: 200, spentCents: 196 }, 5).kind).toBe('blocked');
    expect(decideBudget({ capCents: 0, spentCents: 0 }, 5).kind).toBe('blocked');
    expect(decideBudget({ capCents: 0, spentCents: 0 }, 0).kind).toBe('allowed');
    const blocked = planWatchCycle({
      previous: [{ id: 'llms_txt', status: 'pass' }],
      current: fail.signals,
      budget: { capCents: 200, spentCents: 200 },
      llmCostCents: 5,
      modelAvailable: true,
    });
    expect(blocked.callModel).toBe(false);
    expect(blocked.outcome).toBe('changed_llm_blocked');
  });

  it('approves or rejects a pending item once', () => {
    expect(decideApproval('pending', 'approve')).toEqual({ ok: true, status: 'approved' });
    expect(decideApproval('pending', 'reject')).toEqual({ ok: true, status: 'rejected' });
    expect(decideApproval('approved', 'reject')).toEqual({ ok: false, code: 'already_decided' });
    expect(decideApproval('rejected', 'approve')).toEqual({ ok: false, code: 'already_decided' });
  });
});

describe('one visibility watch cycle', () => {
  it('skips the model when nothing changed, then files a finding and an inbox item', async () => {
    const db = createSqliteD1();
    await enroll(db);
    let calls = 0;
    const callModel = async () => {
      calls += 1;
      return 'Say the business name in the guide file.';
    };
    const env = envOf(db);
    const first = await runVisibilityWatchTick(env, { now: at, readSignals: async () => pass, callModel });
    expect(first).toEqual({ checked: 1, findings: 0, llmCalls: 0 });
    expect(calls).toBe(0);

    const quiet = await runVisibilityWatchTick(env, { now: at + DAY, readSignals: async () => pass, callModel });
    expect(quiet).toEqual({ checked: 1, findings: 0, llmCalls: 0 });
    expect(calls).toBe(0);

    const changed = await runVisibilityWatchTick(env, { now: at + DAY * 2, readSignals: async () => fail, callModel });
    expect(changed).toEqual({ checked: 1, findings: 1, llmCalls: 1 });
    expect(calls).toBe(1);

    const runs = db.sqlite
      .prepare(`SELECT outcome, llm_called, cost_cents FROM visibility_watch_runs ORDER BY created_at`)
      .all() as Array<{ outcome: string; llm_called: number; cost_cents: number }>;
    expect(runs.map((row) => row.outcome)).toEqual(['baseline', 'no_change', 'changed']);
    expect(runs[2]).toMatchObject({ llm_called: 1, cost_cents: 5 });

    const inbox = await handleVisibilityWatchRoute(
      new Request('http://localhost/api/visibility-inbox'),
      env,
      user,
      '/visibility-inbox',
    );
    const listed = (await inbox.json()) as { items: Array<{ id: string; status: string; summary: string }> };
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0].status).toBe('pending');
    expect(listed.items[0].summary).toContain('Say the business name');

    const approved = await handleVisibilityWatchRoute(
      new Request('http://localhost/api/visibility-inbox/' + listed.items[0].id + '/approve', { method: 'POST' }),
      env,
      user,
      `/visibility-inbox/${listed.items[0].id}/approve`,
    );
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ ok: true, status: 'approved' });
    const again = await handleVisibilityWatchRoute(
      new Request('http://localhost/api/visibility-inbox/' + listed.items[0].id + '/approve', { method: 'POST' }),
      env,
      user,
      `/visibility-inbox/${listed.items[0].id}/approve`,
    );
    expect(again.status).toBe(409);

    const other = await handleVisibilityWatchRoute(
      new Request('http://localhost/api/visibility-inbox/' + listed.items[0].id + '/reject', { method: 'POST' }),
      env,
      { ...user, accountId: 'other' },
      `/visibility-inbox/${listed.items[0].id}/reject`,
    );
    expect(other.status).toBe(404);
  });

  it('still opens the inbox when the cap blocks the model', async () => {
    const db = createSqliteD1();
    await enroll(db);
    db.sqlite.prepare(`INSERT INTO visibility_watch_spend (account_id, period_key, spent_cents) VALUES ('acct', '2026-12', 200)`).run();
    let calls = 0;
    await runVisibilityWatchTick(envOf(db), { now: at, readSignals: async () => pass, callModel: async () => { calls += 1; return 'no'; } });
    const changed = await runVisibilityWatchTick(envOf(db), {
      now: at + DAY,
      readSignals: async () => fail,
      callModel: async () => { calls += 1; return 'no'; },
    });
    expect(changed.llmCalls).toBe(0);
    expect(calls).toBe(0);
    const outcome = db.sqlite.prepare(`SELECT outcome FROM visibility_watch_runs ORDER BY created_at DESC LIMIT 1`).get() as { outcome: string };
    expect(outcome.outcome).toBe('changed_llm_blocked');
    const pending = db.sqlite.prepare(`SELECT COUNT(*) AS n FROM visibility_approvals WHERE status = 'pending'`).get() as { n: number };
    expect(pending.n).toBe(1);
  });

  it('does nothing while the flag is off', async () => {
    const db = createSqliteD1();
    let reads = 0;
    const env = { DB: db, VISIBILITY_WATCH_ENABLED: 'false' };
    const tick = await runVisibilityWatchTick(env, { now: at, readSignals: async () => { reads += 1; return fail; } });
    expect(tick.checked).toBe(0);
    expect(reads).toBe(0);
    const res = await handleVisibilityWatchRoute(
      new Request('http://localhost/api/visibility-watches', { method: 'POST', body: '{}' }),
      env,
      user,
      '/visibility-watches',
    );
    expect(res.status).toBe(404);
  });
});
