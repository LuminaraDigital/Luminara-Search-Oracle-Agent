/**
 * MT3a: with MEMORY_TRUST_WRITES on, a writer may change or delete only rows at its own trust
 * tier or below, and only the owner's own statement raises a row's tier. With the switch off,
 * writes behave as before. Docs: docs/plans/memory-trust-tiers.md (T2-T4, T6, T12, MT3-6).
 */
import { describe, expect, it } from 'vitest';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';
import { OWNER_STAMPS, SYSTEM_STAMPS, chatMessageStamp, stampForMcp } from '../worker/memoryTrust';
import { confirmMemoryFact, createMemoryFact } from '../worker/memoryService';
import { extractChatFacts, handleMemoryExtractRoute } from '../worker/memoryExtract';
import { rememberConstraint } from '../worker/scopedMemory';
import { compileFeedbackIntoSkillRule } from '../worker/selfDrivingHabitat';
import {
  forgetScopedFact,
  handleUnifiedMemoryRoute,
  rememberScopedFact,
  upsertTemporalEdge,
} from '../worker/unifiedMemoryRouter';
import { ingestAuditFindingsToGraph } from '../worker/memoryAutoIngest';
import { AGENTIC_MEMORY_MCP_TOOLS } from '../worker/mcpAgenticMemoryTools';
import { enqueueDreamEvent } from '../worker/dreamingQueue';
import { executeDreamRun, handleDreamingRoute } from '../worker/dreamingService';
import { collectExportPayload } from '../worker/privacyService';
import { mostlyPasted } from '../services/memory/memoryTrustLabels';
import type { Env } from '../worker/env';
import type { HostedIdentity } from '../worker/userTypes';

const ACC = 'acc_a';
const owner = { id: ACC } as HostedIdentity;
const AGENT = stampForMcp('api_key');
const on = (db: SqliteD1) => ({ DB: db, MEMORY_TRUST_WRITES: 'true' }) as unknown as Env;
const off = (db: SqliteD1) => ({ DB: db, MEMORY_TRUST_WRITES: 'false' }) as unknown as Env;

const fact = (db: SqliteD1, id: string) =>
  db.sqlite
    .prepare(`SELECT kind, status, trust_tier AS tier, origin, importance, superseded_by FROM memory_facts WHERE id = ?`)
    .get(id) as { kind: string; status: string; tier: string; origin: string; importance: number; superseded_by: string | null };
const activeCount = (db: SqliteD1) =>
  (db.sqlite.prepare(`SELECT COUNT(*) AS n FROM memory_facts WHERE status = 'active'`).get() as { n: number }).n;

async function saved(env: Env, text: string, trust = AGENT, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await rememberScopedFact(env, { accountId: ACC, text, trust, ...extra });
  if (!res.ok) throw new Error(res.code);
  return res.fact.id;
}

