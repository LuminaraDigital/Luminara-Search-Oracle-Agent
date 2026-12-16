import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Env } from '../worker/env';
import { collectExportPayload, eraseAccountRows } from '../worker/privacyService';
import { moveDecisionRows } from '../worker/userStore';
import { PRIVACY_HTML } from '../worker/privacyPolicy';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';

// Allora CL1-1: the decision_checks table, privacy export and delete, and the account-link move.

const MIGRATION = resolve(__dirname, '..', 'migrations', '0079_decision_checks.sql');
const DAY = 86_400_000;

function kv(): KVNamespace {
  return { get: async () => null, put: async () => {}, delete: async () => {}, list: async () => ({ keys: [], list_complete: true }) } as unknown as KVNamespace;
}

async function decision(db: SqliteD1, id: string, account: string, week: string, domain = 'acme.com.au') {
  await db
    .prepare(
      `INSERT INTO weekly_decisions (id, account_id, domain, week_key, title, why_text, evidence_json, prepare_status,
         verify_by, status, version, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'Add the identity tag', '', '[]', 'none', ?, 'open', 1, ?, 1, 1)`,
    )
    .bind(id, account, domain, week, 14 * DAY, account)
    .run();
}

async function check(
  db: SqliteD1,
  id: string,
  account: string,
  decisionId: string,
  opts: { state?: 'open' | 'graded'; url?: string; created?: number } = {},
) {
  const state = opts.state ?? 'open';
  await db
    .prepare(
      `INSERT INTO decision_checks (id, account_id, decision_id, domain, target_host, target_url, trigger_kind, trigger_id,
         check_id, baseline_status, baseline_code, baseline_at, due_at, expires_at, auto_retest, outcome, state, created_at, updated_at)
       VALUES (?, ?, ?, 'acme.com.au', 'acme.com.au', ?, 'rule', 'finding-schema-org', 'org_schema_present',
         'fail', 'type_missing', 1, ?, ?, 1, ?, ?, ?, ?)`,
    )
    .bind(id, account, decisionId, opts.url ?? 'https://acme.com.au/', 14 * DAY, 44 * DAY, state === 'graded' ? 'still_present' : null, state, opts.created ?? 1, opts.created ?? 1)
    .run();
}

async function finding(db: SqliteD1, id: string, account: string, key: string, updatedAt: number, title = 'Missing tag') {
  await db
    .prepare(
      `INSERT INTO audit_findings (id, audit_run_id, account_id, domain, stable_key, category, severity, title, description, status, created_at, updated_at)
       VALUES (?, 'run_1', ?, 'acme.com.au', ?, 'schema', 'critical', ?, '', 'open', 1, ?)`,
    )
    .bind(id, account, key, title, updatedAt)
    .run();
}

const rows = (db: SqliteD1, sql: string, ...binds: unknown[]) =>
  db.prepare(sql).bind(...binds).all<Record<string, unknown>>().then((r) => r.results ?? []);

describe('migration 0079_decision_checks', () => {
  it('applies on a fresh database and re-applies cleanly', async () => {
    const db = createSqliteD1();
    expect(await rows(db, `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'decision_checks'`)).toHaveLength(1);
    db.sqlite.exec(readFileSync(MIGRATION, 'utf8'));
    expect(await rows(db, `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'decision_checks' AND name LIKE 'idx_%'`)).toHaveLength(5);
  });

  it('holds the state and outcome rules', async () => {
    const db = createSqliteD1();
    await decision(db, 'd1', 'acct_a', '2026-W50');
    await check(db, 'c1', 'acct_a', 'd1');
    await expect(db.prepare(`UPDATE decision_checks SET state = 'graded', outcome = NULL WHERE id = 'c1'`).run()).rejects.toThrow();
    await expect(db.prepare(`UPDATE decision_checks SET outcome = 'cleared' WHERE id = 'c1'`).run()).rejects.toThrow();
  });
});

describe('privacy export and delete', () => {
  it('exports and then deletes decision checks and findings with the account', async () => {
    const db = createSqliteD1();
    const env = { DB: db, LUMINARA_KV: kv() } as unknown as Env;
    await decision(db, 'd1', 'acct_a', '2026-W50');
    await check(db, 'c1', 'acct_a', 'd1');
    await finding(db, 'f1', 'acct_a', 'fk_1', 5);
    await decision(db, 'd2', 'acct_b', '2026-W50');
    await check(db, 'c2', 'acct_b', 'd2');

    const payload = (await collectExportPayload(env, 'acct_a')) as Record<string, unknown>;
    expect((payload.decisionChecks as Array<{ id: string }>).map((r) => r.id)).toEqual(['c1']);
    expect((payload.auditFindings as Array<{ id: string }>).map((r) => r.id)).toEqual(['f1']);
    expect(JSON.stringify(payload.decisionChecks)).not.toContain('acct_b');

    await eraseAccountRows(env, 'acct_a');
    expect(await rows(db, `SELECT id FROM decision_checks WHERE account_id = 'acct_a'`)).toHaveLength(0);
    expect(await rows(db, `SELECT id FROM audit_findings WHERE account_id = 'acct_a'`)).toHaveLength(0);
    expect(await rows(db, `SELECT id FROM decision_checks WHERE account_id = 'acct_b'`)).toHaveLength(1);
  });
});

