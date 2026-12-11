/**
 * Orbit in the Telegram bot (Track TM2): /home, /approvals, the decline callback and the approval push.
 * Real SQLite stands in for D1 (tests/helpers/sqliteD1.ts); Telegram is a recording fetch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../worker/index';
import type { Env } from '../worker/env';
import { approveActionRequest, createActionRequest, getOwnedToolRequest } from '../worker/mcpGovernance';
import { evaluateGate } from '../worker/mcpApprovalGate';
import type { McpToolContext } from '../worker/mcpServer';
import { handleTelegramUpdate } from '../worker/telegramBot';
import { cardToTelegramMessage } from '../worker/telegramCards';
import { readActivityCards } from '../worker/orbitActivity';
import { compileDenialRule } from '../worker/denialRule';
import { enforceDualRateLimit } from '../worker/securityHardening';
import { OPT_IN_TTL_SECONDS, readApprovalPush, sendApprovalPush } from '../worker/telegramApprovalPush';
import { upsertAppUser } from '../worker/userStore';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';

// A pass-through wrapper, so one test can make a single card fail to build.
vi.mock('../worker/telegramCards', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../worker/telegramCards')>();
  return { ...actual, cardToTelegramMessage: vi.fn(actual.cardToTelegramMessage) };
});
vi.mock('../worker/denialRule', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../worker/denialRule')>();
  return { ...actual, compileDenialRule: vi.fn(actual.compileDenialRule) };
});
vi.mock('../worker/orbitActivity', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../worker/orbitActivity')>();
  return { ...actual, readActivityCards: vi.fn(actual.readActivityCards) };
});
const realReadActivityCards = (await vi.importActual<typeof import('../worker/orbitActivity')>('../worker/orbitActivity')).readActivityCards;
const realCardToTelegramMessage = (await vi.importActual<typeof import('../worker/telegramCards')>('../worker/telegramCards')).cardToTelegramMessage;

type Call = { method: string; body: Record<string, any> };

let calls: Call[] = [];
let telegramFails: 'no' | 'throw' | 'not_ok' | 'blocked' | 'chat_gone' | 'busy' = 'no';
const kvTtl = new Map<string, number | undefined>();

function installTelegram() {
  calls = [];
  telegramFails = 'no';
  kvTtl.clear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = String(url).split('/').pop() as string;
    calls.push({ method, body: JSON.parse(String(init?.body ?? '{}')) });
    if (telegramFails === 'throw') throw new Error('network down');
    if (telegramFails === 'not_ok') return new Response(JSON.stringify({ ok: false, description: 'Forbidden: bot was blocked by the user' }));
    if (telegramFails === 'blocked') return new Response(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }));
    if (telegramFails === 'chat_gone') return new Response(JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: chat not found' }));
    if (telegramFails === 'busy') return new Response(JSON.stringify({ ok: false, error_code: 429, description: 'Too Many Requests: retry after 5' }));
    return new Response(JSON.stringify({ ok: true, result: {} }));
  }));
}

const sent = (method = 'sendMessage') => calls.filter((c) => c.method === method);

function mockKv(store = new Map<string, string>()): KVNamespace {
  return {
    get: async (key: string, type?: string) => {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === 'json' ? JSON.parse(v) : v;
    },
    put: async (key: string, value: string, opts?: { expirationTtl?: number }) => {
      store.set(key, value);
      kvTtl.set(key, opts?.expirationTtl);
    },
    delete: async (key: string) => { store.delete(key); },
  } as unknown as KVNamespace;
}

const OWNER = 88001;
const LINKED_SECOND_LOGIN = 88002;
const STRANGER = 88003;
const NEVER_SEEN = 88099;
const ACCOUNT = 'acc_owner';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
    LUMINARA_KV: mockKv(),
    DB: createSqliteD1(),
    WEBAPP_URL: 'https://luminarasuite.com/',
    ALLOWED_ORIGINS: 'https://luminarasuite.com',
    BOT_TOKEN: '123456:TEST_TOKEN',
    TELEGRAM_WEBHOOK_SECRET: 's3cret',
    ORBIT_SHELL: 'true',
    ORBIT_TELEGRAM: 'true',
    ...overrides,
  } as Env;
}

/** Two Telegram logins on one account (linked), one unrelated account. */
async function seedUsers(env: Env) {
  for (const id of [OWNER, LINKED_SECOND_LOGIN, STRANGER]) await upsertAppUser(env, { id: String(id), source: 'telegram' });
  const db = env.DB as SqliteD1;
  db.sqlite.prepare('UPDATE users SET account_id = ? WHERE id IN (?, ?)').run(ACCOUNT, String(OWNER), String(LINKED_SECOND_LOGIN));
}