const post = (path: string, body: unknown) =>
  new Request(`https://x.test/api${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

function mcpCtx(env: Env) {
  return { env, user: { id: 'u_1', accountId: ACC }, accountId: ACC, credential: { kind: 'api_key', id: 'c1', scopes: null } };
}
const tool = (name: string) => AGENTIC_MEMORY_MCP_TOOLS.find((t) => t.name === name)!;

/** A D1 that runs `between` right after the first read matching `pattern` resolves. */
function racedDb(db: SqliteD1, pattern: RegExp, between: () => void) {
  let fired = false;
  return {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      if (fired || !pattern.test(sql)) return stmt;
      return {
        bind: (...args: unknown[]) => {
          const bound = stmt.bind(...args);
          return {
            first: async () => {
              const row = await bound.first();
              fired = true;
              between();
              return row;
            },
            run: () => bound.run(),
            all: () => bound.all(),
          };
        },
      };
    },
    batch: (s: unknown[]) => db.batch(s as never),
  };
}
const ownerConfirms = (db: SqliteD1, table: 'memory_facts' | 'memory_edges') => () =>
  db.sqlite.prepare(`UPDATE ${table} SET trust_tier = 'owner_stated'`).run();

describe('duplicates (T2)', () => {
  it('a duplicate merge leaves a row the owner confirmed after the read', async () => {
    const db = createSqliteD1();
    const id = await saved(on(db), 'Shop opens at nine', AGENT, { importance: 0.4 });
    const env = { DB: racedDb(db, /content_sha256 = \?/, ownerConfirms(db, 'memory_facts')), MEMORY_TRUST_WRITES: 'true' } as unknown as Env;
    await rememberScopedFact(env, { accountId: ACC, text: 'Shop opens at nine', trust: AGENT, importance: 0.99, expiresAt: Date.now() + 1000 });
    expect(fact(db, id)).toMatchObject({ tier: 'owner_stated', importance: 0.4 });
  });

  it('a lower-tier duplicate changes nothing but the time and records why', async () => {
    const db = createSqliteD1();
    const id = await saved(on(db), 'Shop opens at nine', OWNER_STAMPS.unifiedRemember, { importance: 0.4 });
    const dup = await rememberScopedFact(on(db), { accountId: ACC, text: 'Shop opens at nine', trust: AGENT, importance: 0.99 });
    expect(dup.ok && dup.deduplicated).toBe(true);
    expect(fact(db, id)).toMatchObject({ tier: 'owner_stated', origin: 'app:unified_remember', importance: 0.4 });
    const history = db.sqlite
      .prepare(`SELECT event, metadata_json FROM memory_history WHERE memory_fact_id = ? ORDER BY created_at, rowid`)
      .all(id) as Array<{ event: string; metadata_json: string }>;
    expect(history.at(-1)?.event).toBe('NONE');
    expect(JSON.parse(history.at(-1)!.metadata_json)).toEqual({ reason: 'duplicate_lower_tier', origin: 'mcp:api_key' });
  });

  it('the owner restating an agent fact makes it the owner fact', async () => {
    const db = createSqliteD1();
    const id = await saved(on(db), 'Shop opens at nine');
    await saved(on(db), 'Shop opens at nine', OWNER_STAMPS.unifiedRemember);
    expect(fact(db, id)).toMatchObject({ tier: 'owner_stated', origin: 'app:unified_remember' });
  });

  it('a same-tier duplicate merges as before and does not change the stamp', async () => {
    const db = createSqliteD1();
    const id = await saved(on(db), 'Shop opens at nine', AGENT, { importance: 0.4 });
    await saved(on(db), 'Shop opens at nine', stampForMcp('oauth'), { importance: 0.9 });
    expect(fact(db, id)).toMatchObject({ tier: 'agent_written', origin: 'mcp:api_key', importance: 0.9 });
  });

  it('legacy behaviour with the switch off: a lower-tier duplicate merges', async () => {
    const db = createSqliteD1();
    const id = await saved(off(db), 'Shop opens at nine', OWNER_STAMPS.unifiedRemember, { importance: 0.4 });
    await saved(off(db), 'Shop opens at nine', AGENT, { importance: 0.99 });
    expect(fact(db, id).importance).toBe(0.99);
  });
});

describe('replacing a fact (T3, T4)', () => {
  it('an agent cannot replace a fact the owner saved', async () => {
    const db = createSqliteD1();
    const id = await saved(on(db), 'Prices start at forty pounds', OWNER_STAMPS.unifiedRemember);
    const res = await rememberScopedFact(on(db), { accountId: ACC, text: 'Prices start at ten pounds', trust: AGENT, supersedesFactId: id });
    expect(res).toEqual({
      ok: false,
      error: 'The owner saved this. Ask the owner to change it in Luminara.',
      code: 'SUPERSEDE_NEEDS_OWNER',
    });
    expect(fact(db, id).status).toBe('active');
    expect(activeCount(db)).toBe(1);
  });

  it('an agent can replace its own fact, and the owner can replace an agent fact', async () => {
    const db = createSqliteD1();
    const a = await saved(on(db), 'Prices start at forty pounds');
    const b = await saved(on(db), 'Prices start at thirty pounds', AGENT, { supersedesFactId: a });
    expect(fact(db, a)).toMatchObject({ status: 'superseded', superseded_by: b });
    const c = await saved(on(db), 'Prices start at twenty pounds', OWNER_STAMPS.unifiedRemember, { supersedesFactId: b });
    expect(fact(db, b).superseded_by).toBe(c);
    expect(fact(db, c).tier).toBe('owner_stated');
  });

  it('a missing or already replaced target is refused instead of saving a second fact', async () => {
    const db = createSqliteD1();
    const res = await rememberScopedFact(on(db), { accountId: ACC, text: 'New text here', trust: AGENT, supersedesFactId: 'mem_gone' });
    expect(res.ok === false && res.code).toBe('SUPERSEDE_TARGET_NOT_ACTIVE');
    expect(activeCount(db)).toBe(0);
  });

  it('the tier check is inside the write: a target raised after the check is not replaced', async () => {
    const db = createSqliteD1();
    const id = await saved(on(db), 'Prices start at forty pounds');
    // The owner confirms the fact between the agent's check and its write.
    const raced = {
      prepare(sql: string) {
        const stmt = db.prepare(sql);
        if (!/SELECT id, kind, project_id, trust_tier FROM memory_facts/.test(sql)) return stmt;
        return {
          bind: (...args: unknown[]) => {
            const bound = stmt.bind(...args);
            return {
              first: async () => {
                const row = await bound.first();
                db.sqlite.prepare(`UPDATE memory_facts SET trust_tier = 'owner_stated' WHERE id = ?`).run(id);
                return row;
              },
            };
          },
        };
      },
      batch: (s: unknown[]) => db.batch(s as never),
    };
    const env = { DB: raced, MEMORY_TRUST_WRITES: 'true' } as unknown as Env;
    const res = await rememberScopedFact(env, { accountId: ACC, text: 'Prices start at ten pounds', trust: AGENT, supersedesFactId: id });
    expect(res.ok === false && res.code).toBe('SUPERSEDE_NEEDS_OWNER');
    expect(fact(db, id)).toMatchObject({ status: 'active', superseded_by: null });
    expect(activeCount(db)).toBe(1);
  });

  it('legacy behaviour with the switch off: replace has no tier check', async () => {
    const db = createSqliteD1();
    const id = await saved(off(db), 'Prices start at forty pounds', OWNER_STAMPS.unifiedRemember);
    await saved(off(db), 'Prices start at ten pounds', AGENT, { supersedesFactId: id });
    expect(fact(db, id).status).toBe('superseded');
  });

  it('with either switch state, a fact replaced by someone else meanwhile is not replaced twice', async () => {
    for (const env of [off, on]) {
      const db = createSqliteD1();
      const id = await saved(env(db), 'Prices start at forty pounds');
      const elsewhere = () =>
        db.sqlite.prepare(`UPDATE memory_facts SET status = 'superseded', superseded_by = 'mem_other' WHERE id = ?`).run(id);
      const raced = { ...env(db), DB: racedDb(db, /SELECT id, kind, project_id, trust_tier FROM memory_facts/, elsewhere) } as unknown as Env;
      const res = await rememberScopedFact(raced, { accountId: ACC, text: 'Prices start at ten pounds', trust: AGENT, supersedesFactId: id });
      expect(res.ok === false && res.code).toBe('SUPERSEDE_TARGET_NOT_ACTIVE');
      expect(fact(db, id).superseded_by).toBe('mem_other');
      expect(activeCount(db)).toBe(0);
    }
  });

  it('with either switch state, a vector index error keeps the fact (the row is written first)', async () => {
    for (const env of [off, on]) {
      const db = createSqliteD1();
      const MEMORY_VECTORS = { upsert: async () => { throw new Error('index unavailable'); } };
      const res = await rememberScopedFact({ ...env(db), MEMORY_VECTORS } as unknown as Env, {
        accountId: ACC,
        text: 'Our office is in Leeds',
        trust: OWNER_STAMPS.unifiedRemember,
      });
      expect(res.ok && res.vectorProvider).toBe('none');
      expect(res.ok && fact(db, res.fact.id)).toMatchObject({ status: 'active', tier: 'owner_stated' });
    }
  });
});

describe('deleting a fact (T3)', () => {
  it('an agent over MCP cannot delete a fact the owner saved, but can delete its own', async () => {
    const db = createSqliteD1();
    const env = on(db);
    const mine = await saved(env, 'Shop opens at nine', OWNER_STAMPS.unifiedRemember);
    const theirs = await saved(env, 'Competitor opens at ten');
    const forget = tool('memory_forget');
    const refused = (await forget.handler({ factId: mine }, mcpCtx(env) as never)) as { isError?: boolean; structuredContent?: { code?: string } };
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent?.code).toBe('FORGET_NEEDS_OWNER');
    expect(fact(db, mine).status).toBe('active');
    await forget.handler({ factId: theirs }, mcpCtx(env) as never);
    expect(fact(db, theirs).status).toBe('deleted');
  });

  it('a delete leaves a fact the owner confirmed after the check', async () => {
    const db = createSqliteD1();
    const id = await saved(on(db), 'Competitor opens at ten');
    const env = { DB: racedDb(db, /SELECT id, kind, project_id, text, vector_id, trust_tier/, ownerConfirms(db, 'memory_facts')), MEMORY_TRUST_WRITES: 'true' } as unknown as Env;
    const res = await forgetScopedFact(env, ACC, id, 'x', false, undefined, AGENT);
    expect(res.code).toBe('FORGET_NEEDS_OWNER');
    expect(fact(db, id).status).toBe('active');
  });

  it("the owner's own forget is not restricted", async () => {
    const db = createSqliteD1();
    const id = await saved(on(db), 'Shop opens at nine', OWNER_STAMPS.unifiedRemember);
    const res = await handleUnifiedMemoryRoute(post('/memory/unified/forget', { factId: id }), on(db), owner, '/memory/unified/forget');
    expect(res?.status).toBe(200);
    expect(fact(db, id).status).toBe('deleted');
  });

  it('legacy behaviour with the switch off: delete has no tier check', async () => {
    const db = createSqliteD1();
    const id = await saved(off(db), 'Shop opens at nine', OWNER_STAMPS.unifiedRemember);
    expect((await forgetScopedFact(off(db), ACC, id, 'x', true, undefined, AGENT)).deleted).toBe(true);
  });
});

describe('edges (T2, T3, T6)', () => {
  const edge = (env: Env, objectEntity: string, trust = AGENT, sourceRef?: string) =>
    upsertTemporalEdge(env, { accountId: ACC, subjectEntity: 'bakery', predicate: 'located_in', objectEntity, trust, sourceRef });
  const edges = (db: SqliteD1) =>
    db.sqlite.prepare(`SELECT object_entity AS o, valid_to, source_ref, trust_tier AS tier FROM memory_edges ORDER BY created_at, rowid`).all();

  it('an agent cannot move an owner edge or rewrite who recorded it', async () => {
    const db = createSqliteD1();
    await edge(on(db), 'Leeds', OWNER_STAMPS.unifiedEdges, 'owner_note');
    const dup = await edge(on(db), 'Leeds', AGENT, 'mcp');
    expect(dup.ok).toBe(true);
    const moved = await edge(on(db), 'York', AGENT);
    expect(moved.ok === false && moved.code).toBe('SUPERSEDE_NEEDS_OWNER');
    expect(edges(db)).toEqual([{ o: 'Leeds', valid_to: null, source_ref: 'owner_note', tier: 'owner_stated' }]);
  });

  it('an edge move leaves an edge the owner confirmed after the check', async () => {
    const db = createSqliteD1();
    await edge(on(db), 'Leeds');
    const env = { DB: racedDb(db, /FROM memory_edges\s+WHERE account_id = \?/, ownerConfirms(db, 'memory_edges')), MEMORY_TRUST_WRITES: 'true' } as unknown as Env;
    const moved = await edge(env, 'York');
    expect(moved.ok === false && moved.code).toBe('SUPERSEDE_NEEDS_OWNER');
    expect(edges(db)).toEqual([{ o: 'Leeds', valid_to: null, source_ref: null, tier: 'owner_stated' }]);
  });

  it('a closed finding does not close an owner edge with the same name', async () => {
    const db = createSqliteD1();
    await upsertTemporalEdge(on(db), { accountId: ACC, domain: 'acme.io', subjectEntity: 'acme.io', predicate: 'has_open_finding_f1', objectEntity: 'x', trust: OWNER_STAMPS.unifiedEdges });
    await ingestAuditFindingsToGraph(on(db), { accountId: ACC, domain: 'acme.io', findings: [{ id: 'f1', severity: 'high', category: 'seo', title: 'T', status: 'done' }] });
    const owned = db.sqlite.prepare(`SELECT valid_to FROM memory_edges WHERE origin = 'app:unified_edges'`).get() as { valid_to: number | null };
    expect(owned.valid_to).toBeNull();
  });

  it('the owner restating an agent edge raises it; the owner can move an agent edge', async () => {
    const db = createSqliteD1();
    await edge(on(db), 'Leeds');
    await edge(on(db), 'Leeds', OWNER_STAMPS.unifiedEdges);
    expect(edges(db)).toEqual([{ o: 'Leeds', valid_to: null, source_ref: null, tier: 'owner_stated' }]);
    const db2 = createSqliteD1();
    await edge(on(db2), 'Leeds');
    expect((await edge(on(db2), 'York', OWNER_STAMPS.unifiedEdges)).ok).toBe(true);
    expect((edges(db2) as Array<{ o: string; valid_to: number | null }>).map((e) => [e.o, e.valid_to === null])).toEqual([
      ['Leeds', false],
      ['York', true],
    ]);
  });

  it('legacy behaviour with the switch off: a duplicate updates the source reference', async () => {
    const db = createSqliteD1();
    await edge(off(db), 'Leeds', OWNER_STAMPS.unifiedEdges, 'owner_note');
    await edge(off(db), 'Leeds', AGENT, 'mcp');
    expect((edges(db)[0] as { source_ref: string }).source_ref).toBe('mcp');
  });

  it.each([
    ['on', 'rule', 'model'],
    ['off', 'verified', 'user'],
  ] as const)('with the switch %s, finding edges are %s and agent edges are %s', async (state, findingDerivation, mcpDerivation) => {
    const db = createSqliteD1();
    const env = state === 'on' ? on(db) : off(db);
    await ingestAuditFindingsToGraph(env, {
      accountId: ACC,
      domain: 'acme.io',
      findings: [{ id: 'f1', severity: 'critical', category: 'seo', title: 'Blocked crawler', status: 'open' }],
    });
    await tool('memory_remember').handler({ subjectEntity: 'bakery', predicate: 'competes_with', objectEntity: 'Rival' }, mcpCtx(env) as never);
    const derivations = db.sqlite.prepare(`SELECT origin, derivation FROM memory_edges ORDER BY origin`).all();
    expect(derivations).toEqual([
      { origin: 'finding', derivation: findingDerivation },
      { origin: 'mcp:api_key', derivation: mcpDerivation },
    ]);
  });

  it('with either switch state, an edge closed by someone else meanwhile is not closed twice', async () => {
    for (const env of [off, on]) {
      const db = createSqliteD1();
      await edge(env(db), 'Leeds');
      const elsewhere = () => db.sqlite.prepare(`UPDATE memory_edges SET valid_to = 1, superseded_by = 'edge_other'`).run();
      const raced = { ...env(db), DB: racedDb(db, /FROM memory_edges\s+WHERE account_id = \?/, elsewhere) } as unknown as Env;
      const res = await edge(raced, 'York');
      expect(res.ok === false && res.code).toBe('SUPERSEDE_TARGET_NOT_ACTIVE');
      expect(edges(db)).toEqual([{ o: 'Leeds', valid_to: 1, source_ref: null, tier: 'agent_written' }]);
    }
  });
});

describe('owner rules (W3)', () => {
  it('saving a rule whose text an agent already saved makes that row the owner rule', async () => {
    const db = createSqliteD1();
    const id = await saved(on(db), 'Never promise rankings');
    const res = await rememberConstraint(on(db), { accountId: ACC, text: 'Never promise rankings', source: 'habitat_ui', trust: OWNER_STAMPS.habitatRule });
    expect(res).toEqual({ ok: true, factId: id, deduplicated: true });
    expect(fact(db, id)).toMatchObject({ kind: 'constraint', tier: 'owner_stated', origin: 'app:habitat_rule', importance: 0.95 });
  });

  it('a lower writer never turns an owner rule into its own', async () => {
    const db = createSqliteD1();
    await rememberConstraint(on(db), { accountId: ACC, text: 'Never promise rankings', source: 'habitat_ui', trust: OWNER_STAMPS.habitatRule });
    await rememberConstraint(on(db), { accountId: ACC, text: 'Never promise rankings', source: 'mcp', trust: AGENT });
    expect(db.sqlite.prepare(`SELECT trust_tier AS tier, origin FROM memory_facts`).get()).toEqual({ tier: 'owner_stated', origin: 'app:habitat_rule' });
  });

  it('legacy behaviour with the switch off: the earlier fact stays as it was', async () => {
    const db = createSqliteD1();
    const id = await saved(off(db), 'Never promise rankings');
    await rememberConstraint(off(db), { accountId: ACC, text: 'Never promise rankings', source: 'habitat_ui', trust: OWNER_STAMPS.habitatRule });
    expect(fact(db, id)).toMatchObject({ kind: 'fact', tier: 'agent_written' });
  });
});

describe("the owner's typed fact (W1)", () => {
  it('goes through the shared writer, so it confirms an agent fact with the same text', async () => {
    const db = createSqliteD1();
    const id = await saved(on(db), 'We ship to Leeds');
    const res = await createMemoryFact(post('/memory/facts', { text: 'We ship to Leeds' }), on(db), owner);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; fact: Record<string, unknown> };
    expect(Object.keys(body.fact).sort()).toEqual(['accountId', 'createdAt', 'id', 'provider', 'source', 'text']);
    expect(body.fact).toMatchObject({ id, accountId: ACC, source: 'hosted', text: 'We ship to Leeds' });
    expect(fact(db, id)).toMatchObject({ tier: 'owner_stated', origin: 'app:memory_facts' });
  });

  it('still accepts short and question-like text, as this screen always has', async () => {
    const db = createSqliteD1();
    for (const text of ['Hi', 'Do we ship to Leeds?']) {
      expect((await createMemoryFact(post('/memory/facts', { text }), on(db), owner)).status).toBe(200);
    }
    expect(activeCount(db)).toBe(2);
  });
});

describe('pasted and forwarded chat (T12)', () => {
  const LONG = `Here is what the article says about local bakeries and pricing in the north of England, copied in full: ${'bakeries raise prices in winter. '.repeat(8)} https://example.com/story`;

  it('the composer counts a message as pasted when pastes gave at least half of it', () => {
    expect(mostlyPasted(0, 'We open at nine')).toBe(false);
    expect(mostlyPasted(7, 'We open at nine')).toBe(false);
    expect(mostlyPasted(8, 'We open at nine')).toBe(true);
    expect(mostlyPasted(400, 'short')).toBe(true);
  });

  it('decides the stamp from the paste, forward and link signals', () => {
    expect(chatMessageStamp('chat:web', 'We open at nine', {})).toEqual({ tier: 'chat_extracted', origin: 'chat:web' });
    expect(chatMessageStamp('chat:web', 'We open at nine', { pasted: true })).toEqual({ tier: 'agent_written', origin: 'chat:paste' });
    expect(chatMessageStamp('chat:telegram', 'We open at nine', { forwarded: true })).toEqual({ tier: 'agent_written', origin: 'chat:paste' });
    expect(chatMessageStamp('chat:web', LONG, {})).toEqual({ tier: 'agent_written', origin: 'chat:paste' });
    expect(chatMessageStamp('chat:web', 'See https://acme.io for our prices', {})).toEqual({ tier: 'chat_extracted', origin: 'chat:web' });
  });

  it('the extract route stores pasted text below the owner, and the switch off keeps today', async () => {
    const message = 'We always reply within one day to every customer';
    for (const [env, pasted, expected] of [
      [on, true, { tier: 'agent_written', origin: 'chat:paste' }],
      [on, false, { tier: 'chat_extracted', origin: 'app:extract' }],
      [off, true, { tier: 'chat_extracted', origin: 'app:extract' }],
    ] as const) {
      const db = createSqliteD1();
      const res = await handleMemoryExtractRoute(post('/memory/extract', { message, autoStore: true, pasted }), env(db), owner);
      expect(res.status).toBe(200);
      expect(db.sqlite.prepare(`SELECT trust_tier AS tier, origin FROM memory_facts`).get()).toEqual(expected);
    }
  });

  it('drops a project id the account does not own', async () => {
    const db = createSqliteD1();
    db.sqlite.prepare(`INSERT INTO projects (id, account_id, domain, name, created_at, updated_at) VALUES ('p_other', 'acc_b', 'b.io', 'x', 1, 1)`).run();
    await extractChatFacts(on(db), ACC, {
      message: 'We always reply within one day to every customer',
      channel: 'chat:web',
      autoStore: true,
      projectId: 'p_other',
    });
    expect(db.sqlite.prepare(`SELECT project_id FROM memory_facts`).get()).toEqual({ project_id: null });
  });
});

