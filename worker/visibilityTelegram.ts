/**
 * Visibility inbox on the existing Telegram bot.
 * Commands do nothing (the bot keeps its unknown-command reply) while VISIBILITY_WATCH_ENABLED is off.
 */
import { flagEnabled } from './preprodFlags';
import { telegramApi } from './telegramApi';
import type { VisibilityWatchEnv } from './visibilityWatch';
import { handleVisibilityWatchRoute } from './visibilityWatch';
import type { HostedIdentity } from './userTypes';

type Env = VisibilityWatchEnv & { BOT_TOKEN?: string };

function command(text: string, name: string): { arg: string } | null {
  const match = new RegExp(`^/${name}(?:@\\S+)?(?:\\s+(\\S+))?\\s*$`, 'i').exec(text.trim());
  if (!match) return null;
  return { arg: match[1] ?? '' };
}

async function accountForTelegram(env: Env, telegramId: string): Promise<string | null> {
  if (!env.DB) return null;
  const row = await env.DB
    .prepare(`SELECT account_id FROM users WHERE telegram_id = ? AND account_id IS NOT NULL LIMIT 1`)
    .bind(telegramId)
    .first();
  if (!row || typeof row !== 'object' || !('account_id' in row) || typeof row.account_id !== 'string') return null;
  return row.account_id;
}

async function reply(env: Env, chatId: number, text: string): Promise<void> {
  await telegramApi(env, 'sendMessage', { chat_id: chatId, text });
}

export async function handleVisibilityTelegram(
  env: Env,
  msg: { chat?: { id?: number }; from?: { id?: number }; text?: string },
): Promise<boolean> {
  if (!flagEnabled(env.VISIBILITY_WATCH_ENABLED)) return false;
  const text = String(msg.text || '');
  const brief = command(text, 'watchbrief');
  const inbox = command(text, 'watchinbox');
  const ok = command(text, 'watchok');
  const no = command(text, 'watchno');
  if (!brief && !inbox && !ok && !no) return false;
  const chatId = msg.chat?.id;
  const fromId = msg.from?.id;
  if (!chatId || !fromId) return true;
  const accountId = await accountForTelegram(env, String(fromId));
  if (!accountId || !env.DB) {
    await reply(env, chatId, 'Open the Mini App and sign in before using visibility commands.');
    return true;
  }
  const user: HostedIdentity = { id: `tg:${fromId}`, source: 'telegram', accountId };
  if (brief) {
    const row = await env.DB
      .prepare(`SELECT body FROM visibility_briefings WHERE account_id = ? ORDER BY created_at DESC LIMIT 1`)
      .bind(accountId)
      .first();
    const body = row && typeof row === 'object' && 'body' in row && typeof row.body === 'string' ? row.body : '';
    await reply(env, chatId, body || 'No Monday briefing is stored yet. The next Monday check writes one.');
    return true;
  }
  if (inbox) {
    const res = await handleVisibilityWatchRoute(new Request('https://www.luminarasuite.com/api/visibility-inbox'), env, user, '/visibility-inbox');
    const payload = (await res.json()) as { items?: Array<{ id?: string; status?: string; summary?: string }> };
    const pending = (payload.items ?? []).filter((item) => item.status === 'pending').slice(0, 8);
    if (pending.length === 0) {
      await reply(env, chatId, 'No visibility items are waiting.');
      return true;
    }
    const lines = pending.map((item) => `${item.id}: ${item.summary || 'Pending item'}`);
    await reply(env, chatId, ['Waiting for your yes:', ...lines, 'Send /watchok <id> or /watchno <id>.'].join('\n').slice(0, 3500));
    return true;
  }
  const decision = ok ?? no;
  if (!decision?.arg) {
    await reply(env, chatId, ok ? 'Send /watchok and the item id.' : 'Send /watchno and the item id.');
    return true;
  }
  const action = ok ? 'approve' : 'reject';
  const res = await handleVisibilityWatchRoute(
    new Request(`https://www.luminarasuite.com/api/visibility-inbox/${decision.arg}/${action}`, { method: 'POST' }),
    env,
    user,
    `/visibility-inbox/${decision.arg}/${action}`,
  );
  const payload = (await res.json()) as { status?: string; error?: string };
  await reply(env, chatId, payload.status ? `Recorded: ${payload.status}. Nothing was published.` : payload.error || 'That item was not updated.');
  return true;
}
