import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildMondayBriefing, mondayKey } from '../services/visibilityWatch/briefing';
import { handleTelegramUpdate } from '../worker/telegramBot';
import { runMondayBriefings } from '../worker/visibilityBriefing';
import { handleVisibilityTelegram } from '../worker/visibilityTelegram';
import { handleVisibilityWatchRoute } from '../worker/visibilityWatch';
import type { HostedIdentity } from '../worker/userTypes';
import { createSqliteD1 } from './helpers/sqliteD1';

const user: HostedIdentity = { id: 'fb:u1', source: 'firebase', accountId: 'acct' };
const monday = Date.UTC(2026, 11, 14, 8, 0, 0);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Monday visibility briefing', () => {
  it('counts stored runs and findings and names no metric that was not stored', () => {
    expect(mondayKey(monday)).toBe('2026-12-14');
    expect(mondayKey(Date.UTC(2026, 11, 13, 8, 0, 0))).toBeNull();
    const text = buildMondayBriefing({
      weekKey: '2026-12-14',
      runs: [
        { domain: 'acme.io', outcome: 'no_change' },
        { domain: 'acme.io', outcome: 'changed' },
      ],
      findings: [{ domain: 'acme.io', summary: 'llms_txt: pass to fail' }],
      pending: 1,
    });
    expect(text).toContain('Checks: 2');
    expect(text).toContain('Changed: 1');
    expect(text).toContain('Pending approvals: 1');
    expect(text).toContain('llms_txt: pass to fail');
    expect(text).not.toMatch(/score|ranking|traffic/i);
  });

  it('writes one briefing per agency per Monday and sends it when Telegram is connected', async () => {
    const db = createSqliteD1();
    db.sqlite.prepare(
      `INSERT INTO users (id, source, account_id, telegram_id, created_at, last_seen_at) VALUES ('tg:100', 'telegram', 'acct', '100', 1, 1)`,
    ).run();
    const env = { DB: db, VISIBILITY_WATCH_ENABLED: 'true', BOT_TOKEN: 'sample-bot-token' };
    await handleVisibilityWatchRoute(
      new Request('http://localhost/api/visibility-watches', { method: 'POST', body: JSON.stringify({ domain: 'acme.io' }) }),
      env,
      user,
      '/visibility-watches',
    );
    const watch = db.sqlite.prepare(`SELECT id FROM visibility_watches`).get() as { id: string };
    db.sqlite.prepare(
      `INSERT INTO visibility_watch_runs (id, account_id, watch_id, outcome, cost_cents, llm_called, detail, created_at) VALUES ('r1', 'acct', ?, 'changed', 0, 0, '', ?)`,
    ).run(watch.id, monday - 1000);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const first = await runMondayBriefings(env, monday);
    const second = await runMondayBriefings(env, monday);
    expect(first.sent).toBe(1);
    expect(second.sent).toBe(0);
    const rows = db.sqlite.prepare(`SELECT body FROM visibility_briefings`).all() as Array<{ body: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0].body).toContain('Changed: 1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const tuesday = await runMondayBriefings(env, Date.UTC(2026, 11, 15, 8, 0, 0));
    expect(tuesday.sent).toBe(0);
  });
});

describe('Telegram visibility commands', () => {
  it('stays an unknown command while the watch flag is off', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const handled = await handleVisibilityTelegram(
      { VISIBILITY_WATCH_ENABLED: 'false', BOT_TOKEN: 'sample-bot-token' },
      { chat: { id: 100 }, from: { id: 100 }, text: '/watchinbox' },
    );
    expect(handled).toBe(false);
    await handleTelegramUpdate(
      { message: { chat: { id: 100, type: 'private' }, from: { id: 100 }, text: '/watchinbox' } },
      { BOT_TOKEN: 'sample-bot-token', VISIBILITY_WATCH_ENABLED: 'false' } as never,
    );
    const bodies = fetchMock.mock.calls.map((call) => JSON.parse(String((call[1] as RequestInit).body)) as { text?: string });
    expect(bodies.some((body) => String(body.text || '').includes('Unknown command'))).toBe(true);
  });

  it('approves a pending item from the bot and does not publish', async () => {
    const db = createSqliteD1();
    db.sqlite.prepare(
      `INSERT INTO users (id, source, account_id, telegram_id, created_at, last_seen_at) VALUES ('tg:100', 'telegram', 'acct', '100', 1, 1)`,
    ).run();
    db.sqlite.prepare(
      `INSERT INTO visibility_approvals (id, account_id, kind, status, summary, payload_json, created_at) VALUES ('va_item0001', 'acct', 'proposed_fix', 'pending', 'Add the guide', '{}', 1)`,
    ).run();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const env = { DB: db, VISIBILITY_WATCH_ENABLED: 'true', BOT_TOKEN: 'sample-bot-token' };
    const handled = await handleVisibilityTelegram(env, { chat: { id: 100 }, from: { id: 100 }, text: '/watchok va_item0001' });
    expect(handled).toBe(true);
    const row = db.sqlite.prepare(`SELECT status FROM visibility_approvals`).get() as { status: string };
    expect(row.status).toBe('approved');
    const sent = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)) as { text: string };
    expect(sent.text).toContain('Nothing was published');
  });
});
