/**
 * Orbit cards as Telegram messages (Track TM2, plan sections 4.5 and 5). Pure: no Env, no network.
 *
 * One parse mode, HTML, and every dynamic string goes through escapeHtml. A value that was not
 * measured reads "not measured", never 0.
 *
 * There is no approve button, by design: approving happens in the Mini App's signed-in approval
 * view, where the details are shown and the confirm step exists. "Show me" opens that view.
 * The only callbacks are "Not this one" (decline, checked on the server) and "Not now" (an
 * acknowledgement). Both carry an opaque id and stay within Telegram's 64-byte limit.
 */
import { CARD_DEFAULT_LINK, cardToSentence } from '../shared/cards/sentence';
import { isLuminaraUrl } from '../shared/cards/link';
import type { ApprovalCard, CardCost, OrbitCard, ProgressCard, QuestionCard, ResultCard, SuggestionCard } from '../shared/cards/types';

const NOT_MEASURED = 'not measured';
/** Telegram rejects callback_data longer than this many bytes. */
export const CALLBACK_DATA_MAX_BYTES = 64;
export const DECLINE_PREFIX = 'od:';
export const NOT_NOW_DATA = 'nn';
const CALLBACK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export type TelegramButton =
  | { text: string; web_app: { url: string } }
  | { text: string; url: string }
  | { text: string; callback_data: string };

export interface TelegramMessage {
  text: string;
  parse_mode: 'HTML';
  link_preview_options: { is_disabled: true };
  reply_markup?: { inline_keyboard: TelegramButton[][] };
}

