/**
 * MT3b: two saves of the same memory at the same moment leave one row. MT3-0 found the race on
 * remote staging D1 (19 of 50 tries made two rows): the duplicate check and the INSERT were
 * separate statements. Each test pauses the first save right after its duplicate check, lets an
 * identical save finish, then resumes the first. Docs: docs/plans/memory-trust-tiers.md (MT3b).
 */
import { describe, expect, it } from 'vitest';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';
import { OWNER_STAMPS, chatStamp, stampForMcp } from '../worker/memoryTrust';
import { rememberScopedFact, upsertTemporalEdge } from '../worker/unifiedMemoryRouter';
import { rememberConstraint, rememberRuleEdge } from '../worker/scopedMemory';
import { storeChatFacts } from '../worker/memoryRag';
import type { Env } from '../worker/env';

const ACC = 'acc_a';
const AGENT = stampForMcp('api_key');

/** A D1 whose first read matching `pattern` resolves, then waits for `twin` to finish. */
function pausedAfterCheck(db: SqliteD1, pattern: RegExp, twin: () => Promise<unknown>) {
  let fired = false;
  return {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      if (fired || !pattern.test(sql)) return stmt;
      fired = true;
      return {
        bind: (...args: unknown[]) => {
          const bound = stmt.bind(...args);
          return {
            first: async () => {
              const row = await bound.first();
              await twin();
              return row;
            },
            run: () => bound.run(),
            all: () => bound.all(),
          };
        },
      };
    },
    batch: (s: unknown[]) => db.batch(s as never),
  } as unknown as D1Database;
}

const count = (db: SqliteD1, sql: string) => (db.sqlite.prepare(sql).get() as { n: number }).n;
const activeFacts = (db: SqliteD1) => count(db, `SELECT COUNT(*) AS n FROM memory_facts WHERE status = 'active'`);
const currentEdges = (db: SqliteD1) => count(db, `SELECT COUNT(*) AS n FROM memory_edges WHERE valid_to IS NULL`);

