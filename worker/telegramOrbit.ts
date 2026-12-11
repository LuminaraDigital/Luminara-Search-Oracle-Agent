/**
 * Orbit in the Telegram bot (Track TM2, behind ORBIT_SHELL and ORBIT_TELEGRAM):
 *  - /home: the account's current cards, at most five messages.
 *  - /approvals on|off: whether new agent requests are pushed here (default off).
 *  - "Not this one" and "Not now" taps on a card.
 *
 * There is no approve button anywhere: approving happens in the Mini App's signed-in approval view.
 * "Not this one" declines a request only when the Telegram user who tapped is linked to the account that
 * owns it (the same resolveAccountId link the bot's other owner commands use), and the request is
 * still pending and unexpired. Anything else changes nothing and says so.
 *
 * Called from handleTelegramUpdate; every entry point is a no-op unless the flags are on.
 */
import type { Env } from './index';
import { auditOrgIdFor, recordAuditLogBestEffort } from './auditLog';
import { compileDenialRule } from './denialRule';
import { denyActionRequest, getOwnedToolRequest } from './mcpGovernance';
import { readActivityCards } from './orbitActivity';
import { cardText } from './orbitActivityFeed';
import { actionWording } from '../services/orbit/actionWording';
import { orbitTelegramOn, readApprovalPush, writeApprovalPush } from './telegramApprovalPush';
import { telegramApi } from './telegramApi';
import { cardToTelegramMessage, declineOutcomeMessage, miniAppUrl, parseCallbackData, type DeclineOutcome, type TelegramMessage } from './telegramCards';
import { enforceDualRateLimit, enforceKvSlidingWindow } from './securityHardening';
import { resolveAccountId } from './userStore';

/** Telegram messages one /home reply may send, the note about more included. */
export const HOME_MAX_MESSAGES = 5;

export const HOME_COMMAND_RE = /^\/home(?:@\w+)?(?:\s|$)/i;
export const APPROVALS_COMMAND_RE = /^\/approvals(?:@\w+)?(?:\s+(\S+))?\s*$/i;

type Send = (method: string, payload: Record<string, unknown>) => Promise<{ ok: boolean; description?: string }>;

const sender = (env: Env): Send => (method, payload) => telegramApi(env, method, payload);

const openAppButton = (env: Env) => ({
  inline_keyboard: [[{ text: 'Open Luminara Suite', web_app: { url: miniAppUrl(env.WEBAPP_URL, { orbit_open: 'home' }) } }]],
});

/** True when this Telegram user has signed in to Luminara before: the same user record resolveAccountId reads (D1, then KV). */
async function knownUser(env: Env, loginId: string): Promise<boolean> {
  try {
    const row = env.DB ? await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(loginId).first<{ id: string }>() : null;
    if (row?.id) return true;
    return Boolean(env.LUMINARA_KV && (await env.LUMINARA_KV.get(`user:${loginId}`)));
  } catch {
    return false;
  }
}

const NOT_SIGNED_IN =
  'I do not know your account yet. Open Luminara Suite once from the button below and sign in, then send this again.';