const status = (env: Env, id: string): { status: string; decided_by: string | null } =>
  (env.DB as SqliteD1).sqlite.prepare('SELECT status, decided_by FROM mcp_action_requests WHERE id = ?').get(id);

const settle = () => new Promise((r) => setTimeout(r, 40));

async function pending(env: Env, tool = 'prepare_cms_mcp_call', args: Record<string, unknown> = { n: Math.random() }) {
  return (await createActionRequest(env, { userId: ACCOUNT, toolName: tool, projectId: null, args })).id;
}

/**
 * An agent call that needs approval, through the approval gate (the one place that creates the request
 * and pushes it). Returns the request id. `account` is the account the call belongs to.
 */
async function ask(target: Env, tool: string, args: Record<string, unknown>, account = ACCOUNT): Promise<string> {
  const ctx = { env: target, planId: 'free', accountId: account, user: { id: account } } as unknown as McpToolContext;
  const outcome = await evaluateGate({
    ctx, name: tool, tool: { inputSchema: {} }, args, projectId: null, dataAccountId: account, subscriptionActive: true, creditClass: 'free',
  });
  if (outcome.kind !== 'respond') throw new Error('the call was expected to ask for approval');
  return String((outcome.result.structuredContent as { actionRequestId: string }).actionRequestId);
}

const message = (from: number, text: string) => ({ message: { chat: { id: from, type: 'private' }, from: { id: from }, text } });
const tap = (from: number, data: string, over: Record<string, unknown> = {}) => ({
  callback_query: { id: `cb_${Math.random()}`, from: { id: from }, data, message: { message_id: 55, chat: { id: from, type: 'private' } }, ...over },
});