describe('same text saved at the same moment (MT3b)', () => {
  it.each([['false'], ['true']])('a fact is stored once, MEMORY_TRUST_WRITES=%s', async (writes) => {
    const db = createSqliteD1();
    const env = (DB: unknown) => ({ DB, MEMORY_TRUST_WRITES: writes }) as unknown as Env;
    const input = { accountId: ACC, text: 'Our studio is in Leeds', trust: AGENT };
    const twin = () => rememberScopedFact(env(db), input);
    const res = await rememberScopedFact(env(pausedAfterCheck(db, /content_sha256 = \?/, twin)), input);
    expect(res.ok && res.deduplicated).toBe(true);
    expect(activeFacts(db)).toBe(1);
  });

  it("the twin still follows the tier rules: the owner's save raises an agent's twin", async () => {
    const db = createSqliteD1();
    const env = (DB: unknown) => ({ DB, MEMORY_TRUST_WRITES: 'true' }) as unknown as Env;
    const text = 'Our studio is in Leeds';
    const twin = () => rememberScopedFact(env(db), { accountId: ACC, text, trust: AGENT });
    const res = await rememberScopedFact(env(pausedAfterCheck(db, /content_sha256 = \?/, twin)), {
      accountId: ACC,
      text,
      trust: OWNER_STAMPS.unifiedRemember,
    });
    expect(res.ok && res.fact.trustTier).toBe('owner_stated');
    expect(db.sqlite.prepare(`SELECT trust_tier AS tier FROM memory_facts WHERE status = 'active'`).all()).toEqual([{ tier: 'owner_stated' }]);
  });

  it('a link is stored once, and a different object saved meanwhile is replaced, not doubled', async () => {
    const db = createSqliteD1();
    const env = (DB: unknown) => ({ DB }) as unknown as Env;
    const edge = (DB: unknown, objectEntity: string) =>
      upsertTemporalEdge(env(DB), { accountId: ACC, subjectEntity: 'studio', predicate: 'located_in', objectEntity, trust: AGENT });
    const active = /FROM memory_edges\s+WHERE account_id = \?/;

    const same = await edge(pausedAfterCheck(db, active, () => edge(db, 'Leeds')), 'Leeds');
    expect(same.ok && same.deduplicated).toBe(true);
    expect(currentEdges(db)).toBe(1);

    const db2 = createSqliteD1();
    const moved = await edge(pausedAfterCheck(db2, active, () => edge(db2, 'York')), 'Leeds');
    expect(moved.ok && moved.supersededEdgeId).toBeTruthy();
    expect(db2.sqlite.prepare(`SELECT object_entity AS o FROM memory_edges WHERE valid_to IS NULL`).all()).toEqual([{ o: 'Leeds' }]);
  });

  it('an owner rule and its link are stored once', async () => {
    const db = createSqliteD1();
    const env = (DB: unknown) => ({ DB }) as unknown as Env;
    const scope = { projectId: null, domain: null };
    const rule = { ...scope, accountId: ACC, text: '[Review rule] Never promise rankings', source: 'review_compiler', trust: OWNER_STAMPS.habitatRule };
    const res = await rememberConstraint(env(pausedAfterCheck(db, /SELECT id, kind, trust_tier FROM memory_facts/, () => rememberConstraint(env(db), rule))), rule);
    expect(res.ok && res.deduplicated).toBe(true);
    expect(activeFacts(db)).toBe(1);

    const link = { ...scope, accountId: ACC, subjectEntity: 'workspace', objectEntity: 'Never promise rankings', sourceRef: 'review_compiler', trust: OWNER_STAMPS.habitatRule };
    const first = await rememberRuleEdge(env(db), link);
    const db2 = createSqliteD1();
    const id = await rememberRuleEdge(env(pausedAfterCheck(db2, /SELECT id FROM memory_edges/, () => rememberRuleEdge(env(db2), link))), link);
    expect(first).toBeTruthy();
    expect(id).toBeTruthy();
    expect(currentEdges(db2)).toBe(1);
  });

  it("an owner rule that meets an agent's same text saved at the same moment raises it to the rule", async () => {
    const db = createSqliteD1();
    const env = (DB: unknown) => ({ DB, MEMORY_TRUST_WRITES: 'true' }) as unknown as Env;
    const text = '[Review rule] Never promise rankings';
    const twin = () => rememberScopedFact(env(db), { accountId: ACC, text, trust: AGENT });
    const rule = { projectId: null, domain: null, accountId: ACC, text, source: 'review_compiler', trust: OWNER_STAMPS.habitatRule };
    const res = await rememberConstraint(env(pausedAfterCheck(db, /SELECT id, kind, trust_tier FROM memory_facts/, twin)), rule);
    expect(res.ok && res.deduplicated).toBe(true);
    expect(db.sqlite.prepare(`SELECT kind, trust_tier AS tier FROM memory_facts WHERE status = 'active'`).all()).toEqual([
      { kind: 'constraint', tier: 'owner_stated' },
    ]);
  });

  it('a chat fact extracted twice at the same moment is stored once', async () => {
    const db = createSqliteD1();
    const env = (DB: unknown) => ({ DB }) as unknown as Env;
    const facts = [{ kind: 'fact', text: 'We always reply within one day', confidence: 0.95 }];
    const opts = { extractor: 'regex' as const, autoStore: true, trust: chatStamp('chat:web') };
    const res = await storeChatFacts(
      env(pausedAfterCheck(db, /SELECT id FROM memory_facts WHERE account_id = \? AND content_sha256/, () => storeChatFacts(env(db), ACC, facts, opts))),
      ACC,
      facts,
      opts,
    );
    expect(res).toMatchObject({ stored: 0, duplicates: 1 });
    expect(activeFacts(db)).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM memory_chat_extractions WHERE status = 'stored'`)).toBe(1);
  });
});
