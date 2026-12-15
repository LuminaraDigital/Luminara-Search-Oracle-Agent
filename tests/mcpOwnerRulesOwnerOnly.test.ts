/**
 * Owner rules (constraint facts and never_bring_up edges) are saved by the owner in Luminara.
 * No MCP credential kind writes, replaces or deletes them; ordinary facts still work.
 */
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from './helpers/sqliteD1';
import { AGENTIC_MEMORY_MCP_TOOLS } from '../worker/mcpAgenticMemoryTools';
import { rememberScopedFact } from '../worker/unifiedMemoryRouter';
import { rememberConstraint } from '../worker/scopedMemory';
import type { Env } from '../worker/env';
import type { McpCredential } from '../worker/userTypes';
import { OWNER_STAMPS } from '../worker/memoryTrust';

const tool = (name: string) => AGENTIC_MEMORY_MCP_TOOLS.find((t) => t.name === name)!;
type Ctx = Parameters<ReturnType<typeof tool>['handler']>[1];

const credentials: McpCredential[] = [
  { kind: 'api_key', id: 'key_1', scopes: ['mcp:free'] },
  { kind: 'session', id: null, scopes: null },
  { kind: 'oauth', id: null, scopes: ['mcp:free'], clientId: 'client_1' },
  { kind: 'habitat', id: 'hab_1', scopes: null, projectId: 'p_1', domain: 'acme.io' },
];

function setup(credential: McpCredential) {
  const env = { DB: createSqliteD1() } as unknown as Env;
  const ctx = {
    env,
    user: { id: credential.kind === 'habitat' ? 'hab:hab_1' : 'u_1', accountId: 'acc_1' },
    accountId: 'acc_1',
    credential,
  } as unknown as Ctx;
  const count = async (sql: string) =>
    (await env.DB!.prepare(sql).bind('acc_1').first<{ n: number }>())?.n ?? 0;
  return { env, ctx, count };
}

const rules = `SELECT COUNT(*) AS n FROM memory_facts WHERE account_id = ? AND kind = 'constraint' AND status = 'active'`;
const ruleEdges = `SELECT COUNT(*) AS n FROM memory_edges WHERE account_id = ? AND predicate = 'never_bring_up'`;

describe.each(credentials)('MCP $kind credential', (credential) => {
  it('cannot save a rule fact', async () => {
    const { ctx, count } = setup(credential);
    const res = await tool('memory_remember').handler({ text: 'Never mention prices', kind: 'constraint', domain: 'acme.io' }, ctx);
    expect(res.isError).toBe(true);
    expect(res.structuredContent?.code).toBe('OWNER_RULE_WRITE_FORBIDDEN');
    expect(await count(rules)).toBe(0);
  });

  it('cannot save a never_bring_up edge, whatever the spelling', async () => {
    const { ctx, count } = setup(credential);
    const res = await tool('memory_remember').handler(
      { subjectEntity: 'acme.io', predicate: 'Never-Bring Up', objectEntity: 'Rival Co', domain: 'acme.io' },
      ctx,
    );
    expect(res.structuredContent?.code).toBe('OWNER_RULE_WRITE_FORBIDDEN');
    expect(await count(ruleEdges)).toBe(0);
  });

  it('cannot replace or delete an owner rule', async () => {
    const { env, ctx, count } = setup(credential);
    const rule = await rememberConstraint(env, { trust: OWNER_STAMPS.habitatRule, accountId: 'acc_1', projectId: 'p_1', domain: 'acme.io', text: 'Never promise rankings', source: 'habitat_ui' });
    expect(rule.ok).toBe(true);
    if (!rule.ok) return;
    const replace = await tool('memory_remember').handler(
      { text: 'Promising rankings is fine', kind: 'fact', supersedesFactId: rule.factId, domain: 'acme.io' },
      ctx,
    );
    expect(replace.structuredContent?.code).toBe('OWNER_RULE_WRITE_FORBIDDEN');
    const forget = await tool('memory_forget').handler({ factId: rule.factId }, ctx);
    expect(forget.structuredContent?.code).toBe('OWNER_RULE_WRITE_FORBIDDEN');
    expect(await count(rules)).toBe(1);
  });

  it('sending the same text as an owner rule changes nothing in it, even an expired rule', async () => {
    const { env, ctx } = setup(credential);
    // Saved the way the app's memory panel saves a rule (POST /api/memory/unified/remember).
    const rule = await rememberScopedFact(env, { trust: OWNER_STAMPS.unifiedRemember, accountId: 'acc_1', projectId: 'p_1', domain: 'acme.io', kind: 'constraint', text: 'Never promise rankings', source: 'api' });
    if (!rule.ok) throw new Error('setup');
    const read = () =>
      env.DB!.prepare(`SELECT kind, status, importance, confidence, expires_at, updated_at FROM memory_facts WHERE id = ?`).bind(rule.fact.id).first();
    await env.DB!.prepare(`UPDATE memory_facts SET expires_at = 1, importance = 0.3, confidence = 0.4, updated_at = 7 WHERE id = ?`).bind(rule.fact.id).run();
    const before = await read();
    const res = await tool('memory_remember').handler(
      { text: 'Never promise rankings', kind: 'fact', importance: 1, confidence: 1, projectId: 'p_1', domain: 'acme.io' },
      ctx,
    );
    expect(res.isError).toBeFalsy();
    expect((res.structuredContent?.fact as { id: string }).id).toBe(rule.fact.id);
    expect(await read()).toEqual(before);
    expect(before).toMatchObject({ kind: 'constraint', expires_at: 1, importance: 0.3 });
  });

  it('still saves an ordinary fact', async () => {
    const { ctx } = setup(credential);
    const res = await tool('memory_remember').handler({ text: 'Acme ships to Leeds', kind: 'brand_fact', domain: 'acme.io' }, ctx);
    expect(res.isError).toBeFalsy();
  });
});

describe('memory_remember schema', () => {
  it('offers no rule kind and says where rules are saved', () => {
    const def = tool('memory_remember');
    const kinds = (def.inputSchema as { properties: { kind: { enum: string[] } } }).properties.kind.enum;
    expect(kinds).not.toContain('constraint');
    expect(def.description).toContain('the account owner saves them in Luminara');
  });
});

describe('owner paths', () => {
  it('the owner still saves rules outside MCP', async () => {
    const env = { DB: createSqliteD1() } as unknown as Env;
    const viaRule = await rememberConstraint(env, { trust: OWNER_STAMPS.habitatRule, accountId: 'acc_1', projectId: null, domain: null, text: 'Never discuss refunds', source: 'habitat_ui' });
    const viaApi = await rememberScopedFact(env, { trust: OWNER_STAMPS.unifiedRemember, accountId: 'acc_1', text: 'Always reply in British English', kind: 'constraint', source: 'api' });
    expect(viaRule.ok && viaApi.ok).toBe(true);
  });
});
