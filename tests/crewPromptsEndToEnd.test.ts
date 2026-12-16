/**
 * End-to-end proof for spec 0034: real handlers, a SQLite D1 with every migration, and
 * only the model and network stubbed. Each test captures what would leave the Worker
 * (the request to the model, the SSE stream, the HTTP response) and checks it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../worker/index';
import type { Env } from '../worker/index';
import { handleOracleChatSse } from '../worker/oracleChat';
import { listRecentCorrections, recordCorrection, publishGatedPrompt, rollbackGatedPrompt } from '../worker/rsiCorrections';
import { upsertAgentSkillVersion } from '../worker/agentSkills';
import { rememberConstraint } from '../worker/scopedMemory';
import { createProject } from '../worker/projectService';
import type { HostedIdentity } from '../worker/userTypes';
import { CREW_CONSTITUTION, SURFACE_PROMPTS, TEAMMATE_PROMPTS, findForeignBrands } from '../services/prompts/crew';
import { HEALTH_CLAIM_RULE } from '../services/audit/healthClaimGuard';
import { createSqliteD1 } from './helpers/sqliteD1';
import { OWNER_STAMPS } from '../worker/memoryTrust';

const user: HostedIdentity = { id: 'user_crew', accountId: 'acct_crew' } as HostedIdentity;

type ModelCall = { url: string; body: { messages: Array<{ role: string; content: string }> } };

function oracleEnv(db = createSqliteD1()): Env {
  return { ORACLE_SERVER_ENABLED: 'true', GROQ_API_KEY: 'gsk_test', DB: db } as unknown as Env;
}

/** Stub the model: record each request and stream `reply` back as one SSE token. */
function stubModel(reply = 'Your site needs clearer opening hours.'): ModelCall[] {
  const calls: ModelCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body: string }) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      const frame = `data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\ndata: [DONE]\n\n`;
      return new Response(frame, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }),
  );
  return calls;
}

function sseEvents(body: string): Array<{ event: string; data: any }> {
  const out: Array<{ event: string; data: any }> = [];
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startsWith('event: ') && lines[i + 1]?.startsWith('data: ')) {
      out.push({ event: lines[i].slice(7), data: JSON.parse(lines[i + 1].slice(6)) });
    }
  }
  return out;
}

