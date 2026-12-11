/**
 * One call to the Telegram Bot API. Lives in its own file so modules that must not import the whole
 * bot (the approval push, called from the MCP governance code) can send a message too.
 * worker/telegramBot.ts re-exports it as `api`.
 */
import type { Env } from './index';

export const telegramApi = async (
  env: Pick<Env, 'BOT_TOKEN'>,
  method: string,
  payload: Record<string, unknown>,
): Promise<{ ok: boolean; result?: any; description?: string; error_code?: number }> => {
  if (!env.BOT_TOKEN) return { ok: false, description: 'BOT_TOKEN is not configured' };
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }))) as {
      ok: boolean;
      result?: any;
      description?: string;
      error_code?: number;
    };
    return data;
  } catch (err: any) {
    console.error(`[Telegram API] ${method} failed`, err);
    return { ok: false, description: err?.message || 'Network error communicating with Telegram' };
  }
};