let env: Env;
beforeEach(async () => {
  vi.mocked(cardToTelegramMessage).mockImplementation(realCardToTelegramMessage);
  vi.mocked(readActivityCards).mockImplementation(realReadActivityCards);
  vi.mocked(compileDenialRule).mockClear();
  installTelegram();
  env = makeEnv();
  await seedUsers(env);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('decline callback: "Not this one"', () => {
  it('declines for the linked owner, answers the tap, and edits the message to the outcome', async () => {
    const id = await pending(env);
    await handleTelegramUpdate(tap(OWNER, `od:${id}`), env);
    expect(status(env, id)).toEqual({ status: 'denied', decided_by: String(OWNER) });
    const answer = sent('answerCallbackQuery')[0];
    expect(answer.body.text).toBe('Declined.');
    const edit = sent('editMessageText')[0];
    expect(edit.body).toMatchObject({ chat_id: OWNER, message_id: 55, parse_mode: 'HTML', reply_markup: { inline_keyboard: [] } });
    expect(edit.body.text).toContain('You said not this one. Nothing was run.');
    const audit = (env.DB as SqliteD1).sqlite.prepare("SELECT action, actor_id FROM org_audit_logs WHERE action = 'mcp_action_deny'").get();
    expect(audit).toMatchObject({ actor_id: String(OWNER) });
  });

  it('works for a second Telegram login linked to the same account', async () => {
    const id = await pending(env);
    await handleTelegramUpdate(tap(LINKED_SECOND_LOGIN, `od:${id}`), env);
    expect(status(env, id).status).toBe('denied');
  });

  it('a Telegram user on another account changes nothing and is told so, and the message is left alone', async () => {
    const id = await pending(env);
    await handleTelegramUpdate(tap(STRANGER, `od:${id}`), env);
    expect(status(env, id)).toEqual({ status: 'pending', decided_by: null });
    expect(sent('answerCallbackQuery')[0].body.text).toMatch(/not on your account.*Nothing changed/);
    expect(sent('editMessageText')).toHaveLength(0);
  });

  it('a Telegram user the app has never seen (unlinked) changes nothing', async () => {
    const id = await pending(env);
    await handleTelegramUpdate(tap(NEVER_SEEN, `od:${id}`), env);
    expect(status(env, id).status).toBe('pending');
    expect(sent('answerCallbackQuery')[0].body.text).toMatch(/Nothing changed/);
    expect(sent('editMessageText')).toHaveLength(0);
  });

  it('a request that does not exist answers like another account\'s', async () => {
    await handleTelegramUpdate(tap(OWNER, 'od:00000000-0000-4000-8000-000000000000'), env);
    expect(sent('answerCallbackQuery')[0].body.text).toMatch(/not on your account, or it no longer exists/);
  });

  it('a replayed tap changes nothing the second time', async () => {
    const id = await pending(env);
    await handleTelegramUpdate(tap(OWNER, `od:${id}`), env);
    const decided = status(env, id);
    calls.length = 0;
    await handleTelegramUpdate(tap(OWNER, `od:${id}`), env);
    expect(status(env, id)).toEqual(decided);
    expect(sent('answerCallbackQuery')[0].body.text).toBe('Already decided. Nothing changed.');
    expect(sent('editMessageText')[0].body.text).toContain('Already declined.');
  });

  it('an already approved request stays approved', async () => {
    const id = await pending(env);
    expect(await approveActionRequest(env, id, String(OWNER), ACCOUNT)).toBe(true);
    await handleTelegramUpdate(tap(OWNER, `od:${id}`), env);
    expect(status(env, id).status).toBe('approved');
    expect(sent('editMessageText')[0].body.text).toContain('Already approved in the app.');
  });

  it('an expired request is not touched and says it expired', async () => {
    const id = await pending(env);
    (env.DB as SqliteD1).sqlite.prepare('UPDATE mcp_action_requests SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, id);
    await handleTelegramUpdate(tap(OWNER, `od:${id}`), env);
    expect(status(env, id).status).toBe('pending');
    expect(sent('answerCallbackQuery')[0].body.text).toMatch(/expired/);
    expect(sent('editMessageText')[0].body.text).toContain('This request expired. Nothing was run.');
  });

  it('only decides a tool request: a budget override row cannot be declined this way', async () => {
    const db = (env.DB as SqliteD1).sqlite;
    db.prepare(
      "INSERT INTO mcp_action_requests (id, user_id, project_id, tool_name, args_json, args_hash, status, expires_at, created_at, kind) VALUES ('budget_row_00000001', ?, NULL, 'x', '{}', NULL, 'pending', ?, ?, 'budget_override')",
    ).run(ACCOUNT, Date.now() + 60000, Date.now());
    await handleTelegramUpdate(tap(OWNER, 'od:budget_row_00000001'), env);
    expect(status(env, 'budget_row_00000001').status).toBe('pending');
  });

  it('a tap that is not from a private chat changes nothing', async () => {
    const id = await pending(env);
    await handleTelegramUpdate(tap(OWNER, `od:${id}`, { message: { message_id: 1, chat: { id: -100, type: 'supergroup' } } }), env);
    expect(status(env, id).status).toBe('pending');
  });

  it('malformed or foreign callback_data is acknowledged and ignored', async () => {
    const id = await pending(env);
    for (const data of [`ap:${id}`, `approve:${id}`, 'od:', 'zzz', 'od:' + 'x'.repeat(80)]) await handleTelegramUpdate(tap(OWNER, data), env);
    expect(status(env, id).status).toBe('pending');
    expect(sent('editMessageText')).toHaveLength(0);
  });

  it('"Not now" only removes the buttons; nothing is stored', async () => {
    const before = (env.DB as SqliteD1).sqlite.prepare('SELECT COUNT(*) AS n FROM mcp_action_requests').get().n;
    await handleTelegramUpdate(tap(OWNER, 'nn'), env);
    expect(sent('editMessageReplyMarkup')[0].body).toMatchObject({ chat_id: OWNER, message_id: 55, reply_markup: { inline_keyboard: [] } });
    expect(sent('answerCallbackQuery')[0].body.text).toBe('Skipped.');
    expect((env.DB as SqliteD1).sqlite.prepare('SELECT COUNT(*) AS n FROM mcp_action_requests').get().n).toBe(before);
  });

  it('with ORBIT_TELEGRAM off a callback is ignored exactly as before: no Telegram call, nothing decided', async () => {
    const off = makeEnv({ ORBIT_TELEGRAM: 'false', DB: env.DB });
    const id = await pending(off);
    await handleTelegramUpdate(tap(OWNER, `od:${id}`), off);
    expect(calls).toHaveLength(0);
    expect(status(off, id).status).toBe('pending');
    // And with the shell off, the Telegram flag alone is not enough.
    const noShell = makeEnv({ ORBIT_SHELL: 'false', DB: env.DB });
    await handleTelegramUpdate(tap(OWNER, `od:${id}`), noShell);
    expect(calls).toHaveLength(0);
  });

  it('a failing Telegram edit does not undo the decline', async () => {
    const id = await pending(env);
    telegramFails = 'not_ok';
    await handleTelegramUpdate(tap(OWNER, `od:${id}`), env);
    expect(status(env, id).status).toBe('denied');
  });
});

describe('/home', () => {
  const home = (from = OWNER) => handleTelegramUpdate(message(from, '/home'), env);
  const texts = () => sent().map((c) => String(c.body.text));

  it('is an unknown command, as today, while the flag is off', async () => {
    const off = makeEnv({ ORBIT_TELEGRAM: 'false', DB: env.DB });
    await handleTelegramUpdate(message(OWNER, '/home'), off);
    expect(texts()[0]).toMatch(/^Unknown command/);
  });

  it('asks a person the app has never seen to open it first, and shows no cards', async () => {
    await pending(env);
    await home(NEVER_SEEN);
    expect(sent()).toHaveLength(1);
    expect(texts()[0]).toMatch(/Open Luminara Suite once/);
    expect(sent()[0].body.reply_markup.inline_keyboard[0][0].web_app.url).toBe('https://luminarasuite.com/?orbit_open=home');
  });

  it('says so when there is nothing to show', async () => {
    await home();
    expect(sent()).toHaveLength(1);
    expect(texts()[0]).toMatch(/Nothing needs you right now/);
  });

  it('sends the account\'s own cards, with Show me and Not this one on an approval', async () => {
    const id = await pending(env);
    await createActionRequest(env, { userId: 'someone_else', toolName: 'browse_goal', projectId: null, args: { n: 1 } });
    await home();
    expect(sent()).toHaveLength(1);
    const [msg] = sent();
    expect(msg.body).toMatchObject({ chat_id: OWNER, parse_mode: 'HTML' });
    expect(msg.body.text).toContain('Fixer asks for your OK');
    const row = msg.body.reply_markup.inline_keyboard[0];
    expect(row[0].web_app.url).toBe(`https://luminarasuite.com/?mcp_approval=${id}`);
    expect(row[1].callback_data).toBe(`od:${id}`);
  });

  it('shows exactly five cards when there are five', async () => {
    for (let i = 0; i < 5; i++) await pending(env, 'prepare_cms_mcp_call', { i });
    await home();
    expect(sent()).toHaveLength(5);
    expect(texts().every((t) => t.includes('asks for your OK'))).toBe(true);
  });

  it('never sends more than five messages: with more than five cards it shows four and says there is more', async () => {
    for (let i = 0; i < 9; i++) await pending(env, 'prepare_cms_mcp_call', { i });
    await home();
    expect(sent()).toHaveLength(5);
    expect(texts()[4]).toMatch(/There is more than this/);
    expect(texts().slice(0, 4).every((t) => t.includes('asks for your OK'))).toBe(true);
  });

  it('is rate limited per person', async () => {
    for (let i = 0; i < 6; i++) await home();
    calls.length = 0;
    await home();
    expect(texts()).toEqual(['Too many /home requests. Try again in a few minutes.']);
  });

  it('answers plainly when the cards cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(readActivityCards).mockRejectedValueOnce(new Error('db down'));
    await home();
    expect(texts()[0]).toMatch(/could not read your activity/);
  });

  it('shows what it can read when one source fails (the feed counts it as empty)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await pending(env);
    (env.DB as SqliteD1).sqlite.exec('DROP TABLE audit_runs');
    await home();
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain('asks for your OK');
  });
});

describe('/approvals: the opt-in (default off)', () => {
  const say = (text: string, from = OWNER) => handleTelegramUpdate(message(from, text), env);
  const last = () => String(sent().at(-1)?.body.text);

  it('is off until asked, then on, then off again', async () => {
    await say('/approvals');
    expect(last()).toBe('Approval messages are off. Send /approvals on or /approvals off to change it.');
    expect(await readApprovalPush(env, ACCOUNT)).toBeNull();
    await say('/approvals on');
    expect(last()).toMatch(/^Approval messages are on/);
    expect(await readApprovalPush(env, ACCOUNT)).toEqual({ chatId: OWNER, userId: OWNER });
    await say('/approvals');
    expect(last()).toMatch(/are on\./);
    await say('/approvals off');
    expect(last()).toBe('Approval messages are off.');
    expect(await readApprovalPush(env, ACCOUNT)).toBeNull();
  });

  it('refuses a person the app has never seen, and an unknown word', async () => {
    await say('/approvals on', NEVER_SEEN);
    expect(last()).toMatch(/Open Luminara Suite once/);
    expect(await readApprovalPush(env, String(NEVER_SEEN))).toBeNull();
    await say('/approvals maybe');
    expect(last()).toBe('Send /approvals on or /approvals off.');
  });

  it('says so when the setting cannot be saved', async () => {
    const noKv = makeEnv({ LUMINARA_KV: undefined, DB: env.DB });
    await handleTelegramUpdate(message(OWNER, '/approvals on'), noKv);
    expect(last()).toBe('I could not save that. Nothing changed.');
  });

  it('is an unknown command while the flag is off, and /help lists the new commands only when on', async () => {
    const off = makeEnv({ ORBIT_TELEGRAM: 'false', DB: env.DB });
    await handleTelegramUpdate(message(OWNER, '/approvals on'), off);
    expect(last()).toMatch(/^Unknown command/);
    expect(await readApprovalPush(off, ACCOUNT)).toBeNull();
    calls.length = 0;
    await handleTelegramUpdate(message(OWNER, '/help'), off);
    expect(last()).not.toContain('/approvals');
    calls.length = 0;
    await handleTelegramUpdate(message(OWNER, '/help'), env);
    expect(last()).toContain('/home - ');
    expect(last()).toContain('/approvals on|off');
  });
});

describe('approval push: one call where a request is created', () => {
  const optIn = () => handleTelegramUpdate(message(OWNER, '/approvals on'), env).then(() => { calls.length = 0; });

  it('sends nothing for an owner who has not opted in', async () => {
    await ask(env, 'prepare_cms_mcp_call', { a: 1 });
    await settle();
    expect(calls).toHaveLength(0);
    expect(await sendApprovalPush(env, { requestId: 'r', accountId: ACCOUNT, toolName: 'prepare_cms_mcp_call' })).toBe('not_opted_in');
  });

  it('creating a request on its own pushes nothing: the push is the approval gate\'s call', async () => {
    await optIn();
    await createActionRequest(env, { userId: ACCOUNT, toolName: 'browse_goal', projectId: null, args: { direct: true } });
    await settle();
    expect(calls).toHaveLength(0);
  });

  it('sends one message once opted in, naming the teammate and the action type only', async () => {
    await optIn();
    const id = await ask(env, 'prepare_cms_mcp_call', { domain: 'secret-client.example', note: 'private words' });
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    const push = sent()[0].body;
    expect(push.chat_id).toBe(OWNER);
    expect(push.text).toBe('<b>Fixer asks for your OK</b>\nWants to prepare a change to your website.\nTap Show me for the details.');
    expect(push.text).not.toMatch(/secret-client|private words/);
    expect(push.reply_markup.inline_keyboard[0][0].web_app.url).toBe(`https://luminarasuite.com/?mcp_approval=${id}`);
    expect(push.reply_markup.inline_keyboard[0][1].callback_data).toBe(`od:${id}`);
  });

  it('sends once for a repeated call: the second create reuses the pending request and does not push again', async () => {
    await optIn();
    const args = { same: true };
    const first = await ask(env, 'browse_goal', args);
    const again = await ask(env, 'browse_goal', args);
    expect(again).toBe(first);
    await settle();
    expect(sent()).toHaveLength(1);
    expect(sent()[0].body.text).toContain('Auditor asks for your OK');
  });

  it('sends nothing for another account\'s request, or with the flag off', async () => {
    await optIn();
    await ask(env, 'browse_goal', { x: 1 }, 'other_account');
    await settle();
    expect(calls).toHaveLength(0);
    const off = makeEnv({ ORBIT_TELEGRAM: 'false', DB: env.DB, LUMINARA_KV: env.LUMINARA_KV });
    await ask(off, 'browse_goal', { x: 2 });
    await settle();
    expect(calls).toHaveLength(0);
  });

  it('sends nothing once the Telegram user who opted in is no longer linked to the account', async () => {
    await optIn();
    (env.DB as SqliteD1).sqlite.prepare('UPDATE users SET account_id = ? WHERE id = ?').run('acc_elsewhere', String(OWNER));
    expect(await sendApprovalPush(env, { requestId: 'r', accountId: ACCOUNT, toolName: 'browse_goal' })).toBe('unlinked');
    expect(calls).toHaveLength(0);
  });

  it('a Telegram failure never breaks request creation, and logs no message content', async () => {
    await optIn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const mode of ['throw', 'not_ok'] as const) {
      telegramFails = mode;
      const id = await ask(env, 'prepare_cms_mcp_call', { mode, secret: 'do-not-log' });
      expect(status(env, id).status).toBe('pending');
    }
    await settle();
    const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('orbit_tg_push_failed');
    expect(logged).not.toMatch(/do-not-log|Wants to run|asks for your OK/);
  });

  it('creating a request does not wait for Telegram', async () => {
    await optIn();
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    const created = await Promise.race([
      ask(env, 'browse_goal', { hang: true }),
      new Promise<'waited'>((r) => setTimeout(() => r('waited'), 1500)),
    ]);
    expect(created).not.toBe('waited');
  });

  it('creating a request needs no Telegram at all when BOT_TOKEN is missing', async () => {
    const noBot = makeEnv({ BOT_TOKEN: undefined, DB: env.DB, LUMINARA_KV: env.LUMINARA_KV });
    await handleTelegramUpdate(message(OWNER, '/approvals on'), env);
    calls.length = 0;
    const id = await ask(noBot, 'browse_goal', { z: 1 });
    await settle();
    expect(status(env, id).status).toBe('pending');
    expect(calls).toHaveLength(0);
  });
});