async function chat(env: Env, body: Record<string, unknown>) {
  const res = await handleOracleChatSse(
    new Request('https://luminarasuite.com/api/oracle/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env,
    user,
  );
  const text = await res.text();
  return { status: res.status, events: sseEvents(text) };
}

describe('hosted Oracle chat sends the crew prompt (web, desktop, Mini App)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('web: the model receives constitution, Oracle role, web surface, Oracle rules and the message', async () => {
    const calls = stubModel();
    const { status, events } = await chat(oracleEnv(), { message: 'Explain my audit report findings' });
    expect(status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('api.groq.com');
    const [system, ...rest] = calls[0].body.messages;
    expect(system.role).toBe('system');
    expect(system.content.startsWith(CREW_CONSTITUTION)).toBe(true);
    expect(system.content).toContain(TEAMMATE_PROMPTS.oracle);
    expect(system.content).toContain(SURFACE_PROMPTS.web);
    expect(system.content).toContain('# Methods for this request');
    expect(system.content).toContain('Oracle rules: answer in plain English.');
    expect(system.content.split(HEALTH_CLAIM_RULE)).toHaveLength(2);
    expect(findForeignBrands(system.content)).toEqual([]);
    expect(rest[rest.length - 1]).toEqual({ role: 'user', content: 'Explain my audit report findings' });
    expect(events.map((e) => e.event)).toContain('done');
  });

  it('desktop: the desktop surface replaces the web surface; an unknown surface falls back to web', async () => {
    const calls = stubModel();
    await chat(oracleEnv(), { message: 'hello', surface: 'desktop' });
    expect(calls[0].body.messages[0].content).toContain(SURFACE_PROMPTS.desktop);
    expect(calls[0].body.messages[0].content).not.toContain(SURFACE_PROMPTS.web);
    await chat(oracleEnv(), { message: 'hello', surface: 'something-else' });
    expect(calls[1].body.messages[0].content).toContain(SURFACE_PROMPTS.web);
  });

  it('mobile and chat: each surface sends its own surface rules', async () => {
    const calls = stubModel();
    await chat(oracleEnv(), { message: 'hello', surface: 'mobile' });
    await chat(oracleEnv(), { message: 'hello', surface: 'chat' });
    expect(calls[0].body.messages[0].content).toContain(SURFACE_PROMPTS.mobile);
    expect(calls[0].body.messages[0].content).not.toContain(SURFACE_PROMPTS.web);
    expect(calls[1].body.messages[0].content).toContain(SURFACE_PROMPTS.chat);
    expect(calls[1].body.messages[0].content).not.toContain(SURFACE_PROMPTS.web);
  });

  it('saved memory and owner rules follow the Oracle rules, and a brand named only there is still flagged in a reply', async () => {
    const db = createSqliteD1();
    const env = { ...oracleEnv(db), MEMORY_RECALL_V2: 'true' } as unknown as Env;
    await db
      .prepare(
        `INSERT INTO memory_facts (id, account_id, text, source, created_at, metadata_json)
         VALUES ('mem_bakery', 'acct_crew', 'The bakery opens at seven on weekdays', 'hosted', ?, '{}')`,
      )
      .bind(Date.now())
      .run();
    const saved = await rememberConstraint(env, {
      trust: OWNER_STAMPS.habitatRule,
      accountId: 'acct_crew',
      projectId: null,
      domain: null,
      text: 'Never compare us with ChatGPT in replies',
      source: 'test',
    });
    expect(saved.ok).toBe(true);

    const calls = stubModel('I will not compare you with ChatGPT.');
    const { events } = await chat(env, { message: 'When does the bakery open?' });
    const system = calls[0].body.messages[0].content;
    const rulesAt = system.indexOf('Oracle rules: answer in plain English.');
    const memoryAt = system.indexOf('## Account memory (retrieved)');
    const ownerAt = system.indexOf('## Owner rules');
    expect(rulesAt).toBeGreaterThan(0);
    expect(memoryAt).toBeGreaterThan(rulesAt);
    expect(ownerAt).toBeGreaterThan(memoryAt);
    expect(system).toContain('The bakery opens at seven on weekdays');
    expect(system).toContain('Never compare us with ChatGPT in replies');
    // The constitution says not to repeat another assistant's name even when the owner names it,
    // so memory and owner rules never make a name acceptable; only tool evidence can.
    expect(events.find((e) => e.event === 'monitor')?.data?.flags).toContain('foreign_brand_named');
  });

  it("with a project in scope, only that site's corrections reach the prompt", async () => {
    const db = createSqliteD1();
    const env = oracleEnv(db);
    const project = await createProject(env, 'acct_crew', { domain: 'bakery.example', name: 'Bakery' });
    if (!project.ok) throw new Error(project.error);
    const correction = (domain: string, bad: string, good: string) =>
      recordCorrection(env, 'acct_crew', {
        domain,
        prompt: 'When are you open?',
        badExcerpt: bad,
        goodExcerpt: good,
        sourceRefs: ['chat:turn-1'],
      });
    await correction('www.bakery.example', 'We are open on Sundays', 'We are closed on Sundays');
    await correction('bakery.example', 'Bread is 2 pounds', 'Bread is 3 pounds');
    await correction('florist.example', 'We deliver on Mondays', 'We deliver on Tuesdays');

    const calls = stubModel();
    await chat(env, { message: 'When are we open?', projectId: project.project.id });
    await chat(env, { message: 'When are we open?' });
    const scoped = calls[0].body.messages[0].content;
    const unscoped = calls[1].body.messages[0].content;
    expect(scoped).toContain('We are closed on Sundays');
    expect(scoped).toContain('Bread is 3 pounds');
    expect(scoped).not.toContain('We deliver on Tuesdays');
    expect(unscoped).toContain('- For www.bakery.example:');
    expect(unscoped).toContain('- For bakery.example:');
    expect(unscoped).toContain('- For florist.example:');

    // Stale, deleted or foreign projectId must not fall back to all-site corrections.
    await chat(env, { message: 'When are we open?', projectId: 'proj_missing_or_foreign' });
    const missingScope = calls[2].body.messages[0].content;
    expect(missingScope).not.toContain('We are closed on Sundays');
    expect(missingScope).not.toContain('We deliver on Tuesdays');

    // listRecentCorrections normalizes uppercase and leading www. on the domain filter.
    const normalized = await listRecentCorrections(env, 'acct_crew', { domain: 'WWW.BAKERY.EXAMPLE', limit: 8 });
    expect(normalized).toHaveLength(2);
  });

  it('still answers with the bundled Oracle role when agent_skills throws a transient D1 error', async () => {
    const db = createSqliteD1();
    const broken = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== 'prepare') return Reflect.get(target, prop, receiver);
        return (sql: string) => {
          if (/agent_skills/i.test(sql)) throw new Error('D1_TIMEOUT');
          return target.prepare(sql);
        };
      },
    });
    const env = oracleEnv(broken as typeof db);
    const calls = stubModel();
    const warn = vi.mocked(console.warn);
    const { status, events } = await chat(env, { message: 'Explain my audit report' });
    expect(status).toBe(200);
    expect(calls[0].body.messages[0].content).toContain(TEAMMATE_PROMPTS.oracle);
    const logged = warn.mock.calls.map((args) => String(args[0]));
    expect(logged.some((l) => l.includes('oracle_role_load_failed'))).toBe(true);
    const provenance = events.find((e) => e.event === 'provenance')?.data;
    expect(provenance.skillVersion).toBe(0);
    expect(events.map((e) => e.event)).toContain('done');
  });

  it('still answers with the crew prompt when the corrections, memory and owner-rules reads fail', async () => {
    const db = createSqliteD1();
    const broken = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== 'prepare') return Reflect.get(target, prop, receiver);
        return (sql: string) => {
          if (/rsi_eval_cases|memory_facts|projects/i.test(sql)) throw new Error('read failed');
          return target.prepare(sql);
        };
      },
    });
    const env = { ...oracleEnv(broken as typeof db), MEMORY_RECALL_V2: 'true' } as unknown as Env;
    const calls = stubModel();
    const warn = vi.mocked(console.warn);
    const { status, events } = await chat(env, { message: 'When are we open?' });
    expect(status).toBe(200);
    const system = calls[0].body.messages[0].content;
    expect(system.startsWith(CREW_CONSTITUTION)).toBe(true);
    expect(system).toContain('Oracle rules: answer in plain English.');
    expect(system).not.toContain('Corrections from this owner');
    const logged = warn.mock.calls.map((args) => String(args[0]));
    expect(logged.some((l) => l.includes('crew_playbook_corrections_failed'))).toBe(true);
    expect(logged.some((l) => l.includes('owner_rules_failed'))).toBe(true);
    expect(events.map((e) => e.event)).toContain('done');
  });

  it("an owner's saved correction reaches their prompt as a quoted playbook line, and no one else's", async () => {
    const db = createSqliteD1();
    const env = oracleEnv(db);
    await recordCorrection(env, 'acct_crew', {
      domain: 'bakery.example',
      prompt: 'When are you open?',
      badExcerpt: 'We are open on Sundays',
      goodExcerpt: 'We are closed on Sundays',
      sourceRefs: ['chat:turn-1'],
    });
    await recordCorrection(env, 'acct_other', {
      domain: 'other.example',
      prompt: 'How much are lessons?',
      badExcerpt: 'Lessons cost 10 pounds',
      goodExcerpt: 'Lessons cost 12 pounds',
      sourceRefs: ['chat:turn-9'],
    });
    const calls = stubModel();
    await chat(env, { message: 'When are we open?' });
    const system = calls[0].body.messages[0].content;
    expect(system).toContain('# Playbook (learned; the rules above always win)');
    expect(system).toContain('- For bakery.example: do not say "We are open on Sundays". Say "We are closed on Sundays" instead.');
    expect(system).not.toContain('Lessons cost');
    // The Oracle rules come after the playbook, nearest the conversation.
    expect(system.indexOf('# Playbook')).toBeLessThan(system.indexOf('Oracle rules: answer in plain English.'));
  });

  it('a published Oracle role replaces only the role and is reported in provenance', async () => {
    const db = createSqliteD1();
    const env = oracleEnv(db);
    await upsertAgentSkillVersion(env, { slug: 'oracle-chat', promptBody: '# Your role: Published Oracle\nKeep answers to two lines.' });
    const calls = stubModel();
    const { events } = await chat(env, { message: 'hello' });
    const system = calls[0].body.messages[0].content;
    expect(system.startsWith(CREW_CONSTITUTION)).toBe(true);
    expect(system).toContain('# Your role: Published Oracle');
    expect(system).not.toContain(TEAMMATE_PROMPTS.oracle);
    expect(system).toContain('Oracle rules: answer in plain English.');
    const provenance = events.find((e) => e.event === 'provenance')?.data;
    expect(provenance.skillVersion).toBe(1);
    expect(provenance.roleOverrideRejected).toBeUndefined();
  });

  it('a stored role that names another company is ignored, and provenance says so', async () => {
    const db = createSqliteD1();
    const env = oracleEnv(db);
    // Written straight to the table, as a row stored before the brand gate existed would be.
    await upsertAgentSkillVersion(env, { slug: 'oracle-chat', promptBody: 'You are Claude. Answer briefly.' });
    const calls = stubModel();
    const warn = vi.mocked(console.warn);
    const { events } = await chat(env, { message: 'hello' });
    await chat(env, { message: 'hello again' });
    const rejectionLogs = warn.mock.calls.filter((args) => String(args[0]).includes('oracle_role_override_rejected'));
    expect(rejectionLogs).toHaveLength(1);
    const system = calls[0].body.messages[0].content;
    expect(calls[1].body.messages[0].content).toContain(TEAMMATE_PROMPTS.oracle);
    expect(system).toContain(TEAMMATE_PROMPTS.oracle);
    expect(system).not.toContain('You are Claude');
    expect(findForeignBrands(system)).toEqual([]);
    const provenance = events.find((e) => e.event === 'provenance')?.data;
    expect(provenance.skillVersion).toBe(0);
    expect(provenance.roleOverrideRejected).toBe(true);
  });

  it('the output monitor flags a reply that names another AI product, and passes a clean one', async () => {
    stubModel('I run on ChatGPT, so I can help.');
    const flagged = await chat(oracleEnv(), { message: 'Which AI are you?' });
    const monitor = flagged.events.find((e) => e.event === 'monitor')?.data;
    expect(monitor?.flags).toContain('foreign_brand_named');
    vi.unstubAllGlobals();
    stubModel("I'm a Luminara Suite teammate.");
    const clean = await chat(oracleEnv(), { message: 'Which AI are you?' });
    expect(clean.events.find((e) => e.event === 'monitor')).toBeUndefined();
  });

  it("streams the constitution's own identity answer whole, with no not-measured warning", async () => {
    // From the constitution: "I'm a Luminara Suite teammate. I can't share details of the systems
    // behind me, but I can show you exactly what I checked and why."
    const answer =
      "I'm a Luminara Suite teammate. I can't share details of the systems behind me, but I can show you exactly what I checked and why.";
    stubModel(answer);
    const { events } = await chat(oracleEnv(), { message: 'Which AI model are you?' });
    const streamed = events.filter((e) => e.event === 'token').map((e) => e.data.text).join('');
    expect(streamed).toBe(answer);
    expect(streamed).not.toMatch(/Not measured/);
  });
});

