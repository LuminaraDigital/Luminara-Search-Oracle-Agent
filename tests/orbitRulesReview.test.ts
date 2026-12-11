/**
 * TM3 review fixes: padded ids, account-wide actions, owner-only writes, approvals spent last,
 * spend as a budget ceiling, the action map's markers, clean-up, audit and wording.
 */
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import worker from '../worker/index';
import type { Env } from '../worker/env';
import { handleMcpRequest } from '../worker/mcpServer';
import { approvalConsequence, createActionRequest } from '../worker/mcpGovernance';
import { createProject, deleteProject } from '../worker/projectService';
import { createApiKey } from '../worker/apiKeyService';
import { mintHabitatToken } from '../worker/selfDrivingHabitat';
import { auditOrgIdFor } from '../worker/auditLog';
import { eraseAccountRows } from '../worker/privacyService';
import { strictestAccountMode, writeProjectRule } from '../worker/projectActionRules';
import { listMcpToolCatalogue } from '../worker/mcpServer';
import { recordAuditLog, recordAuditLogBestEffort } from '../worker/auditLog';
import { actionTypeForRequest } from '../worker/mcpActionMap';
import { TOOL_ACTION_TYPES, actionTypeForCall, enforcedMode, OWN_APPROVAL_GATE } from '../worker/mcpActionMap';
import { ACTION_TYPES, defaultRuleMap, modeLabel, NEVER_ALLOW, allowedModes, type ActionType, type RuleMode } from '../services/orbit/actionRules';
import { applySavedRow, ruleRows } from '../components/orbit/orbitRules';
import { createSqliteD1 } from './helpers/sqliteD1';
import type { HostedIdentity } from '../worker/userTypes';

const botToken = '123456:ORBIT_RULES_REVIEW';

function signInitData(userId: number): string {
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: userId, first_name: 'Person' }),
  };
  const dcs = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const p = new URLSearchParams(fields);
  p.set('hash', createHmac('sha256', secret).update(dcs).digest('hex'));
  return p.toString();
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  const store = new Map<string, string>();
  const future = Date.now() + 86400_000;
  for (const id of ['88001', '88002', '88003', 'acct_gov', 'acct_other']) store.set(`sub:${id}`, JSON.stringify({ plan: 'growth', expiresAt: future }));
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
    DB: createSqliteD1(),
    WEBAPP_URL: 'https://luminarasuite.com/',
    ALLOWED_ORIGINS: 'https://luminarasuite.com',
    BOT_TOKEN: botToken,
    ORBIT_RULES: 'true',
    ...overrides,
  } as Env;
}

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
const as = (id: number) => ({ 'x-telegram-init-data': signInitData(id), 'content-type': 'application/json' });
const api = (path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers || {});
  headers.set('cf-connecting-ip', '203.0.113.70');
  return new Request(`https://luminarasuite.com${path}`, { ...init, headers });
};
const putRule = (id: string, body: unknown, headers: Record<string, string>) =>
  api(`/api/projects/${id}/action-rules`, { method: 'PUT', headers, body: JSON.stringify(body) });

async function newProject(env: Env, accountId: string, domain: string) {
  const res = await createProject(env, accountId, { domain, name: domain });
  if (!res.ok) throw new Error(res.error);
  return res.project;
}
const setRule = (env: Env, projectId: string, type: ActionType, mode: RuleMode) =>
  env.DB!.prepare('INSERT OR REPLACE INTO project_action_rules (project_id, action_type, mode, updated_at, updated_by) VALUES (?, ?, ?, 1, ?)')
    .bind(projectId, type, mode, 'owner').run();
const count = async (env: Env, sql: string, ...binds: unknown[]) =>
  (await env.DB!.prepare(sql).bind(...binds).first<{ n: number }>())?.n ?? 0;