describe('moveDecisionRows on account link (Allora 2.3)', () => {
  async function linked() {
    const db = createSqliteD1();
    // Survivor W and losing L both have a decision for week 50; L also has week 51.
    await decision(db, 'dw50', 'W', '2026-W50');
    await decision(db, 'dl50', 'L', '2026-W50');
    await decision(db, 'dl51', 'L', '2026-W51');
    await check(db, 'cw', 'W', 'dw50', { created: 10 });
    await check(db, 'cl50', 'L', 'dl50', { created: 20 });
    await check(db, 'cl51', 'L', 'dl51', { created: 30 });
    await check(db, 'cl51b', 'L', 'dl51', { url: 'https://acme.com.au/about', created: 30 });
    // Same finding on both: L's copy is newer and wins. A finding only L has moves.
    await finding(db, 'fw', 'W', 'fk_shared', 5, 'Old copy');
    await finding(db, 'fl', 'L', 'fk_shared', 9, 'New copy');
    await finding(db, 'fl2', 'L', 'fk_only_l', 3);
    await moveDecisionRows(db, 'L', 'W');
    return db;
  }

  it('leaves no row on the losing id', async () => {
    const db = await linked();
    for (const table of ['weekly_decisions', 'decision_checks', 'audit_findings']) {
      expect(await rows(db, `SELECT 1 FROM ${table} WHERE account_id = 'L'`), table).toHaveLength(0);
    }
    expect((await rows(db, `SELECT id FROM weekly_decisions WHERE account_id = 'W' ORDER BY id`)).map((r) => r.id)).toEqual(['dl51', 'dw50']);
  });

  it('every check names a decision of the same account', async () => {
    const db = await linked();
    const orphans = await rows(
      db,
      `SELECT c.id FROM decision_checks c LEFT JOIN weekly_decisions d ON d.id = c.decision_id AND d.account_id = c.account_id
        WHERE d.id IS NULL`,
    );
    expect(orphans).toHaveLength(0);
    expect((await rows(db, `SELECT id FROM decision_checks ORDER BY id`)).map((r) => r.id)).toEqual(['cl51', 'cl51b', 'cw']);
  });

  it('no two open checks share an account, check and URL; the older is superseded', async () => {
    const db = await linked();
    const dupes = await rows(
      db,
      `SELECT account_id, check_id, target_url, COUNT(*) AS n FROM decision_checks WHERE state = 'open'
        GROUP BY account_id, check_id, target_url HAVING n > 1`,
    );
    expect(dupes).toHaveLength(0);
    expect(await rows(db, `SELECT state, outcome FROM decision_checks WHERE id = 'cw'`)).toEqual([{ state: 'graded', outcome: 'superseded' }]);
    expect(await rows(db, `SELECT state FROM decision_checks WHERE id = 'cl51'`)).toEqual([{ state: 'open' }]);
  });

  it('keeps the later-updated copy of a shared finding and moves the rest', async () => {
    const db = await linked();
    expect(await rows(db, `SELECT id, title FROM audit_findings WHERE account_id = 'W' ORDER BY id`)).toEqual([
      { id: 'fl', title: 'New copy' },
      { id: 'fl2', title: 'Missing tag' },
    ]);
  });

  it('linking logins that already share an account changes nothing', async () => {
    const db = createSqliteD1();
    await decision(db, 'd1', 'W', '2026-W50');
    await check(db, 'c1', 'W', 'd1');
    await check(db, 'c2', 'W', 'd1', { url: 'https://acme.com.au/x' });
    await finding(db, 'f1', 'W', 'fk_1', 5);
    const snapshot = async () => [
      await rows(db, `SELECT * FROM weekly_decisions ORDER BY id`),
      await rows(db, `SELECT * FROM decision_checks ORDER BY id`),
      await rows(db, `SELECT * FROM audit_findings ORDER BY id`),
    ];
    const before = await snapshot();
    await moveDecisionRows(db, 'W', 'W');
    expect(await snapshot()).toEqual(before);
  });
});

describe('privacy page', () => {
  it('carries the sentence from owner decision 5', () => {
    const sentence =
      'When you commit a weekly action, Luminara stores the page addresses it checked and may fetch those pages again at or after your verify date. These records are deleted 180 days after the result.';
    expect(PRIVACY_HTML).toContain(sentence.slice(1));
    expect(readFileSync(resolve(__dirname, '..', 'public', 'privacy.html'), 'utf8')).toBe(PRIVACY_HTML);
  });
});
