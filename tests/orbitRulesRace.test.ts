/**
 * TM3: the approval is spent just before the handler. These tests drive the two awkward branches:
 * another call spends it between the peek and the spend (lost race), and the spend itself fails.
 * Every call here reserves budget (a mocked reservation), so giving it back can be observed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker/env';

const hooks = vi.hoisted(() => ({
  afterPeek: null as null | (() => Promise<void>),
  settle: [] as Array<{ id: unknown; cents: unknown }>,
}));

vi.mock('../worker/budgets', async (importOriginal) => {
  const real = await importOriginal<typeof import('../worker/budgets')>();
  return {
    ...real,
    BYOK_PAID_CALL_COST_CENTS: 5,
    reserveBudgetForCall: async () => ({ ok: true as const, reservationId: 'res_test' }),
    settleBudgetReservation: async (_env: unknown, id: unknown, cents: unknown) => {
      hooks.settle.push({ id, cents });
    },
  };
});

vi.mock('../worker/mcpGovernance', async (importOriginal) => {
  const real = await importOriginal<typeof import('../worker/mcpGovernance')>();
  return {
    ...real,
    hasApprovedRequest: async (...args: Parameters<typeof real.hasApprovedRequest>) => {
      const found = await real.hasApprovedRequest(...args);
      if (found && hooks.afterPeek) await hooks.afterPeek();
      return found;
    },
  };
});

import { handleMcpRequest } from '../worker/mcpServer';
import { consumeApprovedRequest } from '../worker/mcpGovernance';
import { createProject } from '../worker/projectService';
import { createSqliteD1 } from './helpers/sqliteD1';
import type { HostedIdentity } from '../worker/userTypes';

const user: HostedIdentity = { id: 'gov-user', source: 'firebase', accountId: 'acct_gov' };

function makeEnv(db = createSqliteD1()): Env {
  const store = new Map<string, string>();
  store.set('sub:acct_gov', JSON.stringify({ plan: 'growth', expiresAt: Date.now() + 86400_000 }));
  const kv = {
    get: async (key: string, type?: string) => {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === 'json' ? JSON.parse(v) : v;
    },
    put: async (key: string, value: string) => { store.set(key, value); },
    delete: async (key: string) => { store.delete(key); },
    list: async ({ prefix }: { prefix: string }) => ({ keys: [...store.keys()].filter((n) => n.startsWith(prefix)).map((name) => ({ name })) }),
  };
  return {
    ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
    LUMINARA_KV: kv as unknown as KVNamespace,
    DB: db,
    WEBAPP_URL: 'https://luminarasuite.com/',
    ALLOWED_ORIGINS: 'https://luminarasuite.com',
    ORBIT_RULES: 'true',
  } as Env;
}

type Answer = { result?: { content?: Array<{ text?: string }>; structuredContent?: Record<string, unknown>; isError?: boolean } };
async function call(env: Env, name: string, args: Record<string, unknown>) {
  const res = await handleMcpRequest(
    new Request('https://luminarasuite.com/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    }),
    env,
    user,
  );
  const body = (await res.json()) as Answer;
  return { text: body.result?.content?.[0]?.text ?? '', data: body.result?.structuredContent ?? {}, isError: body.result?.isError === true };
}

async function setup(env: Env) {
  const made = await createProject(env, 'acct_gov', { domain: 'acme.io', name: 'acme.io' });
  if (!made.ok) throw new Error(made.error);
  const args = { projectId: made.project.id, enabled: true, cadence: 'weekly', emailOptIn: false };
  const asked = await call(env, 'set_project_monitor', args);
  expect(asked.data.requiresApproval).toBe(true);
  const id = String(asked.data.actionRequestId);
  await env.DB!.prepare(`UPDATE mcp_action_requests SET status = 'approved' WHERE id = ?`).bind(id).run();
  return { args, id, projectId: made.project.id };
}
const status = async (env: Env, id: string) =>
  (await env.DB!.prepare('SELECT status FROM mcp_action_requests WHERE id = ?').bind(id).first<{ status: string }>())?.status;
const monitors = async (env: Env) =>
  (await env.DB!.prepare('SELECT COUNT(*) AS n FROM project_monitors').first<{ n: number }>())?.n ?? 0;
const audits = async (env: Env, action: string) =>
  (await env.DB!.prepare('SELECT COUNT(*) AS n FROM org_audit_logs WHERE action = ?').bind(action).first<{ n: number }>())?.n ?? 0;

beforeEach(() => {
  hooks.afterPeek = null;
  hooks.settle.length = 0;
});

describe('an approval is spent last', () => {
  it('a call that runs spends the approval exactly once and logs allow after it', async () => {
    const env = makeEnv();
    const { args, id } = await setup(env);
    const out = await call(env, 'set_project_monitor', args);
    expect(out.data.requiresApproval).toBeUndefined();
    expect(await status(env, id)).toBe('consumed');
    expect(await monitors(env)).toBe(1);
    expect(await audits(env, 'mcp_tool_allow')).toBe(1);
    expect(hooks.settle).toEqual([]);
  });

  it('a caller that loses the race gets the approval answer, gives its reservation back, runs nothing and is not logged as allowed', async () => {
    const env = makeEnv();
    const { args, id, projectId } = await setup(env);
    // Another call spends the approval after this one has seen it and before this one spends it.
    hooks.afterPeek = async () => {
      expect(await consumeApprovedRequest(env, 'acct_gov', 'set_project_monitor', projectId, args)).toBe(true);
    };
    const out = await call(env, 'set_project_monitor', args);
    expect(out.data.requiresApproval).toBe(true);
    expect(out.data.actionRequestId).not.toBe(id);
    expect(await status(env, id)).toBe('consumed');
    expect(await monitors(env)).toBe(0);
    expect(hooks.settle).toEqual([{ id: 'res_test', cents: 0 }]);
    expect(await audits(env, 'mcp_tool_allow')).toBe(0);
    expect(await audits(env, 'mcp_tool_require_approval')).toBeGreaterThanOrEqual(2);
  });

  it('a failure while spending the approval gives the reservation back, runs nothing and rethrows', async () => {
    const real = createSqliteD1();
    let broken = false;
    const db = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === 'prepare') {
          return (sql: string) => {
            if (broken && sql.includes("SET status = 'consumed'")) throw new Error('D1 unavailable');
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const env = makeEnv(db);
    const { args, id } = await setup(env);
    broken = true;
    const out = await call(env, 'set_project_monitor', args).catch((err: unknown) => ({ thrown: String(err) }));
    broken = false;
    expect(hooks.settle).toEqual([{ id: 'res_test', cents: 0 }]);
    expect(await monitors(env)).toBe(0);
    expect(await status(env, id)).toBe('approved');
    expect(await audits(env, 'mcp_tool_allow')).toBe(0);
    // The call did not report success.
    expect('data' in out ? out.data.requiresApproval : undefined).toBeUndefined();
    expect('isError' in out ? out.isError : true).toBe(true);
  });
});