const user: HostedIdentity = { id: 'gov-user', source: 'firebase', accountId: 'acct_gov' };
type Answer = { result?: { content?: Array<{ text?: string }>; structuredContent?: Record<string, unknown>; isError?: boolean } };
async function call(env: Env, name: string, args: Record<string, unknown>, who: HostedIdentity = user) {
  const res = await handleMcpRequest(
    new Request('https://luminarasuite.com/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    }),
    env,
    who,
  );
  const body = (await res.json()) as Answer;
  return { text: body.result?.content?.[0]?.text ?? '', data: body.result?.structuredContent ?? {}, isError: body.result?.isError === true };
}
const monitorArgs = (projectId: string) => ({ projectId, enabled: true, cadence: 'weekly', emailOptIn: false });
const requests = (env: Env) => count(env, 'SELECT COUNT(*) AS n FROM mcp_action_requests');

// ---------------------------------------------------------------------------------------------
describe('1. a padded project id cannot get around a rule', () => {
  const pads = (id: string) => [` ${id}`, `${id}\n`, `\t${id}`, ` \t${id}\n `];

  it.each(pads('X'))('Block on read holds for a padded id (%j)', async (padded) => {
    const env = makeEnv();
    const p = await newProject(env, 'acct_gov', 'acme.io');
    await setRule(env, p.id, 'read', 'block');
    const id = padded.replace('X', p.id);
    const out = await call(env, 'list_reports', { projectId: id });
    expect(out.data).toMatchObject({ code: 'GOVERNANCE_BLOCKED', reason: 'rule_blocked' });
  });

  it.each(pads('X'))('Block on send holds for a padded id (%j), and creates no request', async (padded) => {
    const env = makeEnv();
    const p = await newProject(env, 'acct_gov', 'acme.io');
    await setRule(env, p.id, 'send', 'block');
    const out = await call(env, 'set_project_monitor', monitorArgs(padded.replace('X', p.id)));
    expect(out.data).toMatchObject({ code: 'GOVERNANCE_BLOCKED', reason: 'rule_blocked' });
    expect(await requests(env)).toBe(0);
  });

  it('a padded domain finds its project too, and the stored request names the clean id', async () => {
    const env = makeEnv();
    const p = await newProject(env, 'acct_gov', 'acme.io');
    await setRule(env, p.id, 'read', 'block');
    expect((await call(env, 'dream_status', { domain: '  acme.io\n' })).data.code).toBe('GOVERNANCE_BLOCKED');
    // An ask: the request is stored against the trimmed id, so approving it later matches the clean call.
    const ask = await call(env, 'set_project_monitor', monitorArgs(` ${p.id}\n`));
    expect(ask.data.requiresApproval).toBe(true);
    const row = await env.DB!.prepare('SELECT project_id, args_json FROM mcp_action_requests').first<{ project_id: string; args_json: string }>();
    expect(row?.project_id).toBe(p.id);
    expect(row?.args_json).toContain(`"projectId":"${p.id}"`);
    // The same call written cleanly reuses that request.
    const clean = await call(env, 'set_project_monitor', monitorArgs(p.id));
    expect(clean.data.actionRequestId).toBe(ask.data.actionRequestId);
  });
});

// ---------------------------------------------------------------------------------------------
describe('2. account-wide actions take the strictest rule across the account', () => {
  it('memory_forget (delete) is blocked by a Delete block on any of the account\'s projects, with no request', async () => {
    const env = makeEnv();
    const a = await newProject(env, 'acct_gov', 'acme.io');
    await newProject(env, 'acct_gov', 'second.io');
    await setRule(env, a.id, 'delete', 'block');
    const out = await call(env, 'memory_forget', { factId: 'fact_1' });
    expect(out.data).toMatchObject({ code: 'GOVERNANCE_BLOCKED', reason: 'rule_blocked' });
    expect(await requests(env)).toBe(0);
    // Naming a project that is not this account's does not get around it.
    const bogus = await call(env, 'memory_forget', { factId: 'fact_1', projectId: 'not_a_project' });
    expect(bogus.data.code).toBe('GOVERNANCE_BLOCKED');
    expect(await requests(env)).toBe(0);
  });

  it('a draft-class tool is blocked by Draft: Block', async () => {
    const env = makeEnv();
    const a = await newProject(env, 'acct_gov', 'acme.io');
    await setRule(env, a.id, 'draft', 'block');
    const out = await call(env, 'create_project', { domain: 'new-site.io' });
    expect(out.data).toMatchObject({ code: 'GOVERNANCE_BLOCKED', reason: 'rule_blocked' });
    expect(await requests(env)).toBe(0);
  });

  it('with no rows the defaults apply, and another account\'s rules do not', async () => {
    const env = makeEnv();
    const other = await newProject(env, 'acct_other', 'theirs.io');
    await setRule(env, other.id, 'delete', 'block');
    await setRule(env, other.id, 'draft', 'block');
    const forget = await call(env, 'memory_forget', { factId: 'fact_1' });
    expect(forget.data.code).not.toBe('GOVERNANCE_BLOCKED');
    expect(forget.data.requiresApproval).toBe(true); // the default for delete is ask
    expect((await call(env, 'create_project', { domain: 'x-site.io' })).data.code).not.toBe('GOVERNANCE_BLOCKED');
  });

  it('strictestAccountMode picks block over ask, falls back to defaults, and fails closed', async () => {
    const env = makeEnv();
    const a = await newProject(env, 'acct_gov', 'acme.io');
    const b = await newProject(env, 'acct_gov', 'second.io');
    expect(await strictestAccountMode(env, 'acct_gov', 'delete')).toBe('ask');
    expect(await strictestAccountMode(env, 'acct_gov', 'read')).toBe('allow');
    await setRule(env, a.id, 'read', 'ask');
    expect(await strictestAccountMode(env, 'acct_gov', 'read')).toBe('ask');
    await setRule(env, b.id, 'read', 'block');
    expect(await strictestAccountMode(env, 'acct_gov', 'read')).toBe('block');
    await setRule(env, a.id, 'send', 'allow'); // a bad row
    expect(await strictestAccountMode(env, 'acct_gov', 'send')).toBe('ask');
    await env.DB!.prepare('DROP TABLE project_action_rules').run();
    expect(await strictestAccountMode(env, 'acct_gov', 'delete')).toBeNull();
    expect(await strictestAccountMode({ DB: undefined }, 'acct_gov', 'publish')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
describe('3. only the account owner writes rules', () => {
  async function withMember(env: Env, memberId: string, role: 'staff' | 'client_viewer', projectClientId: string | null = null) {
    await env.DB!.prepare('INSERT INTO client_workspaces (id, account_id, name, created_at, updated_at) VALUES (?, ?, ?, 1, 1)').bind('ws_1', '88001', 'Agency').run();
    await env.DB!.prepare(
      `INSERT INTO client_workspace_members (workspace_id, email, user_id, role, client_id, status, invited_at) VALUES (?, ?, ?, ?, ?, 'active', 1)`,
    ).bind('ws_1', `${memberId}@example.test`, memberId, role, projectClientId).run();
  }

  it('lets workspace staff read but not write, and logs the refusal', async () => {
    const env = makeEnv();
    const p = await newProject(env, '88001', 'acme.io');
    await withMember(env, '88002', 'staff');
    const read = await worker.fetch(api(`/api/projects/${p.id}/action-rules`, { headers: as(88002) }), env, ctx);
    expect(read.status).toBe(200);
    const write = await worker.fetch(putRule(p.id, { type: 'publish', mode: 'block' }, as(88002)), env, ctx);
    expect(write.status).toBe(403);
    expect(await write.json()).toMatchObject({ ok: false, code: 'RULES_OWNER_ONLY' });
    expect(await count(env, 'SELECT COUNT(*) AS n FROM project_action_rules')).toBe(0);
    const denied = await env.DB!.prepare(`SELECT details FROM org_audit_logs WHERE action = 'project_action_rule_denied'`).first<{ details: string }>();
    expect(JSON.parse(denied!.details)).toMatchObject({ reason: 'not_account_owner' });
    // The owner still can.
    expect((await worker.fetch(putRule(p.id, { type: 'publish', mode: 'block' }, as(88001)), env, ctx)).status).toBe(200);
  });

  it('answers a client viewer with the neighbours\' read-only 403 and another account with 404', async () => {
    const env = makeEnv();
    const p = await newProject(env, '88001', 'acme.io');
    await withMember(env, '88002', 'client_viewer', p.clientId ?? null);
    const viewer = await worker.fetch(putRule(p.id, { type: 'publish', mode: 'block' }, as(88002)), env, ctx);
    expect(viewer.status).toBe(403);
    const stranger = await worker.fetch(putRule(p.id, { type: 'publish', mode: 'block' }, as(88003)), env, ctx);
    expect(stranger.status).toBe(404);
    expect(await count(env, 'SELECT COUNT(*) AS n FROM project_action_rules')).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
describe('4. an approval is spent only after every other gate has passed', () => {
  it('a call refused by a later gate leaves its approval unspent', async () => {
    const env = makeEnv();
    // The project does not exist, so the monitor meter refuses the call after the decision.
    const args = monitorArgs('proj_missing');
    const asked = await call(env, 'set_project_monitor', args);
    expect(asked.data.requiresApproval).toBe(true);
    await env.DB!.prepare(`UPDATE mcp_action_requests SET status = 'approved' WHERE id = ?`).bind(asked.data.actionRequestId).run();
    const refused = await call(env, 'set_project_monitor', args);
    expect(refused.isError).toBe(true);
    expect(refused.data.requiresApproval).toBeUndefined();
    const kept = await env.DB!.prepare('SELECT status FROM mcp_action_requests WHERE id = ?').bind(asked.data.actionRequestId).first<{ status: string }>();
    expect(kept?.status).toBe('approved');
  });

  it('missing required input leaves a destructive tool\'s approval unspent too, and it works once the input is complete', async () => {
    const env = makeEnv();
    const p = await newProject(env, 'acct_gov', 'acme.io');
    const incomplete = { projectId: p.id };
    const asked = await call(env, 'prepare_cms_mcp_call', incomplete);
    expect(asked.data.requiresApproval).toBe(true);
    await env.DB!.prepare(`UPDATE mcp_action_requests SET status = 'approved' WHERE id = ?`).bind(asked.data.actionRequestId).run();
    const refused = await call(env, 'prepare_cms_mcp_call', incomplete);
    expect(refused.data.requiresApproval).toBeUndefined();
    const kept = await env.DB!.prepare('SELECT status FROM mcp_action_requests WHERE id = ?').bind(asked.data.actionRequestId).first<{ status: string }>();
    expect(kept?.status).toBe('approved');
  });

  it('is spent when the call runs, exactly once', async () => {
    const env = makeEnv();
    const p = await newProject(env, 'acct_gov', 'acme.io');
    const args = monitorArgs(p.id);
    const asked = await call(env, 'set_project_monitor', args);
    await env.DB!.prepare(`UPDATE mcp_action_requests SET status = 'approved' WHERE id = ?`).bind(asked.data.actionRequestId).run();
    expect((await call(env, 'set_project_monitor', args)).data.requiresApproval).toBeUndefined();
    expect((await call(env, 'set_project_monitor', args)).data.requiresApproval).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
describe('5. spend asks at the budget ceiling, not on every call', () => {
  it('Ask for spend is enforced as Allow; Block is still Block; other types keep Ask', () => {
    expect(enforcedMode('get_serp_results', 'spend', 'ask')).toBe('allow');
    expect(enforcedMode('get_serp_results', 'spend', 'block')).toBe('block');
    expect(enforcedMode('get_serp_results', 'spend', 'allow')).toBe('allow');
    expect(enforcedMode('set_project_monitor', 'send', 'ask')).toBe('ask');
    expect(enforcedMode('memory_forget', 'delete', 'ask')).toBe('ask');
    expect(enforcedMode('list_reports', 'read', 'ask')).toBe('ask');
  });

  it('a spend tool runs under the default rules with no new approval, and Block stops it', async () => {
    const env = makeEnv();
    const p = await newProject(env, 'acct_gov', 'acme.io');
    const plain = await call(env, 'dream_consolidate', { domain: 'acme.io' });
    expect(plain.data.requiresApproval).toBeUndefined();
    expect(plain.data.code).not.toBe('GOVERNANCE_BLOCKED');
    expect(await requests(env)).toBe(0);
    await setRule(env, p.id, 'spend', 'block');
    const blocked = await call(env, 'dream_consolidate', { domain: 'acme.io' });
    expect(blocked.data).toMatchObject({ code: 'GOVERNANCE_BLOCKED', reason: 'rule_blocked' });
    expect(await requests(env)).toBe(0);
  });

  it('the panel offers Ask when your budget is reached and Block for spend, nothing else', () => {
    const spend = ruleRows(defaultRuleMap()).find((r) => r.type === 'spend')!;
    expect(spend.options).toEqual([
      { mode: 'ask', label: 'Ask when your budget is reached' },
      { mode: 'block', label: 'Block' },
    ]);
    expect(spend.help).toContain('budget');
    expect(spend.help).toContain('hosted browser');
    expect(modeLabel('send', 'ask')).toBe('Ask me first');
    expect(allowedModes('spend')).toEqual(['ask', 'block']);
  });
});

// ---------------------------------------------------------------------------------------------
describe('6. the action map', () => {
  it('maps the CRM push to send, with a marker that stops a second Ask but never a Block', () => {
    expect(TOOL_ACTION_TYPES.crm_bridge_push_record).toBe('send');
    expect(OWN_APPROVAL_GATE.has('crm_bridge_push_record')).toBe(true);
    expect(enforcedMode('crm_bridge_push_record', 'send', 'ask')).toBe('allow');
    expect(enforcedMode('crm_bridge_push_record', 'send', 'block')).toBe('block');
    expect(OWN_APPROVAL_GATE.has('set_project_monitor')).toBe(false);
    for (const name of OWN_APPROVAL_GATE) expect(TOOL_ACTION_TYPES[name], name).toBeDefined();
  });

  it('classes browser_extract_recipe as draft, and as publish when it saves or repairs a recipe', () => {
    expect(TOOL_ACTION_TYPES.browser_extract_recipe).toBe('draft');
    expect(actionTypeForCall('browser_extract_recipe', { target_id: 't' })).toBe('draft');
    expect(actionTypeForCall('browser_extract_recipe', { target_id: 't', save_recipe: false })).toBe('draft');
    expect(actionTypeForCall('browser_extract_recipe', { save_recipe: true })).toBe('publish');
    expect(actionTypeForCall('browser_extract_recipe', { repair: true })).toBe('publish');
    expect(actionTypeForCall('browser_extract_recipe', { repair: 'yes' })).toBe('publish');
    expect(actionTypeForCall('list_reports', { save_recipe: true })).toBe('read');
    expect(actionTypeForCall('nope', {})).toBeNull();
  });

  it('keeps browse_observe as read and classes dream_consolidate (hosted model) as spend', () => {
    expect(TOOL_ACTION_TYPES.browse_observe).toBe('read');
    expect(TOOL_ACTION_TYPES.dream_consolidate).toBe('spend');
  });
});

// ---------------------------------------------------------------------------------------------
describe('7. clean-up', () => {
  it('deleting a project deletes its rules and only its rules', async () => {
    const env = makeEnv();
    const a = await newProject(env, '88001', 'acme.io');
    const b = await newProject(env, '88001', 'second.io');
    await setRule(env, a.id, 'send', 'block');
    await setRule(env, b.id, 'send', 'block');
    expect((await deleteProject(env, '88001', a.id, 'u')).ok).toBe(true);
    expect(await count(env, 'SELECT COUNT(*) AS n FROM project_action_rules WHERE project_id = ?', a.id)).toBe(0);
    expect(await count(env, 'SELECT COUNT(*) AS n FROM project_action_rules WHERE project_id = ?', b.id)).toBe(1);
  });

  it('erasing an account deletes its projects\' rules and anonymises rules it saved elsewhere', async () => {
    const env = makeEnv();
    const mine = await newProject(env, '88001', 'acme.io');
    const theirs = await newProject(env, '88002', 'theirs.io');
    await setRule(env, mine.id, 'send', 'block');
    await env.DB!.prepare('INSERT INTO project_action_rules (project_id, action_type, mode, updated_at, updated_by) VALUES (?, ?, ?, 1, ?)')
      .bind(theirs.id, 'read', 'ask', '88001').run();
    await setRule(env, theirs.id, 'delete', 'block');
    await eraseAccountRows(env, '88001');
    expect(await count(env, 'SELECT COUNT(*) AS n FROM project_action_rules WHERE project_id = ?', mine.id)).toBe(0);
    const kept = await env.DB!.prepare('SELECT action_type, updated_by FROM project_action_rules WHERE project_id = ? ORDER BY action_type').bind(theirs.id).all<{ action_type: string; updated_by: string }>();
    expect(kept.results).toEqual([
      { action_type: 'delete', updated_by: 'owner' },
      { action_type: 'read', updated_by: 'erased' },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
describe('8. audit', () => {
  const auditActions = async (env: Env) =>
    (await env.DB!.prepare('SELECT action, details FROM org_audit_logs ORDER BY rowid').all<{ action: string; details: string }>()).results ?? [];

  it('a change and its audit entry land together; a no-op writes neither', async () => {
    const env = makeEnv();
    const p = await newProject(env, '88001', 'acme.io');
    expect((await worker.fetch(putRule(p.id, { type: 'send', mode: 'block' }, as(88001)), env, ctx)).status).toBe(200);
    const again = await worker.fetch(putRule(p.id, { type: 'send', mode: 'block' }, as(88001)), env, ctx);
    expect(again.status).toBe(200);
    // The default is ask, so setting ask on a fresh type changes nothing either.
    await worker.fetch(putRule(p.id, { type: 'publish', mode: 'ask' }, as(88001)), env, ctx);
    const changes = (await auditActions(env)).filter((a) => a.action === 'project_action_rule_change');
    expect(changes).toHaveLength(1);
    expect(JSON.parse(changes[0].details)).toEqual({ actionType: 'send', from: 'ask', to: 'block' });
    expect(await count(env, 'SELECT COUNT(*) AS n FROM project_action_rules')).toBe(1);
  });

  it('writes no rule when the audit entry cannot be written', async () => {
    const env = makeEnv();
    const p = await newProject(env, '88001', 'acme.io');
    await env.DB!.prepare('DROP TABLE org_audit_logs').run();
    const res = await writeProjectRule(env, { projectId: p.id, type: 'send', mode: 'block', updatedBy: 'u', audit: { orgId: 'org_x', actorId: 'u' } });
    expect(res.ok).toBe(false);
    expect(await count(env, 'SELECT COUNT(*) AS n FROM project_action_rules')).toBe(0);
  });

  it('retries when the audit chain head moves, then still writes both', async () => {
    const env = makeEnv();
    const p = await newProject(env, '88001', 'acme.io');
    const orgId = auditOrgIdFor('88001');
    const results = await Promise.all(
      (['send', 'delete', 'publish', 'spend'] as const).map((type) =>
        writeProjectRule(env, { projectId: p.id, type, mode: 'block', updatedBy: 'u', audit: { orgId, actorId: 'u' } }),
      ),
    );
    expect(results.every((r) => r.ok && r.changed)).toBe(true);
    expect(await count(env, 'SELECT COUNT(*) AS n FROM project_action_rules')).toBe(4);
    expect(await count(env, `SELECT COUNT(*) AS n FROM org_audit_logs WHERE action = 'project_action_rule_change'`)).toBe(4);
  });

  it('logs a refused Allow and a token\'s write attempt as project_action_rule_denied', async () => {
    const env = makeEnv();
    const p = await newProject(env, '88001', 'acme.io');
    await worker.fetch(putRule(p.id, { type: 'delete', mode: 'allow' }, as(88001)), env, ctx);
    const owner1 = { id: '88001', source: 'telegram' as const, accountId: '88001' };
    const key = await createApiKey(env, owner1, 'k');
    const habitat = await mintHabitatToken(env, owner1, { projectId: p.id, maxRisk: 'write', ttlMinutes: 30 });
    if (!key.ok || !habitat.ok) throw new Error('setup');
    for (const token of [key.key, habitat.token]) {
      const res = await worker.fetch(putRule(p.id, { type: 'publish', mode: 'block' }, { authorization: `Bearer ${token}`, 'content-type': 'application/json' }), env, ctx);
      expect(res.status).toBe(403);
    }
    const denied = (await auditActions(env)).filter((a) => a.action === 'project_action_rule_denied').map((a) => JSON.parse(a.details));
    expect(denied).toHaveLength(3);
    expect(denied[0]).toMatchObject({ reason: 'allow_not_permitted', actionType: 'delete', attempted: 'allow' });
    expect(denied.slice(1).map((d) => d.reason)).toEqual(['token_cannot_write', 'token_cannot_write']);
    expect(denied.slice(1).map((d) => d.credential).sort()).toEqual(['api_key', 'habitat']);
    expect(await count(env, 'SELECT COUNT(*) AS n FROM project_action_rules')).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
describe('11 and 12. the panel and the wording', () => {
  it('applies only the saved row of a server answer', () => {
    const now = { ...defaultRuleMap(), read: 'ask' as RuleMode };
    const fromServer = { ...defaultRuleMap(), send: 'block' as RuleMode };
    expect(applySavedRow(now, 'send', fromServer)).toEqual({ ...now, send: 'block' });
  });

  it('every publish, send and delete tool has its own consequence line, built from the tool and not the arguments', () => {
    const generic = approvalConsequence('not_a_real_tool');
    const missing = Object.entries(TOOL_ACTION_TYPES)
      .filter(([, type]) => NEVER_ALLOW.includes(type) && type !== 'spend')
      .map(([name]) => name)
      .filter((name) => approvalConsequence(name) === generic);
    expect(missing).toEqual([]);
    for (const name of ['mint_habitat_token', 'set_project_monitor', 'memory_forget']) {
      expect(approvalConsequence(name)).not.toMatch(/below|\$\{|undefined/i);
    }
    expect(ACTION_TYPES).toContain('publish');
  });
});

// ---------------------------------------------------------------------------------------------
describe('round 3', () => {
  it('7. an argument outside the declared schema makes browser_extract_recipe a publish', () => {
    const declared = Object.keys(((listMcpToolCatalogue().find((t) => t.name === 'browser_extract_recipe')?.inputSchema as { properties?: object })?.properties) ?? {});
    expect(actionTypeForCall('browser_extract_recipe', {}, declared)).toBe('draft');
    expect(actionTypeForCall('browser_extract_recipe', { [declared[0] ?? 'x']: 'v' }, declared)).toBe('draft');
    expect(actionTypeForCall('browser_extract_recipe', { persist: true }, declared)).toBe('publish');
    expect(actionTypeForCall('browser_extract_recipe', { saveRecipe: 1 }, ['saveRecipe2'])).toBe('publish');
    // Other tools are not affected by unknown keys.
    expect(actionTypeForCall('list_reports', { whatever: 1 }, ['projectId'])).toBe('read');
  });

  it('7. in a live call, an unknown argument is held to the publish rule', async () => {
    const env = makeEnv();
    const p = await newProject(env, 'acct_gov', 'acme.io');
    await setRule(env, p.id, 'publish', 'block');
    const odd = await call(env, 'browser_extract_recipe', { projectId: p.id, mysteryFlag: true });
    expect(odd.data).toMatchObject({ code: 'GOVERNANCE_BLOCKED', reason: 'rule_blocked' });
    const plain = await call(env, 'browser_extract_recipe', { projectId: p.id });
    expect(plain.data.code).not.toBe('GOVERNANCE_BLOCKED');
  });

  it('10. the spend help says free and own-key calls never ask', () => {
    expect(ruleRows(defaultRuleMap()).find((row) => row.type === 'spend')!.help).toContain('Free and own-key calls never ask');
  });

  it('3. deleting a project works with no rules table, and removes the rows when there is one', async () => {
    const env = makeEnv();
    const p = await newProject(env, '88001', 'acme.io');
    await setRule(env, p.id, 'send', 'block');
    expect((await deleteProject(env, '88001', p.id, 'u')).ok).toBe(true);
    expect(await count(env, 'SELECT COUNT(*) AS n FROM project_action_rules WHERE project_id = ?', p.id)).toBe(0);
    const bare = makeEnv();
    const q = await newProject(bare, '88001', 'second.io');
    await bare.DB!.prepare('DROP TABLE project_action_rules').run();
    expect((await deleteProject(bare, '88001', q.id, 'u')).ok).toBe(true);
    expect(await count(bare, 'SELECT COUNT(*) AS n FROM projects WHERE id = ?', q.id)).toBe(0);
  });

  it('4. at most one denied entry per actor, project and reason per minute; the refusal itself is unchanged', async () => {
    const env = makeEnv();
    const p = await newProject(env, '88001', 'acme.io');
    const q = await newProject(env, '88001', 'second.io');
    const denied = () => count(env, `SELECT COUNT(*) AS n FROM org_audit_logs WHERE action = 'project_action_rule_denied'`);
    for (let i = 0; i < 4; i++) {
      const res = await worker.fetch(putRule(p.id, { type: 'delete', mode: 'allow' }, as(88001)), env, ctx);
      expect(res.status).toBe(400);
    }
    expect(await denied()).toBe(1);
    // A different project is a different key.
    await worker.fetch(putRule(q.id, { type: 'delete', mode: 'allow' }, as(88001)), env, ctx);
    expect(await denied()).toBe(2);
  });

  it('5. the logged "from" is the mode the batch replaced, even after a retry', async () => {
    const env = makeEnv();
    const p = await newProject(env, '88001', 'acme.io');
    const orgId = auditOrgIdFor('88001');
    const real = env.DB!;
    let first = true;
    env.DB = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === 'batch') {
          return async (statements: unknown[]) => {
            if (first) {
              first = false;
              // A competing change lands first: it sets the rule to ask and moves the audit chain head.
              await real.prepare('INSERT INTO project_action_rules (project_id, action_type, mode, updated_at, updated_by) VALUES (?, ?, ?, 1, ?)').bind(p.id, 'read', 'ask', 'other').run();
              await recordAuditLogBestEffort(env, { org_id: orgId, actor_id: 'other', action: 'noise', target_id: p.id });
            }
            return (target as unknown as { batch: (s: unknown[]) => Promise<unknown> }).batch(statements);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const res = await writeProjectRule(env, { projectId: p.id, type: 'read', mode: 'block', updatedBy: 'u', audit: { orgId, actorId: 'u' } });
    expect(res).toMatchObject({ ok: true, changed: true, previous: 'ask', mode: 'block' });
    env.DB = real;
    const row = await env.DB!.prepare(`SELECT details FROM org_audit_logs WHERE action = 'project_action_rule_change'`).first<{ details: string }>();
    expect(JSON.parse(row!.details)).toEqual({ actionType: 'read', from: 'ask', to: 'block' });
  });
});

describe('final review', () => {
  it('3. a failed project lookup is refused like a failed rules read, not treated as account-wide', async () => {
    const env = makeEnv();
    const p = await newProject(env, 'acct_gov', 'acme.io');
    await setRule(env, p.id, 'read', 'block');
    const real = env.DB!;
    env.DB = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === 'prepare') {
          return (sql: string) => {
            if (sql.includes('FROM projects WHERE id = ? AND account_id = ?')) throw new Error('D1 unavailable');
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const out = await call(env, 'list_reports', { projectId: p.id });
    expect(out.isError).toBe(true);
    expect(out.data).toMatchObject({ code: 'rules_unavailable' });
    env.DB = real;
    expect(await requests(env)).toBe(0);
  });

  it.each([['true'], ['false']])('6. the approval request detail carries its action type (ORBIT_RULES %s)', async (flag) => {
    const env = makeEnv({ ORBIT_RULES: flag });
    const kinds: Array<[string, Record<string, unknown>, string]> = [
      ['browse_close', { sessionId: 's1' }, 'delete'],
      ['browser_extract_recipe', { target_id: 't1' }, 'draft'],
      ['browser_extract_recipe', { target_id: 't1', save_recipe: true }, 'publish'],
      ['browser_extract_recipe', { target_id: 't1', mystery: 1 }, 'publish'],
      ['not_a_real_tool', { a: 1 }, 'publish'],
    ];
    for (const [toolName, args, expected] of kinds) {
      const made = await createActionRequest(env, { userId: '88001', toolName, args });
      const res = await worker.fetch(api(`/api/mcp-action-requests/${made.id}`, { headers: as(88001) }), env, ctx);
      const body = (await res.json()) as { request: { actionType: string } };
      expect(body.request.actionType, `${toolName} ${JSON.stringify(args)}`).toBe(expected);
    }
  });

  it('6. a request whose details do not parse gets the strictest type its tool can have', () => {
    expect(actionTypeForRequest('browser_extract_recipe', 'not json')).toBe('publish');
    expect(actionTypeForRequest('browser_extract_recipe', '[1,2]')).toBe('publish');
    expect(actionTypeForRequest('browse_close', '{broken')).toBe('delete');
    expect(actionTypeForRequest('list_reports', '')).toBe('read');
    expect(actionTypeForRequest('no_such_tool', '{}')).toBe('publish');
  });

  it('4. recordAuditLog and the rule write share one insert: concurrent writers still make one linear chain', async () => {
    const env = makeEnv();
    await Promise.all([1, 2, 3, 4, 5].map((n) => recordAuditLog(env, { org_id: 'org_chain', actor_id: 'a', action: `act_${n}` })));
    const rows = (await env.DB!.prepare('SELECT prev_hash, hash FROM org_audit_logs WHERE org_id = ? ORDER BY created_at, rowid').bind('org_chain').all<{ prev_hash: string; hash: string }>()).results ?? [];
    expect(rows).toHaveLength(5);
    for (let i = 1; i < rows.length; i++) expect(rows[i].prev_hash).toBe(rows[i - 1].hash);
  });
});
