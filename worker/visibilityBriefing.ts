/**
 * Monday briefing for each agency that has a visibility watch.
 * Built from the ledger and findings. Sent on Telegram when the account has a chat id.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { buildMondayBriefing, mondayKey } from '../services/visibilityWatch/briefing';
import { telegramApi } from './telegramApi';
import type { VisibilityWatchEnv } from './visibilityWatch';

function newId(): string {
  return `vb_${crypto.randomUUID().replace(/-/g, '')}`;
}

function field(row: unknown, key: string): unknown {
  if (!row || typeof row !== 'object') return undefined;
  for (const [name, value] of Object.entries(row)) {
    if (name === key) return value;
  }
  return undefined;
}

function textOf(row: unknown, key: string): string {
  const value = field(row, key);
  return typeof value === 'string' ? value : '';
}

function numOf(row: unknown, key: string): number {
  const value = field(row, key);
  return typeof value === 'number' && Number.isInteger(value) ? value : 0;
}

async function rowsOf(db: D1Database, sql: string, ...binds: unknown[]): Promise<unknown[]> {
  const listed = await db.prepare(sql).bind(...binds).all();
  return listed.results ?? [];
}

export async function runMondayBriefings(
  env: VisibilityWatchEnv & { BOT_TOKEN?: string },
  nowMs: number,
): Promise<{ sent: number }> {
  const weekKey = mondayKey(nowMs);
  if (!weekKey || !env.DB) return { sent: 0 };
  const db = env.DB;
  const since = nowMs - 7 * 86_400_000;
  let accounts: unknown[] = [];
  try {
    accounts = await rowsOf(db, `SELECT DISTINCT account_id FROM visibility_watches`);
  } catch (err) {
    if (/no such table/i.test(err instanceof Error ? err.message : String(err))) return { sent: 0 };
    throw err;
  }
  let sent = 0;
  for (const account of accounts) {
    const accountId = textOf(account, 'account_id');
    if (!accountId) continue;
    const existing = await db
      .prepare(`SELECT id FROM visibility_briefings WHERE account_id = ? AND week_key = ?`)
      .bind(accountId, weekKey)
      .first();
    if (existing) continue;
    const runs = (await rowsOf(
      db,
      `SELECT w.domain AS domain, r.outcome AS outcome FROM visibility_watch_runs r
       LEFT JOIN visibility_watches w ON w.id = r.watch_id
       WHERE r.account_id = ? AND r.created_at >= ?`,
      accountId,
      since,
    )).map((row) => ({ domain: textOf(row, 'domain') || 'unknown', outcome: textOf(row, 'outcome') || 'error' }));
    const findings = (await rowsOf(
      db,
      `SELECT w.domain AS domain, f.summary AS summary FROM visibility_watch_findings f
       LEFT JOIN visibility_watches w ON w.id = f.watch_id
       WHERE f.account_id = ? AND f.created_at >= ?`,
      accountId,
      since,
    )).map((row) => ({ domain: textOf(row, 'domain') || 'unknown', summary: textOf(row, 'summary') }));
    const pendingRow = await db
      .prepare(`SELECT COUNT(*) AS n FROM visibility_approvals WHERE account_id = ? AND status = 'pending'`)
      .bind(accountId)
      .first();
    const body = buildMondayBriefing({ weekKey, runs, findings, pending: numOf(pendingRow, 'n') });
    try {
      await db
        .prepare(`INSERT INTO visibility_briefings (id, account_id, week_key, body, created_at) VALUES (?, ?, ?, ?, ?)`)
        .bind(newId(), accountId, weekKey, body, nowMs)
        .run();
    } catch (err) {
      if (/unique/i.test(err instanceof Error ? err.message : String(err))) continue;
      throw err;
    }
    const chat = await db
      .prepare(`SELECT telegram_id FROM users WHERE account_id = ? AND telegram_id IS NOT NULL LIMIT 1`)
      .bind(accountId)
      .first();
    const chatId = textOf(chat, 'telegram_id');
    if (!chatId || !env.BOT_TOKEN) continue;
    const res = await telegramApi(env, 'sendMessage', { chat_id: chatId, text: body });
    if (res.ok) sent += 1;
  }
  return { sent };
}