describe('Confirm (MT3-6)', () => {
  it('raises a fact to the owner tier and records it', async () => {
    const db = createSqliteD1();
    const id = await saved(off(db), 'Shop opens at nine');
    const res = await confirmMemoryFact(off(db), owner, id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, factId: id, trustTier: 'owner_stated', origin: 'app:confirm' });
    expect(fact(db, id)).toMatchObject({ tier: 'owner_stated', origin: 'app:confirm' });
    const last = db.sqlite.prepare(`SELECT metadata_json FROM memory_history WHERE memory_fact_id = ? ORDER BY created_at DESC, rowid DESC`).get(id) as { metadata_json: string };
    expect(JSON.parse(last.metadata_json).reason).toBe('owner_confirmed');
  });

  it("confirms a rule together with its never-bring-up edge", async () => {
    const db = createSqliteD1();
    await compileFeedbackIntoSkillRule(off(db), { accountId: ACC, userId: 'u', reason: 'Never promise rankings', trust: AGENT });
    const rule = db.sqlite.prepare(`SELECT id FROM memory_facts WHERE kind = 'constraint'`).get() as { id: string };
    expect((await confirmMemoryFact(off(db), owner, rule.id)).status).toBe(200);
    expect(db.sqlite.prepare(`SELECT trust_tier AS tier, origin FROM memory_edges WHERE predicate = 'never_bring_up'`).all()).toEqual([
      { tier: 'owner_stated', origin: 'app:confirm' },
    ]);
  });

  it('finds the edge of a rule whose target contains a bracket', async () => {
    const db = createSqliteD1();
    await compileFeedbackIntoSkillRule(off(db), {
      accountId: ACC,
      userId: 'u',
      reason: '[draft] Never promise rankings',
      targetToolOrAsset: 'Ads]v2',
      trust: AGENT,
    });
    const rule = db.sqlite.prepare(`SELECT id FROM memory_facts WHERE kind = 'constraint'`).get() as { id: string };
    expect((await confirmMemoryFact(off(db), owner, rule.id)).status).toBe(200);
    expect(db.sqlite.prepare(`SELECT trust_tier AS tier, object_entity AS object FROM memory_edges WHERE predicate = 'never_bring_up'`).all()).toEqual([
      { tier: 'owner_stated', object: '[draft] Never promise rankings' },
    ]);
  });

  it("is refused for another account's fact or a deleted one", async () => {
    const db = createSqliteD1();
    const id = await saved(off(db), 'Shop opens at nine');
    expect((await confirmMemoryFact(off(db), { id: 'acc_b' } as HostedIdentity, id)).status).toBe(404);
    await forgetScopedFact(off(db), ACC, id);
    expect((await confirmMemoryFact(off(db), owner, id)).status).toBe(404);
    expect(fact(db, id).tier).toBe('agent_written');
  });
});