/** /home: returns false when the flags are off, so the caller treats it like any unknown command. */
export async function handleHomeCommand(env: Env, msg: { chat: { id: number }; from?: { id?: number } }): Promise<boolean> {
  if (!orbitTelegramOn(env)) return false;
  const chatId = msg.chat.id;
  const send = sender(env);
  const loginId = msg.from?.id ? String(msg.from.id) : null;
  if (!loginId) return true;
  try {
    const limited = await enforceKvSlidingWindow(env, {
      key: `rl:tg_home:tg:${loginId}`,
      maxRequests: 6,
      windowSeconds: 10 * 60,
    });
    if (!limited.ok) {
      await send('sendMessage', { chat_id: chatId, text: 'Too many /home requests. Try again in a few minutes.' });
      return true;
    }
    if (!env.DB || !(await knownUser(env, loginId))) {
      await send('sendMessage', { chat_id: chatId, text: NOT_SIGNED_IN, reply_markup: openAppButton(env) });
      return true;
    }
    const accountId = await resolveAccountId(env, loginId);
    // The same per-account bucket GET /api/activity spends from. readActivityCards counts nothing itself, so this is the one count.
    // A bot update has no client address, so the address half of the key is the Telegram user.
    const shared = await enforceDualRateLimit(env, { action: 'orbit_activity', accountId, ip: `tg:${loginId}`, limitPerKey: 60, windowSec: 60 });
    if (!shared.ok) {
      await send('sendMessage', { chat_id: chatId, text: 'Too many /home requests. Try again in a few minutes.' });
      return true;
    }
    // One more than the cap tells us whether there is more than we show.
    const { cards } = await readActivityCards(env.DB, { accountId, project: null }, HOME_MAX_MESSAGES + 1);
    if (cards.length === 0) {
      await send('sendMessage', { chat_id: chatId, text: 'Nothing needs you right now, and nothing is running.', reply_markup: openAppButton(env) });
      return true;
    }
    const more = cards.length > HOME_MAX_MESSAGES;
    const shown = more ? cards.slice(0, HOME_MAX_MESSAGES - 1) : cards;
    for (const card of shown) {
      // One card that cannot be built or sent must not hide the ones after it.
      try {
        const message: TelegramMessage = cardToTelegramMessage(card, { appUrl: env.WEBAPP_URL });
        await send('sendMessage', { chat_id: chatId, ...message });
      } catch {
        console.warn(JSON.stringify({ event: 'orbit_tg_home_card_failed', kind: card.kind }));
      }
    }
    if (more) {
      await send('sendMessage', {
        chat_id: chatId,
        text: 'There is more than this. Open the app to see all of it.',
        reply_markup: openAppButton(env),
      });
    }
  } catch {
    console.warn(JSON.stringify({ event: 'orbit_tg_home_failed' }));
    await send('sendMessage', { chat_id: chatId, text: 'I could not read your activity just now. Try again in a minute.' }).catch(() => undefined);
  }
  return true;
}

/** /approvals [on|off]: returns false when the flags are off. */
export async function handleApprovalsCommand(
  env: Env,
  msg: { chat: { id: number }; from?: { id?: number } },
  arg: string | undefined,
): Promise<boolean> {
  if (!orbitTelegramOn(env)) return false;
  const chatId = msg.chat.id;
  const send = sender(env);
  const userId = msg.from?.id;
  if (!userId) return true;
  const loginId = String(userId);
  const say = (text: string) => send('sendMessage', { chat_id: chatId, text });
  try {
    if (!env.DB || !(await knownUser(env, loginId))) {
      await send('sendMessage', { chat_id: chatId, text: NOT_SIGNED_IN, reply_markup: openAppButton(env) });
      return true;
    }
    const accountId = await resolveAccountId(env, loginId);
    const choice = arg?.toLowerCase();
    if (choice === 'on') {
      // One account has one opted-in Telegram login at a time: this replaces any earlier one and restarts the 90 days.
      const stored = await writeApprovalPush(env, accountId, { chatId, userId });
      await say(
        stored
          ? 'Approval messages are on. When an agent asks for your OK I will send one message here that names the teammate and the kind of action. The details stay in the app. Send /approvals off to stop.'
          : 'I could not save that. Nothing changed.',
      );
    } else if (choice === 'off') {
      const stored = await writeApprovalPush(env, accountId, null);
      await say(stored ? 'Approval messages are off.' : 'I could not save that. Nothing changed.');
    } else if (choice === undefined) {
      const on = await readApprovalPush(env, accountId);
      await say(`Approval messages are ${on ? 'on' : 'off'}. Send /approvals on or /approvals off to change it.`);
    } else {
      await say('Send /approvals on or /approvals off.');
    }
  } catch {
    console.warn(JSON.stringify({ event: 'orbit_tg_approvals_failed' }));
    await say('I could not do that just now. Nothing changed.').catch(() => undefined);
  }
  return true;
}

