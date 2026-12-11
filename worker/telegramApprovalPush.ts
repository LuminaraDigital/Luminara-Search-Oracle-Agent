/**
 * Approval push to Telegram (Track TM2, behind ORBIT_TELEGRAM). When a new agent action request is
 * created for an account whose owner turned the push on with /approvals on, the bot sends one message
 * that names the teammate and the kind of action, with "Show me" and "Not this one".
 *
 * Opt-in lives in KV (`orbit:tgpush:<accountId>`): the chat the owner turned it on from, and the
 * Telegram user who did. Default off. It is checked again at send time that this Telegram user is
 * still linked to the account. One account has one opted-in Telegram login at a time: turning it on
 * from another login replaces the first. The key expires after 90 days and is renewed each time a
 * push is delivered or /approvals on is sent; it is removed when Telegram says the chat is gone or
 * the bot was blocked.
 *
 * At most 5 pushes per account per hour. Over that, one short note per hour says more are waiting
 * and nothing else is sent; creating the request itself is never held back.
 *
 * Best effort: nothing here can fail or slow the tool call that created the request. A failure logs a
 * short event with no message content.
 */
import type { Env } from './index';
import { cardText } from './orbitActivityFeed';
import { actionWording } from '../services/orbit/actionWording';
import { flagEnabled } from './preprodFlags';
import { approvalPushMessage, miniAppUrl } from './telegramCards';
import { telegramApi } from './telegramApi';
import { enforceKvSlidingWindow } from './securityHardening';
import { resolveAccountId } from './userStore';
import { scheduleWaitUntil } from './welcomeEmail';

export type PushEnv = Pick<Env, 'BOT_TOKEN' | 'LUMINARA_KV' | 'DB' | 'WEBAPP_URL' | 'ORBIT_SHELL' | 'ORBIT_TELEGRAM'>;

/** Orbit in Telegram is on only while the shell is on too (the same rule /api/health reports). */
export function orbitTelegramOn(env: Pick<Env, 'ORBIT_SHELL' | 'ORBIT_TELEGRAM'>): boolean {
  return flagEnabled(env.ORBIT_SHELL) && flagEnabled(env.ORBIT_TELEGRAM);
}

const KEY_PREFIX = 'orbit:tgpush:';
const pushKey = (accountId: string) => `${KEY_PREFIX}${accountId}`;

/** The opt-in lives 90 days unless renewed. */
export const OPT_IN_TTL_SECONDS = 90 * 24 * 60 * 60;
/** Pushes per account per hour, then one note per hour. */
export const PUSH_CAP_PER_HOUR = 5;

export type PushTarget = { chatId: number; userId: number };

export async function readApprovalPush(env: Pick<Env, 'LUMINARA_KV'>, accountId: string): Promise<PushTarget | null> {
  if (!env.LUMINARA_KV) return null;
  try {
    const raw = (await env.LUMINARA_KV.get(pushKey(accountId), 'json')) as Partial<PushTarget> | null;
    return raw && Number.isSafeInteger(raw.chatId) && Number.isSafeInteger(raw.userId) ? { chatId: raw.chatId!, userId: raw.userId! } : null;
  } catch {
    return null;
  }
}

/** False when it could not be stored (no KV, or the write failed), so the command can say so. */
export async function writeApprovalPush(env: Pick<Env, 'LUMINARA_KV'>, accountId: string, target: PushTarget | null): Promise<boolean> {
  if (!env.LUMINARA_KV) return false;
  try {
    if (target) await env.LUMINARA_KV.put(pushKey(accountId), JSON.stringify(target), { expirationTtl: OPT_IN_TTL_SECONDS });
    else await env.LUMINARA_KV.delete(pushKey(accountId));
    return true;
  } catch {
    return false;
  }
}

/** Telegram's answers for a blocked bot (403) and a chat that no longer exists (400). */
function chatIsGone(res: { error_code?: number; description?: string }): boolean {
  const text = String(res.description ?? '').toLowerCase();
  return (res.error_code === 403 && text.includes('bot was blocked by the user')) || (res.error_code === 400 && text.includes('chat not found'));
}

export type PushResult = 'sent' | 'off' | 'not_opted_in' | 'unlinked' | 'failed' | 'capped' | 'noted';

export type PushInput = { requestId: string; accountId: string; toolName: string };

/** Sends the push when every condition holds. Never throws. */
export async function sendApprovalPush(env: PushEnv, input: PushInput): Promise<PushResult> {
  try {
    if (!orbitTelegramOn(env) || !env.BOT_TOKEN) return 'off';
    const target = await readApprovalPush(env, input.accountId);
    if (!target) return 'not_opted_in';
    // The Telegram user who turned it on must still be linked to the account that owns the request.
    if ((await resolveAccountId(env, String(target.userId))) !== input.accountId) return 'unlinked';
    // The cap is checked before anything is sent. Over it, one note per hour, then nothing.
    const kvEnv = env as unknown as Env;
    const window = { windowSeconds: 3600 };
    const withinCap = await enforceKvSlidingWindow(kvEnv, { key: `rl:tg_push:${input.accountId}`, maxRequests: PUSH_CAP_PER_HOUR, ...window });
    if (!withinCap.ok) {
      const note = await enforceKvSlidingWindow(kvEnv, { key: `rl:tg_push_note:${input.accountId}`, maxRequests: 1, ...window });
      if (!note.ok) return 'capped';
      const res = await telegramApi(env, 'sendMessage', {
        chat_id: target.chatId,
        text: 'More requests are waiting. Open the app to see them.',
        reply_markup: { inline_keyboard: [[{ text: 'Open Luminara Suite', web_app: { url: miniAppUrl(env.WEBAPP_URL, { orbit_open: 'home' }) } }]] },
      });
      return res.ok ? 'noted' : 'failed';
    }
    const wording = actionWording(input.toolName);
    const message = approvalPushMessage({
      teammate: wording.teammate,
      action: cardText(wording.label, 400, 'run a tool'),
      requestId: input.requestId,
      appUrl: env.WEBAPP_URL,
    });
    const res = await telegramApi(env, 'sendMessage', { chat_id: target.chatId, ...message });
    if (!res.ok) {
      console.warn(JSON.stringify({ event: 'orbit_tg_push_failed', reason: String(res.description ?? 'unknown').slice(0, 120) }));
      // The owner blocked the bot or the chat is gone: stop trying until they turn it on again.
      if (chatIsGone(res)) await writeApprovalPush(env, input.accountId, null);
      return 'failed';
    }
    // Delivered: the opt-in is in use, so it lives another 90 days.
    await writeApprovalPush(env, input.accountId, target);
    return 'sent';
  } catch {
    console.warn(JSON.stringify({ event: 'orbit_tg_push_failed', reason: 'threw' }));
    return 'failed';
  }
}

/**
 * The one call made where an approval request is created. Does nothing unless the flag is on; the send
 * runs after the response (waitUntil), so the tool call never waits for Telegram.
 */
export function notifyApprovalCreated(env: unknown, input: PushInput): void {
  try {
    const pushEnv = env as PushEnv;
    if (!orbitTelegramOn(pushEnv)) return;
    scheduleWaitUntil(sendApprovalPush(pushEnv, input));
  } catch {
    console.warn(JSON.stringify({ event: 'orbit_tg_push_failed', reason: 'schedule' }));
  }
}