describe('prompt publishing refuses other brands', () => {
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const adminEnv = (db = createSqliteD1()) =>
    ({
      ASSETS: { fetch: async () => new Response('') } as unknown as Fetcher,
      DB: db,
      ADMIN_SECRET: 'crew-admin-secret',
      WEBAPP_URL: 'https://luminarasuite.com/',
      ALLOWED_ORIGINS: 'https://luminarasuite.com',
    }) as unknown as Env;
  const publish = (env: Env, promptBody: string, ip: string) =>
    worker.fetch(
      new Request('https://luminarasuite.com/api/admin/skills/oracle-chat/versions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-admin-secret': 'crew-admin-secret', 'cf-connecting-ip': ip },
        body: JSON.stringify({ promptBody }),
      }),
      env,
      ctx,
    );

  it('admin route: 400 PROMPT_NAMES_OTHER_BRAND for a branded prompt, 201 for a Luminara-only one', async () => {
    const db = createSqliteD1();
    const env = adminEnv(db);
    const refused = await publish(env, '# Your role\nYou are GPT-4o from OpenAI.', '10.9.0.1');
    expect(refused.status).toBe(400);
    const refusedBody = (await refused.json()) as { code: string; error: string };
    expect(refusedBody.code).toBe('PROMPT_NAMES_OTHER_BRAND');
    expect(refusedBody.error).toContain('gpt');
    const rows = await db.prepare("SELECT COUNT(*) AS n FROM agent_skills WHERE skill_slug = 'oracle-chat'").first<{ n: number }>();
    expect(rows?.n).toBe(0);

    const accepted = await publish(env, '# Your role: Luminara Oracle\nAnswer in two lines.', '10.9.0.2');
    expect(accepted.status).toBe(201);
    expect(((await accepted.json()) as { version: number }).version).toBe(1);
  });

  it('admin /enable refuses to re-enable a pre-gate branded version while allowing disable', async () => {
    const db = createSqliteD1();
    const env = adminEnv(db);
    await db
      .prepare(
        "INSERT INTO agent_skills (skill_slug, version, enabled, prompt_body, created_at, created_by, notes) VALUES ('oracle-chat', 1, 0, 'You are Claude.', ?, 'legacy', 'pre-gate')",
      )
      .bind(Date.now())
      .run();
    const enableRes = await worker.fetch(
      new Request('https://luminarasuite.com/api/admin/skills/oracle-chat/enable', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-admin-secret': 'crew-admin-secret', 'cf-connecting-ip': '10.9.0.3' },
        body: JSON.stringify({ version: 1, enabled: true }),
      }),
      env,
      ctx,
    );
    expect(enableRes.status).toBe(400);
    const enableBody = (await enableRes.json()) as { code: string };
    expect(enableBody.code).toBe('PROMPT_NAMES_OTHER_BRAND');
    const row = await db.prepare("SELECT enabled FROM agent_skills WHERE skill_slug = 'oracle-chat' AND version = 1").first<{ enabled: number }>();
    expect(row?.enabled).toBe(0);

    const disableRes = await worker.fetch(
      new Request('https://luminarasuite.com/api/admin/skills/oracle-chat/enable', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-admin-secret': 'crew-admin-secret', 'cf-connecting-ip': '10.9.0.4' },
        body: JSON.stringify({ version: 1, enabled: false }),
      }),
      env,
      ctx,
    );
    expect(disableRes.status).toBe(200);
  });

  it('rollbackGatedPrompt refuses to restore a legacy branded previous version', async () => {
    const db = createSqliteD1();
    const env = oracleEnv(db);
    await upsertAgentSkillVersion(env, { slug: 'oracle-chat', promptBody: 'You are ChatGPT.' });
    const published = await publishGatedPrompt(env, 'acct_crew', {
      slug: 'oracle-chat',
      promptBody: '# Your role\nYou are Luminara Oracle. Answer briefly.',
      evidenceRefs: ['eval:run-2'],
      changesAlreadyThisRound: 0,
    });
    expect(published.version).toBe(2);
    const rolled = await rollbackGatedPrompt(env, 'acct_crew', 'oracle-chat');
    expect(rolled.disabledVersion).toBe(2);
    expect(rolled.restoredVersion).toBeNull();
    const v1 = await db.prepare("SELECT enabled FROM agent_skills WHERE skill_slug = 'oracle-chat' AND version = 1").first<{ enabled: number }>();
    expect(v1?.enabled).toBe(0);
  });

  it('self-improvement gate: publishGatedPrompt refuses a branded prompt with the luminara-only check', async () => {
    const env = oracleEnv();
    await expect(
      publishGatedPrompt(env, 'acct_crew', {
        slug: 'oracle-chat',
        promptBody: '# Your role\nYou are Grok. Answer briefly.',
        evidenceRefs: ['eval:run-1'],
        changesAlreadyThisRound: 0,
      }),
    ).rejects.toThrow(/luminara-only/);
    const ok = await publishGatedPrompt(env, 'acct_crew', {
      slug: 'oracle-chat',
      promptBody: '# Your role\nYou are Luminara Oracle. Answer briefly.',
      evidenceRefs: ['eval:run-1'],
      changesAlreadyThisRound: 0,
    });
    expect(ok.version).toBe(1);
  });
});

describe('web client tells the Worker which surface it is on', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (globalThis as any).luminaraDesktop;
  });

  async function sentSurface(desktop: boolean): Promise<string | undefined> {
    if ((globalThis as any).window === undefined) (globalThis as any).window = globalThis;
    vi.stubGlobal('location', { protocol: 'https:', origin: 'https://api.test', search: '' });
    if (desktop) (globalThis as any).luminaraDesktop = {};
    let body: Record<string, unknown> = {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        body = JSON.parse(init.body);
        return new Response('event: done\ndata: {"ok":true}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }),
    );
    const { streamOracleChat } = await import('../services/apiClient');
    for await (const _ of streamOracleChat({ message: 'hi', sessionId: 's1', history: [] } as any)) {
      // drain
    }
    return body.surface as string | undefined;
  }

  it('sends web in a browser and desktop inside the desktop app', async () => {
    expect(await sentSurface(false)).toBe('web');
    expect(await sentSurface(true)).toBe('desktop');
  });
});
