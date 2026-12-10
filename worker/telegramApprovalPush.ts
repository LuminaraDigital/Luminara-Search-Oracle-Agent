/**
 * Approval push to Telegram (Track TM2, behind ORBIT_TELEGRAM). When a new agent action request is
 * created for an account whose owner turned the push on with /approvals on, the bot sends one message
 * that names the teammate and the kind of action, with "Show me" and "Not this one".
 *
 * Opt-in lives in KV (`orbit:tgpush:<accountId>`): the chat the owner turned it on from, and the
 * Telegram user who did. Default off. It is checked again at send time that this Telegram user is
 * still linked to the account.
 *
 * Best effort: nothing here can fail or slow the tool call that created the request. A failure logs a
 * short event with no message content.
 */
import type { Env } from './index';
import { cardText, teammateForTool } from './orbitActivityFeed';
import { flagEnabled } from './preprodFlags';
import { approvalPushMessage } from './telegramCards';
import { telegramApi } from './telegramApi';
import { resolveAccountId } from './userStore';
import { scheduleWaitUntil } from './welcomeEmail';

export type PushEnv = Pick<Env, 'BOT_TOKEN' | 'LUMINARA_KV' | 'DB' | 'WEBAPP_URL' | 'ORBIT_SHELL' | 'ORBIT_TELEGRAM'>;

/** Orbit in Telegram is on only while the shell is on too (the same rule /api/health reports). */
export function orbitTelegramOn(env: Pick<Env, 'ORBIT_SHELL' | 'ORBIT_TELEGRAM'>): boolean {
  return flagEnabled(env.ORBIT_SHELL) && flagEnabled(env.ORBIT_TELEGRAM);
}

const KEY_PREFIX = 'orbit:tgpush:';
const pushKey = (accountId: string) => `${KEY_PREFIX}${accountId}`;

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
    if (target) await env.LUMINARA_KV.put(pushKey(accountId), JSON.stringify(target));
    else await env.LUMINARA_KV.delete(pushKey(accountId));
    return true;
  } catch {
    return false;
  }
}

export type PushResult = 'sent' | 'off' | 'not_opted_in' | 'unlinked' | 'failed';

export type PushInput = { requestId: string; accountId: string; toolName: string };

/** Sends the push when every condition holds. Never throws. */
export async function sendApprovalPush(env: PushEnv, input: PushInput): Promise<PushResult> {
  try {
    if (!orbitTelegramOn(env) || !env.BOT_TOKEN) return 'off';
    const target = await readApprovalPush(env, input.accountId);
    if (!target) return 'not_opted_in';
    // The Telegram user who turned it on must still be linked to the account that owns the request.
    if ((await resolveAccountId(env, String(target.userId))) !== input.accountId) return 'unlinked';
    const message = approvalPushMessage({
      teammate: teammateForTool(input.toolName),
      action: cardText(`run ${input.toolName.replace(/_/g, ' ')}`, 400, 'run a tool'),
      requestId: input.requestId,
      appUrl: env.WEBAPP_URL,
    });
    const res = await telegramApi(env, 'sendMessage', { chat_id: target.chatId, ...message });
    if (!res.ok) {
      console.warn(JSON.stringify({ event: 'orbit_tg_push_failed', reason: String(res.description ?? 'unknown').slice(0, 120) }));
      return 'failed';
    }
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