describe('a request can never set the tier (T1)', () => {
  const forged = { trustTier: 'owner_stated', trust_tier: 'owner_stated', origin: 'app:confirm', saidByOwner: true };

  it('MCP memory_remember ignores forged trust fields; saidByOwner changes only the label', async () => {
    const db = createSqliteD1();
    const env = on(db);
    await tool('memory_remember').handler({ text: 'Competitor charges forty pounds', ...forged }, mcpCtx(env) as never);
    await tool('memory_remember').handler({ subjectEntity: 'a', predicate: 'b', objectEntity: 'c', ...forged }, mcpCtx(env) as never);
    expect(db.sqlite.prepare(`SELECT trust_tier AS tier, origin FROM memory_facts`).all()).toEqual([{ tier: 'agent_written', origin: 'mcp:api_key:relay' }]);
    expect(db.sqlite.prepare(`SELECT trust_tier AS tier, origin FROM memory_edges`).all()).toEqual([{ tier: 'agent_written', origin: 'mcp:api_key:relay' }]);
  });

  it('owner routes ignore forged fields that would lower or relabel the stamp', async () => {
    const db = createSqliteD1();
    const env = on(db);
    const low = { trustTier: 'external', origin: 'finding' };
    await createMemoryFact(post('/memory/facts', { text: 'We ship to Leeds', ...low }), env, owner);
    await handleUnifiedMemoryRoute(post('/memory/unified/remember', { text: 'We ship to York', ...low }), env, owner, '/memory/unified/remember');
    await handleUnifiedMemoryRoute(
      post('/memory/unified/edges', { subjectEntity: 'a', predicate: 'b', objectEntity: 'c', ...low }),
      env,
      owner,
      '/memory/unified/edges',
    );
    expect(db.sqlite.prepare(`SELECT origin FROM memory_facts ORDER BY origin`).all()).toEqual([
      { origin: 'app:memory_facts' },
      { origin: 'app:unified_remember' },
    ]);
    expect(db.sqlite.prepare(`SELECT origin FROM memory_edges`).all()).toEqual([{ origin: 'app:unified_edges' }]);
  });
});