export interface CardMessageOptions {
  /** The Mini App address (env.WEBAPP_URL). Defaults to the public site. */
  appUrl?: string;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const ZWSP = '\u200B';

/**
 * Telegram turns text that looks like a link, a mention, a hashtag or a command into a tappable one.
 * Card text is data, so every dynamic string loses that: a zero-width space goes after a full stop between
 * two letters or digits, after @ and #, and after a / that starts a word. Ordinary sentences, with their
 * full stops at the end of a word, are untouched. Applied here only, never in the shared card or the feed.
 * Button labels and real button URLs do not pass through it.
 */
export function noAutoLink(value: string): string {
  return value
    .replace(/(?<=[\p{L}\p{N}])\.(?=[\p{L}\p{N}])/gu, `.${ZWSP}`)
    .replace(/[@#]/g, (m) => `${m}${ZWSP}`)
    .replace(/(?<!\S)\/(?=\S)/g, `/${ZWSP}`);
}

/** Dynamic text for a message: no auto-links, then escaped. */
const safe = (value: unknown) => escapeHtml(noAutoLink(String(value ?? '')));

const bold = (s: string) => `<b>${safe(s)}</b>`;

/** Telegram refuses a message longer than this many characters. */
export const TELEGRAM_TEXT_MAX = 4096;

/**
 * Cuts HTML message text to the limit at a code-point boundary, adds an ellipsis, and repairs what the cut
 * may have broken: half a tag, half an entity, an unclosed <b>.
 */
export function clampMessageText(text: string, max = TELEGRAM_TEXT_MAX): string {
  if (text.length <= max) return text;
  const points = Array.from(text);
  let out = '';
  for (const p of points) {
    // Room for the ellipsis and a closing </b> the cut may need.
    if (out.length + p.length > max - 5) break;
    out += p;
  }
  out = out.replace(/<[^>]*$/, '').replace(/&[a-z]{0,5}$/, '');
  const open = (out.match(/<b>/g) ?? []).length - (out.match(/<\/b>/g) ?? []).length;
  const closing = open > 0 ? '</b>'.repeat(open) : '';
  return `${out}\u2026${closing}`;
}

/** The Mini App address with a query. Always the site root, so a stray path in WEBAPP_URL cannot leak into a button. */
export function miniAppUrl(appUrl: string | undefined, params: Record<string, string>): string {
  let base: URL;
  try {
    base = new URL(appUrl || CARD_DEFAULT_LINK);
  } catch {
    base = new URL(CARD_DEFAULT_LINK);
  }
  const url = new URL('/', base.origin);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

/** The agent approval link the Mini App already understands (`?mcp_approval=<id>`). */
export const approvalAppUrl = (appUrl: string | undefined, requestId: string) => miniAppUrl(appUrl, { mcp_approval: requestId });

const byteLength = (s: string) => new TextEncoder().encode(s).length;

/** callback_data for "Not this one", or null when the id cannot fit in 64 bytes (the button is then left off). */
export function declineCallbackData(requestId: string): string | null {
  if (!CALLBACK_ID_RE.test(requestId)) return null;
  const data = `${DECLINE_PREFIX}${requestId}`;
  return byteLength(data) <= CALLBACK_DATA_MAX_BYTES ? data : null;
}

export type ParsedCallback = { kind: 'decline'; requestId: string } | { kind: 'not_now' } | null;

export function parseCallbackData(data: unknown): ParsedCallback {
  if (typeof data !== 'string' || byteLength(data) > CALLBACK_DATA_MAX_BYTES) return null;
  if (data === NOT_NOW_DATA) return { kind: 'not_now' };
  if (data.startsWith(DECLINE_PREFIX)) {
    const requestId = data.slice(DECLINE_PREFIX.length);
    return CALLBACK_ID_RE.test(requestId) ? { kind: 'decline', requestId } : null;
  }
  return null;
}

/** A date or date-time as its day; anything else as written. */
function day(when: string | null): string {
  if (!when) return NOT_MEASURED;
  return /^\d{4}-\d{2}-\d{2}/.test(when) ? when.slice(0, 10) : when;
}

function plain(n: number): string {
  return n.toFixed(2).replace(/\.?0+$/, '');
}

/** Null cost is a cost concept that does not apply: no line. A null amount is not measured. */
function costLine(cost: CardCost | null): string | null {
  if (cost === null) return null;
  const a = cost.amount;
  if (a === null || typeof a !== 'number' || !Number.isFinite(a) || a < 0) return `Cost: ${NOT_MEASURED}`;
  if (a === 0) return 'Cost: free';
  if (cost.unit === 'usd') return `Cost: ${a < 0.005 ? 'less than $0.01' : `$${a.toFixed(2)}`}`;
  if (cost.unit === 'credits') return `Cost: ${a < 0.005 ? 'less than 0.01 credits' : `${plain(a)} ${a === 1 ? 'credit' : 'credits'}`}`;
  return `Cost: ${a < 0.005 ? 'less than 0.01 Stars' : `${plain(a)} Stars`}`;
}

function progressText(done: number | null, total: number | null): string {
  if (done !== null && total !== null) return `${done} of ${total} steps done`;
  if (total !== null) return `${total} steps, progress ${NOT_MEASURED}`;
  if (done !== null) return `${done} steps done, total ${NOT_MEASURED}`;
  return `Progress ${NOT_MEASURED}`;
}

const lines = (...parts: Array<string | null>) => parts.filter((p): p is string => p !== null).join('\n');

function approvalMessage(card: ApprovalCard, appUrl?: string): TelegramMessage {
  const decline = declineCallbackData(card.requestId);
  const keyboard: TelegramButton[] = [{ text: 'Show me', web_app: { url: approvalAppUrl(appUrl, card.requestId) } }];
  if (decline) keyboard.push({ text: 'Not this one', callback_data: decline });
  const cost = costLine(card.cost);
  return {
    text: lines(
      bold(`${card.teammate} asks for your OK`),
      safe(`${card.action} on ${card.target}`),
      safe(`Why: ${card.why}`),
      cost === null ? null : escapeHtml(cost),
      escapeHtml(`Risk: ${card.risk}`),
      escapeHtml(`Expires: ${day(card.expires)}`),
      escapeHtml('Nothing runs until you approve it in the app.'),
    ),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [keyboard] },
  };
}

function progressMessage(card: ProgressCard, appUrl?: string): TelegramMessage {
  return {
    text: lines(
      bold(`${card.teammate} is working on ${card.project}`),
      safe(`Now: ${card.step}`),
      escapeHtml(progressText(card.done, card.total)),
      escapeHtml(`Started: ${day(card.started)}`),
    ),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    // No "Stop": no route stops a run from here.
    reply_markup: { inline_keyboard: [[{ text: 'Watch', web_app: { url: miniAppUrl(appUrl, { orbit_open: 'work' }) } }]] },
  };
}

/** The first evidence link that is a real luminarasuite.com link, or null. */
function shareLinkOf(card: ResultCard): string | null {
  const hit = card.evidence.find((e) => isLuminaraUrl(e.url));
  return hit ? new URL(hit.url).toString() : null;
}

function resultMessage(card: ResultCard, appUrl?: string): TelegramMessage {
  const n = card.evidence.filter((e) => isLuminaraUrl(e.url)).length;
  const keyboard: TelegramButton[] = [{ text: 'Open', web_app: { url: miniAppUrl(appUrl, { orbit_open: 'home' }) } }];
  const share = shareLinkOf(card);
  if (share) keyboard.push({ text: 'Share', url: `https://t.me/share/url?url=${encodeURIComponent(share)}` });
  return {
    text: lines(
      bold(`${card.teammate} reports`),
      safe(card.verdict),
      escapeHtml(`Checked: ${day(card.checked)}`),
      escapeHtml(`Evidence links: ${n}`),
    ),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [keyboard] },
  };
}

function suggestionMessage(card: SuggestionCard, appUrl?: string): TelegramMessage {
  return {
    text: lines(bold(`${card.teammate} suggests`), safe(card.action), safe(`Why: ${card.reason}`)),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: {
      inline_keyboard: [[
        // Weekly decisions and prepared drafts live in the workspace, so "Do it" opens it.
        { text: 'Do it', web_app: { url: miniAppUrl(appUrl, { startapp: 'dashboard', orbit_open: 'classic' }) } },
        { text: 'Not now', callback_data: NOT_NOW_DATA },
      ]],
    },
  };
}

/** No answer route exists yet, so a question is a sentence with no buttons. */
function questionMessage(card: QuestionCard): TelegramMessage {
  return {
    text: safe(cardToSentence(card)),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  };
}

/** Assumes a card that already passed validateCard; every string is escaped either way. */
export function cardToTelegramMessage(card: OrbitCard, options: CardMessageOptions = {}): TelegramMessage {
  const message = buildCardMessage(card, options);
  return { ...message, text: clampMessageText(message.text) };
}

function buildCardMessage(card: OrbitCard, options: CardMessageOptions): TelegramMessage {
  switch (card.kind) {
    case 'approval':
      return approvalMessage(card, options.appUrl);
    case 'progress':
      return progressMessage(card, options.appUrl);
    case 'result':
      return resultMessage(card, options.appUrl);
    case 'suggestion':
      return suggestionMessage(card, options.appUrl);
    case 'question':
      return questionMessage(card);
  }
}

/**
 * The pushed approval: the lock screen shows message text, so it names the teammate and the
 * kind of action and nothing else. The details are behind "Show me", in the signed-in app.
 */
export function approvalPushMessage(input: { teammate: string; action: string; requestId: string; appUrl?: string }): TelegramMessage {
  const decline = declineCallbackData(input.requestId);
  const keyboard: TelegramButton[] = [{ text: 'Show me', web_app: { url: approvalAppUrl(input.appUrl, input.requestId) } }];
  if (decline) keyboard.push({ text: 'Not this one', callback_data: decline });
  return {
    text: lines(bold(`${input.teammate} asks for your OK`), safe(`Wants to ${input.action}.`), escapeHtml('Tap Show me for the details.')),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [keyboard] },
  };
}

export type DeclineOutcome = 'declined' | 'already_approved' | 'already_denied' | 'already_used' | 'expired';

const OUTCOME_LINE: Record<DeclineOutcome, string> = {
  declined: 'You said not this one. Nothing was run.',
  already_approved: 'Already approved in the app.',
  already_denied: 'Already declined.',
  already_used: 'Already approved and used.',
  expired: 'This request expired. Nothing was run.',
};

/** The message after a tap on "Not this one": what it was and what happened, with no buttons. */
export function declineOutcomeMessage(input: { teammate: string; action: string; outcome: DeclineOutcome }): TelegramMessage {
  return {
    text: lines(bold(`${input.teammate} asked: ${input.action}`), escapeHtml(OUTCOME_LINE[input.outcome])),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [] },
  };
}