describe('the webhook secret is still enforced on the new paths', () => {
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const post = (body: unknown, secret?: string) =>
    worker.fetch(
      new Request('https://luminarasuite.com/api/telegram/webhook', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'cf-connecting-ip': '149.154.167.9', ...(secret === undefined ? {} : { 'x-telegram-bot-api-secret-token': secret }) },
      }),
      env,
      ctx,
    );

  it('refuses /home, /approvals and a decline tap with a wrong or missing secret, and does nothing', async () => {
    const id = await pending(env);
    for (const update of [message(OWNER, '/home'), message(OWNER, '/approvals on'), tap(OWNER, `od:${id}`)]) {
      expect((await post(update, 'nope')).status).toBe(401);
      expect((await post(update)).status).toBe(401);
    }
    await settle();
    expect(calls).toHaveLength(0);
    expect(status(env, id).status).toBe('pending');
    expect(await readApprovalPush(env, ACCOUNT)).toBeNull();
  });

  it('accepts the same updates with the right secret', async () => {
    const id = await pending(env);
    const queued: Promise<unknown>[] = [];
    const queueCtx = { waitUntil: (p: Promise<unknown>) => { queued.push(p); }, passThroughOnException: () => {} } as unknown as ExecutionContext;
    const res = await worker.fetch(
      new Request('https://luminarasuite.com/api/telegram/webhook', {
        method: 'POST',
        body: JSON.stringify(tap(OWNER, `od:${id}`)),
        headers: { 'cf-connecting-ip': '149.154.167.9', 'x-telegram-bot-api-secret-token': 's3cret' },
      }),
      env,
      queueCtx,
    );
    expect(res.status).toBe(200);
    await Promise.all(queued);
    expect(status(env, id).status).toBe('denied');
  });
});