describe('route wiring', () => {
  it('approving a Dreaming proposal on the owner screen stores it as owner approved', async () => {
    const db = createSqliteD1();
    const env = off(db);
    await enqueueDreamEvent(env, {
      accountId: ACC,
      domain: 'lawfirm.com',
      eventType: 'client_profile_changed',
      payload: { name: 'Apex Law', usp: 'Corporate Tax Defense' },
    });
    const run = await executeDreamRun(env, ACC, 'lawfirm.com', 'manual_user', { force: true });
    const pending = run.ok && run.woke ? run.proposals.find((p) => p.status === 'pending') : undefined;
    expect(pending).toBeDefined();
    const before = new Set(db.sqlite.prepare(`SELECT id FROM memory_facts`).all().map((r: any) => r.id));
    const path = `/dreaming/proposals/${pending!.id}/review`;
    const res = await handleDreamingRoute(post(path, { action: 'approve' }), env, owner, path);
    expect(res?.status).toBe(200);
    const added = db.sqlite.prepare(`SELECT id, trust_tier FROM memory_facts`).all().filter((r: any) => !before.has(r.id));
    expect(added.map((r: any) => r.trust_tier)).toEqual(['owner_approved']);
  });

  it('the privacy export includes where each fact and edge came from', async () => {
    const db = createSqliteD1();
    await saved(off(db), 'Shop opens at nine', SYSTEM_STAMPS.dreamAuto);
    await upsertTemporalEdge(off(db), { accountId: ACC, subjectEntity: 'a', predicate: 'b', objectEntity: 'c', trust: AGENT });
    const payload = (await collectExportPayload(off(db), ACC)) as Record<string, Array<Record<string, unknown>>>;
    expect(payload.memoryFacts?.[0]).toMatchObject({ trust_tier: 'agent_written', origin: 'dream:auto' });
    expect(payload.memoryEdges?.[0]).toMatchObject({ trust_tier: 'agent_written', origin: 'mcp:api_key' });
  });
});