type CallbackQuery = {
  id?: string;
  from?: { id?: number };
  data?: string;
  message?: { message_id?: number; chat?: { id?: number; type?: string } };
};

const TOOL_REQUEST_OUTCOME: Record<string, DeclineOutcome> = {
  approved: 'already_approved',
  denied: 'already_denied',
  consumed: 'already_used',
};

/** Handles a callback_query. Returns false when the flags are off, so the update is ignored as before. */
export async function handleOrbitCallback(env: Env, cq: CallbackQuery): Promise<boolean> {
  if (!orbitTelegramOn(env)) return false;
  const send = sender(env);
  const answer = (text?: string) =>
    cq.id ? send('answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text, show_alert: true } : {}) }) : Promise.resolve({ ok: false });
  const chatId = cq.message?.chat?.id;
  const messageId = cq.message?.message_id;
  const canEdit = typeof chatId === 'number' && typeof messageId === 'number';

  try {
    const parsed = parseCallbackData(cq.data);
    if (!parsed) {
      await answer();
      return true;
    }

    if (parsed.kind === 'not_now') {
      // No state is kept: the buttons go and that is all.
      await answer('Skipped.');
      if (canEdit) await send('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
      return true;
    }

    const tgUserId = cq.from?.id;
    // Only a private chat counts. A tap with no message attached (or no chat type) is refused, not assumed private.
    if (typeof tgUserId !== 'number' || cq.message?.chat?.type !== 'private') {
      await answer('Nothing changed.');
      return true;
    }
    const accountId = await resolveAccountId(env, String(tgUserId));
    // Another account's request, and one that does not exist, answer the same.
    const row = await getOwnedToolRequest(env, parsed.requestId, accountId);
    if (!row) {
      await answer('That request is not on your account, or it no longer exists. Nothing changed.');
      return true;
    }
    const wording = actionWording(row.tool_name);
    const teammate = wording.teammate;
    const action = cardText(wording.label, 400, 'run a tool');
    const settle = async (outcome: DeclineOutcome, alert: string) => {
      await answer(alert);
      if (canEdit) {
        const message = declineOutcomeMessage({ teammate, action, outcome });
        await send('editMessageText', { chat_id: chatId, message_id: messageId, ...message });
      }
    };

    if (row.status !== 'pending') {
      await settle(TOOL_REQUEST_OUTCOME[row.status] ?? 'already_denied', 'Already decided. Nothing changed.');
      return true;
    }
    if (row.expires_at <= Date.now()) {
      await settle('expired', 'This request expired. Nothing was run.');
      return true;
    }
    const denied = await denyActionRequest(env, row.id, String(tgUserId), accountId);
    if (!denied) {
      // Decided between the read and the write: say what is stored now.
      const again = await getOwnedToolRequest(env, row.id, accountId);
      if (again && again.status !== 'pending') await settle(TOOL_REQUEST_OUTCOME[again.status] ?? 'already_denied', 'Already decided. Nothing changed.');
      else await answer('I could not update that just now. Nothing changed.');
      return true;
    }
    // The same step the web's deny route takes. A tap carries no reason, so it teaches no rule; if one is ever offered here it lands in the same place.
    const compiledRule = await compileDenialRule(env, {
      accountId,
      userId: String(tgUserId),
      requestId: row.id,
      toolName: row.tool_name,
      projectId: row.project_id,
      argsJson: row.args_json,
    }).catch(() => null);
    await recordAuditLogBestEffort(env, {
      org_id: auditOrgIdFor(accountId),
      actor_id: String(tgUserId),
      action: 'mcp_action_deny',
      target_id: row.id,
      details: { tool_name: row.tool_name, kind: row.kind, project_id: row.project_id, via: 'telegram', ...(compiledRule ? { compiled_rule_fact_id: compiledRule.factId } : {}) },
    });
    await settle('declined', 'Declined.');
  } catch {
    console.warn(JSON.stringify({ event: 'orbit_tg_callback_failed' }));
    await answer('I could not do that just now. Nothing changed.').catch(() => undefined);
  }
  return true;
}