describe('ownership helper', () => {
  it('getOwnedToolRequest answers null for another account, which is what the callback relies on', async () => {
    const id = await pending(env);
    expect(await getOwnedToolRequest(env, id, 'acc_other')).toBeNull();
    expect((await getOwnedToolRequest(env, id, ACCOUNT))?.id).toBe(id);
  });
});

describe('decline callback: only a private chat counts', () => {
  it('a tap with no message attached changes nothing', async () => {
    const id = await pending(env);
    await handleTelegramUpdate(tap(OWNER, `od:${id}`, { message: undefined }), env);
    expect(status(env, id).status).toBe('pending');
    expect(sent('answerCallbackQuery')).toHaveLength(1);
    expect(sent('editMessageText')).toHaveLength(0);
  });

  it('a tap whose message carries no chat type changes nothing', async () => {
    const id = await pending(env);
    await handleTelegramUpdate(tap(OWNER, `od:${id}`, { message: { message_id: 1, chat: { id: OWNER } } }), env);
    expect(status(env, id).status).toBe('pending');
    await handleTelegramUpdate(tap(OWNER, `od:${id}`, { message: { message_id: 1 } }), env);
    expect(status(env, id).status).toBe('pending');
  });

  it('a tap from a private chat still declines', async () => {
    const id = await pending(env);
    await handleTelegramUpdate(tap(OWNER, `od:${id}`), env);
    expect(status(env, id).status).toBe('denied');
  });
});

describe('/home: one bad card does not hide the rest', () => {
  it('sends the other cards when one cannot be built', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 3; i++) await pending(env, 'prepare_cms_mcp_call', { i });
    vi.mocked(cardToTelegramMessage).mockImplementationOnce(() => { throw new Error('bad card'); });
    await handleTelegramUpdate(message(OWNER, '/home'), env);
    expect(sent()).toHaveLength(2);
    expect(sent().every((c) => String(c.body.text).includes('asks for your OK'))).toBe(true);
  });

  it('shares the activity feed\'s per-account limit and counts once', async () => {
    // 59 reads of GET /api/activity from the same account, then /home is the 60th and the next is refused.
    for (let i = 0; i < 59; i++) await enforceDualRateLimit(env, { action: 'orbit_activity', accountId: ACCOUNT, ip: '203.0.113.7', limitPerKey: 60, windowSec: 60 });
    await handleTelegramUpdate(message(OWNER, '/home'), env);
    expect(String(sent()[0].body.text)).toMatch(/Nothing needs you/);
    calls.length = 0;
    await handleTelegramUpdate(message(OWNER, '/home'), env);
    expect(sent().map((c) => c.body.text)).toEqual(['Too many /home requests. Try again in a few minutes.']);
  });
});

describe('approval push: the hourly cap', () => {
  const OTHER_LOGIN = 88004;
  const OTHER_ACCOUNT = 'acc_other';
  const input = (n: number, accountId = ACCOUNT) => ({ requestId: `req${n}`, accountId, toolName: 'browse_goal' });
  const optIn = (from = OWNER) => handleTelegramUpdate(message(from, '/approvals on'), env).then(() => { calls.length = 0; });

  it('sends five, then one note, then nothing', async () => {
    await optIn();
    const results: string[] = [];
    for (let n = 1; n <= 7; n++) results.push(await sendApprovalPush(env, input(n)));
    expect(results).toEqual(['sent', 'sent', 'sent', 'sent', 'sent', 'noted', 'capped']);
    expect(sent()).toHaveLength(6);
    expect(sent()[5].body.text).toBe('More requests are waiting. Open the app to see them.');
    expect(sent()[5].body.reply_markup.inline_keyboard[0][0].web_app.url).toBe('https://luminarasuite.com/?orbit_open=home');
    // Nothing else was sent, and the note carries no request detail.
    expect(sent().slice(0, 5).every((c) => String(c.body.text).includes('asks for your OK'))).toBe(true);
  });

  it('counts per account: another account is not held back', async () => {
    await upsertAppUser(env, { id: String(OTHER_LOGIN), source: 'telegram' });
    (env.DB as SqliteD1).sqlite.prepare('UPDATE users SET account_id = ? WHERE id = ?').run(OTHER_ACCOUNT, String(OTHER_LOGIN));
    await optIn();
    await optIn(OTHER_LOGIN);
    for (let n = 1; n <= 7; n++) await sendApprovalPush(env, input(n));
    calls.length = 0;
    expect(await sendApprovalPush(env, input(1, OTHER_ACCOUNT))).toBe('sent');
    expect(sent()).toHaveLength(1);
    expect(sent()[0].body.chat_id).toBe(OTHER_LOGIN);
  });

  it('creating a request is never held back by the cap, and the request is stored', async () => {
    await optIn();
    for (let n = 1; n <= 7; n++) await sendApprovalPush(env, input(n));
    calls.length = 0;
    const created = await Promise.race([
      ask(env, 'browse_goal', { over: 'cap' }),
      new Promise<'waited'>((r) => setTimeout(() => r('waited'), 1500)),
    ]);
    expect(created).not.toBe('waited');
    expect(status(env, created as string).status).toBe('pending');
    await settle();
    expect(calls).toHaveLength(0);
  });

  it('the six requests an hour from real creates send five pushes and one note', async () => {
    await optIn();
    for (let n = 0; n < 7; n++) {
      await ask(env, 'browse_goal', { n });
      await settle();
    }
    expect(sent()).toHaveLength(6);
    expect(sent().filter((c) => String(c.body.text).startsWith('More requests are waiting'))).toHaveLength(1);
  });
});

describe('approval push: the opt-in is cleaned up and expires', () => {
  const key = `orbit:tgpush:${ACCOUNT}`;
  const optIn = () => handleTelegramUpdate(message(OWNER, '/approvals on'), env).then(() => { calls.length = 0; });

  it('"on" stores the opt-in for 90 days', async () => {
    await optIn();
    expect(OPT_IN_TTL_SECONDS).toBe(90 * 24 * 60 * 60);
    expect(kvTtl.get(key)).toBe(7776000);
  });

  it('a delivered push renews the 90 days', async () => {
    await optIn();
    kvTtl.delete(key);
    expect(await sendApprovalPush(env, { requestId: 'r1', accountId: ACCOUNT, toolName: 'browse_goal' })).toBe('sent');
    expect(kvTtl.get(key)).toBe(7776000);
  });

  it('removes the opt-in when the bot was blocked', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await optIn();
    telegramFails = 'blocked';
    expect(await sendApprovalPush(env, { requestId: 'r1', accountId: ACCOUNT, toolName: 'browse_goal' })).toBe('failed');
    expect(await readApprovalPush(env, ACCOUNT)).toBeNull();
  });

  it('removes the opt-in when the chat is not found', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await optIn();
    telegramFails = 'chat_gone';
    expect(await sendApprovalPush(env, { requestId: 'r1', accountId: ACCOUNT, toolName: 'browse_goal' })).toBe('failed');
    expect(await readApprovalPush(env, ACCOUNT)).toBeNull();
  });

  it('keeps the opt-in on any other failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await optIn();
    for (const mode of ['busy', 'not_ok'] as const) {
      telegramFails = mode;
      expect(await sendApprovalPush(env, { requestId: `r${mode}`, accountId: ACCOUNT, toolName: 'browse_goal' })).toBe('failed');
    }
    expect(await readApprovalPush(env, ACCOUNT)).toEqual({ chatId: OWNER, userId: OWNER });
  });

  it('a second login turning it on replaces the first', async () => {
    await optIn();
    await handleTelegramUpdate(message(LINKED_SECOND_LOGIN, '/approvals on'), env);
    expect(await readApprovalPush(env, ACCOUNT)).toEqual({ chatId: LINKED_SECOND_LOGIN, userId: LINKED_SECOND_LOGIN });
  });
});

describe('decline callback: the same denial step as the web', () => {
  it('goes through the shared denial helper with the request\'s own values, and teaches no rule without a reason', async () => {
    const id = await pending(env, 'prepare_cms_mcp_call', { domain: 'acme.io', n: 1 });
    await handleTelegramUpdate(tap(OWNER, `od:${id}`), env);
    expect(status(env, id).status).toBe('denied');
    expect(compileDenialRule).toHaveBeenCalledTimes(1);
    expect(vi.mocked(compileDenialRule).mock.calls[0][1]).toMatchObject({ accountId: ACCOUNT, userId: String(OWNER), requestId: id, toolName: 'prepare_cms_mcp_call', projectId: null });
    expect(vi.mocked(compileDenialRule).mock.calls[0][1].reason).toBeUndefined();
  });

  it('a rule that fails to compile never undoes the decline', async () => {
    vi.mocked(compileDenialRule).mockRejectedValueOnce(new Error('boom'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const id = await pending(env);
    await handleTelegramUpdate(tap(OWNER, `od:${id}`), env);
    expect(status(env, id).status).toBe('denied');
    expect(sent('editMessageText')[0].body.text).toContain('You said not this one');
  });
});
