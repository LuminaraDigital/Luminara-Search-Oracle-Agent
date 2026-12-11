/**
 * Orbit cards as Telegram messages (Track TM2): the pure renderer. No approve button exists anywhere,
 * every dynamic string is escaped, a number that was not measured says so, and callback_data fits.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VALID_CARDS } from '../shared/cards/fixtures';
import type { ApprovalCard, OrbitCard, ProgressCard, ResultCard } from '../shared/cards/types';
import {
  CALLBACK_DATA_MAX_BYTES,
  TELEGRAM_TEXT_MAX,
  approvalPushMessage,
  cardToTelegramMessage,
  clampMessageText,
  declineCallbackData,
  declineOutcomeMessage,
  escapeHtml,
  noAutoLink,
  parseCallbackData,
  type TelegramButton,
} from '../worker/telegramCards';

const APP = 'https://www.luminarasuite.com/';
const buttons = (card: OrbitCard): TelegramButton[] => cardToTelegramMessage(card, { appUrl: APP }).reply_markup?.inline_keyboard.flat() ?? [];
const labels = (card: OrbitCard) => buttons(card).map((b) => b.text);
const webAppUrl = (b: TelegramButton | undefined) => (b && 'web_app' in b ? b.web_app.url : undefined);

const UUID = '3f0c9a52-6d1e-4b7a-9c3e-5a1b2c3d4e5f';
const approval: ApprovalCard = { ...VALID_CARDS.approval, requestId: UUID };

describe('cardToTelegramMessage: one message per card kind', () => {
  it('approval: Show me opens the Mini App on that request, Not this one declines, nothing approves', () => {
    const msg = cardToTelegramMessage(approval, { appUrl: APP });
    expect(msg.parse_mode).toBe('HTML');
    expect(msg.text).toContain('<b>Fixer asks for your OK</b>');
    // A zero-width space after the dot keeps the host from turning into a link.
    expect(msg.text).toContain('publish a title change on example.\u200Bcom/services');
    expect(msg.text).toContain('Risk: medium');
    expect(msg.text).toContain('Cost: $1.50');
    expect(labels(approval)).toEqual(['Show me', 'Not this one']);
    const [show, no] = buttons(approval);
    expect(webAppUrl(show)).toBe(`https://www.luminarasuite.com/?mcp_approval=${UUID}`);
    expect(no).toEqual({ text: 'Not this one', callback_data: `od:${UUID}` });
  });

  it('progress: Watch opens the Work panel; there is no Stop', () => {
    const [watch, ...rest] = buttons(VALID_CARDS.progress);
    expect(watch.text).toBe('Watch');
    expect(webAppUrl(watch)).toBe('https://www.luminarasuite.com/?orbit_open=work');
    expect(rest).toEqual([]);
    expect(cardToTelegramMessage(VALID_CARDS.progress).text).toContain('3 of 7 steps done');
  });

  it('result: Open always; Share only when a real luminarasuite.com link is on the card', () => {
    expect(labels({ ...VALID_CARDS.result, evidence: [] })).toEqual(['Open']);
    expect(labels({ ...VALID_CARDS.result, evidence: [{ label: 'x', url: 'https://evil.example/report' }] })).toEqual(['Open']);
    expect(labels(VALID_CARDS.result)).toEqual(['Open', 'Share']);
    const share = buttons(VALID_CARDS.result)[1];
    expect('url' in share && share.url).toBe(`https://t.me/share/url?url=${encodeURIComponent('https://luminarasuite.com/report/example')}`);
  });

  it('suggestion: Do it opens the Mini App, Not now only acknowledges', () => {
    const [doIt, notNow] = buttons(VALID_CARDS.suggestion);
    expect(doIt.text).toBe('Do it');
    expect(webAppUrl(doIt)).toBe('https://www.luminarasuite.com/?startapp=dashboard&orbit_open=classic');
    expect(notNow).toEqual({ text: 'Not now', callback_data: 'nn' });
  });

  it('question: no answer route exists, so it is a sentence with no buttons', () => {
    const msg = cardToTelegramMessage(VALID_CARDS.question);
    expect(msg.reply_markup).toBeUndefined();
    expect(msg.text).toContain('Coach asks: Which service should we promote first? Options: Implants, Whitening');
  });

  it('the web_app address is the site root even if the configured address carries a path', () => {
    expect(webAppUrl(buttons(approval)[0])).toBe(`https://www.luminarasuite.com/?mcp_approval=${UUID}`);
    const odd = cardToTelegramMessage(approval, { appUrl: 'https://staging.luminarasuite.com/some/path?x=1' });
    expect(odd.reply_markup?.inline_keyboard[0][0]).toEqual({ text: 'Show me', web_app: { url: `https://staging.luminarasuite.com/?mcp_approval=${UUID}` } });
  });
});

describe('escaping: every dynamic string is HTML-escaped', () => {
  const hostile = '<b>x</b> & <a href="javascript:1">y</a> *bold* _it_ [l](u) `c`';
  const text = (card: OrbitCard) => cardToTelegramMessage(card).text;

  it('escapeHtml covers & < > and quotes', () => {
    expect(escapeHtml('a & b < c > d "e"')).toBe('a &amp; b &lt; c &gt; d &quot;e&quot;');
    expect(escapeHtml(null)).toBe('');
  });

  it('approval, progress, result and suggestion text carry no raw tag from card fields', () => {
    const cards: OrbitCard[] = [
      { ...approval, teammate: hostile, action: hostile, target: hostile, why: hostile },
      { ...VALID_CARDS.progress, teammate: hostile, project: hostile, step: hostile },
      { ...VALID_CARDS.result, teammate: hostile, verdict: hostile },
      { ...VALID_CARDS.suggestion, teammate: hostile, action: hostile, reason: hostile },
      { ...VALID_CARDS.question, teammate: hostile, question: hostile, options: [{ id: 'a1', label: hostile }, { id: 'b2', label: 'ok' }] },
    ];
    for (const card of cards) {
      const out = text(card);
      expect(out, card.kind).not.toContain('<a href');
      expect(out, card.kind).not.toContain('<b>x</b>');
      expect(out, card.kind).toContain('&lt;b&gt;x&lt;/b&gt; &amp;');
      // The only tags left are the bot's own <b> title.
      expect(out.replace(/<\/?b>/g, ''), card.kind).not.toMatch(/<|>/);
    }
  });

  it('a markdown character is plain text in HTML mode', () => {
    expect(text({ ...VALID_CARDS.suggestion, action: 'fix *this* _page_' })).toContain('fix *this* _page_');
  });

  it('the decline outcome escapes too', () => {
    const m = declineOutcomeMessage({ teammate: '<i>T</i>', action: 'a & b', outcome: 'declined' });
    expect(m.text).toContain('&lt;i&gt;T&lt;/i&gt; asked: a &amp; b');
    expect(m.reply_markup).toEqual({ inline_keyboard: [] });
  });
});

describe('a value that was not measured reads "not measured", never 0', () => {
  it('progress', () => {
    const none: ProgressCard = { ...VALID_CARDS.progress, done: null, total: null, started: null };
    const t = cardToTelegramMessage(none).text;
    expect(t).toContain('Progress not measured');
    expect(t).toContain('Started: not measured');
    expect(t).not.toMatch(/\b0\b/);
    expect(cardToTelegramMessage({ ...none, total: 7 }).text).toContain('7 steps, progress not measured');
    expect(cardToTelegramMessage({ ...none, done: 2 }).text).toContain('2 steps done, total not measured');
  });

  it('cost: null amount is not measured, zero is free, no cost concept draws no line', () => {
    // The shared rule caps the amount: a figure no real cost reaches is not shown as a cost.
    expect(cardToTelegramMessage({ ...approval, cost: { amount: 5_000_000, unit: 'usd' } }).text).toContain('Cost: not measured');
    expect(cardToTelegramMessage({ ...approval, cost: { amount: null, unit: 'usd' } }).text).toContain('Cost: not measured');
    expect(cardToTelegramMessage({ ...approval, cost: { amount: 0, unit: 'usd' } }).text).toContain('Cost: free');
    expect(cardToTelegramMessage({ ...approval, cost: null }).text).not.toContain('Cost:');
    expect(cardToTelegramMessage({ ...approval, cost: { amount: 0.001, unit: 'usd' } }).text).toContain('less than $0.01');
    expect(cardToTelegramMessage({ ...approval, cost: { amount: 3, unit: 'stars' } }).text).toContain('Cost: 3 Stars');
  });

  it('result checked date and expiry', () => {
    const r: ResultCard = { ...VALID_CARDS.result, checked: null };
    expect(cardToTelegramMessage(r).text).toContain('Checked: not measured');
    expect(cardToTelegramMessage({ ...approval, expires: null }).text).toContain('Expires: not measured');
  });
});

describe('callbacks: opaque, within 64 bytes, and never an approval', () => {
  const everyCard: OrbitCard[] = [approval, ...Object.values(VALID_CARDS).filter((c) => c.kind !== 'approval')];

  it('every callback_data is at most 64 bytes', () => {
    for (const card of everyCard) {
      for (const b of buttons(card)) {
        if ('callback_data' in b) expect(new TextEncoder().encode(b.callback_data).length).toBeLessThanOrEqual(CALLBACK_DATA_MAX_BYTES);
      }
    }
    expect(declineCallbackData('a'.repeat(61))).toBe(`od:${'a'.repeat(61)}`);
    // 3 bytes of prefix + 62 is 65: the id cannot be carried, so the decline button is left off, Show me stays.
    expect(declineCallbackData('a'.repeat(62))).toBeNull();
    const long = { ...approval, requestId: 'r'.repeat(64) };
    expect(labels(long)).toEqual(['Show me']);
    expect(declineCallbackData('has space')).toBeNull();
    expect(declineCallbackData('')).toBeNull();
  });

  it('there is no approve callback or button on any card, the push, or in the callback parser', () => {
    const all = [...everyCard.flatMap((c) => buttons(c)), ...(approvalPushMessage({ teammate: 'Fixer', action: 'run x', requestId: UUID }).reply_markup?.inline_keyboard.flat() ?? [])];
    for (const b of all) {
      expect(b.text).not.toMatch(/approve|ship it|yes|allow/i);
      if ('callback_data' in b) expect(b.callback_data).toMatch(/^(od:[A-Za-z0-9_-]+|nn)$/);
    }
    expect(parseCallbackData(`ap:${UUID}`)).toBeNull();
    expect(parseCallbackData(`approve:${UUID}`)).toBeNull();
    expect(parseCallbackData(`od:${UUID}`)).toEqual({ kind: 'decline', requestId: UUID });
    expect(parseCallbackData('nn')).toEqual({ kind: 'not_now' });
    expect(parseCallbackData('od:' + 'x'.repeat(70))).toBeNull();
    expect(parseCallbackData(undefined)).toBeNull();
    expect(parseCallbackData('od:a b')).toBeNull();
  });

  it('the worker modules never import an approve function', () => {
    for (const file of ['worker/telegramCards.ts', 'worker/telegramOrbit.ts', 'worker/telegramApprovalPush.ts']) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/approveActionRequest/);
    }
  });
});

describe('approvalPushMessage: the lock-screen text names the teammate and the action type only', () => {
  it('has no target, reason, cost or id in its text', () => {
    const m = approvalPushMessage({ teammate: 'Fixer', action: 'run prepare cms mcp call', requestId: UUID, appUrl: APP });
    expect(m.text).toContain('Fixer asks for your OK');
    expect(m.text).toContain('Wants to run prepare cms mcp call.');
    expect(m.text).not.toContain(UUID);
    expect(m.text).not.toMatch(/Why|Cost|Risk|Expires/);
    expect(m.reply_markup?.inline_keyboard[0].map((b) => b.text)).toEqual(['Show me', 'Not this one']);
  });
});

describe('noAutoLink: card text never becomes a link, a mention, a hashtag or a command', () => {
  const Z = '\u200B';
  it('breaks a web address, a mention, a hashtag and a command', () => {
    expect(noAutoLink('see evil.com/login now')).toBe(`see evil.${Z}com/login now`);
    expect(noAutoLink('@someone')).toBe(`@${Z}someone`);
    expect(noAutoLink('#tag')).toBe(`#${Z}tag`);
    expect(noAutoLink('/start')).toBe(`/${Z}start`);
    expect(noAutoLink('try /start or /help')).toBe(`try /${Z}start or /${Z}help`);
  });
  it('leaves a normal sentence, with its full stop at the end, byte for byte', () => {
    for (const text of ['Nothing runs until you approve it in the app.', 'I checked it. It is fine.', 'Done. Then it stops...', 'a/b and 3/4']) {
      expect(noAutoLink(text)).toBe(text);
    }
  });
  it('is applied to every dynamic field of a message, and not to the button labels or URLs', () => {
    const hostile: ApprovalCard = {
      ...approval,
      teammate: 'Fixer',
      action: 'open evil.com/login',
      target: 'www.evil.com',
      why: 'ask @someone about #tag, then /start',
    };
    const msg = cardToTelegramMessage(hostile, { appUrl: APP });
    expect(msg.text).toContain(`evil.${Z}com/login`);
    expect(msg.text).toContain(`www.${Z}evil.${Z}com`);
    expect(msg.text).toContain(`@${Z}someone`);
    expect(msg.text).toContain(`#${Z}tag`);
    expect(msg.text).toContain(`/${Z}start`);
    expect(msg.text).not.toMatch(/evil\.com|@someone|#tag|\/start/);
    // The real buttons are untouched.
    expect(labels(hostile)).toEqual(['Show me', 'Not this one']);
    expect(webAppUrl(buttons(hostile)[0])).toBe(`https://www.luminarasuite.com/?mcp_approval=${UUID}`);
    expect(JSON.stringify(msg.reply_markup)).not.toContain(Z);
    // The cost line keeps its decimal point: it is a number, not an address.
    expect(msg.text).toContain('Cost: $1.50');
  });
  it('covers the other card kinds and the push', () => {
    const sentence = cardToTelegramMessage(VALID_CARDS.question, { appUrl: APP }).text;
    expect(sentence).not.toMatch(/[a-z]\.[a-z]/);
    expect(approvalPushMessage({ teammate: 'Fixer', action: 'run evil.com', requestId: UUID }).text).toContain(`evil.${Z}com`);
    expect(declineOutcomeMessage({ teammate: 'Fixer', action: 'run evil.com', outcome: 'declined' }).text).toContain(`evil.${Z}com`);
  });
});

describe('clampMessageText: a message never exceeds what Telegram accepts', () => {
  it('leaves a short message alone', () => {
    expect(clampMessageText('hello')).toBe('hello');
    expect(clampMessageText('x'.repeat(TELEGRAM_TEXT_MAX))).toHaveLength(TELEGRAM_TEXT_MAX);
  });
  it('cuts to the limit with an ellipsis', () => {
    const out = clampMessageText('x'.repeat(TELEGRAM_TEXT_MAX + 500));
    expect(out.length).toBeLessThanOrEqual(TELEGRAM_TEXT_MAX);
    expect(out.endsWith('\u2026')).toBe(true);
  });
  it('never cuts a character in half', () => {
    const out = clampMessageText('a'.repeat(TELEGRAM_TEXT_MAX - 2) + '\u{1F600}\u{1F600}\u{1F600}');
    expect(out.length).toBeLessThanOrEqual(TELEGRAM_TEXT_MAX);
    expect(out).not.toMatch(/[\uD800-\uDBFF]$/);
    expect(out).not.toMatch(/[\uD800-\uDBFF][^\uDC00-\uDFFF]/);
  });
  it('does not leave half a tag, half an entity or an open <b> behind', () => {
    const tail = clampMessageText(`<b>${'y'.repeat(TELEGRAM_TEXT_MAX + 50)}</b>`);
    expect(tail.length).toBeLessThanOrEqual(TELEGRAM_TEXT_MAX);
    expect(tail.endsWith('\u2026</b>')).toBe(true);
    // The cut lands inside an entity ("&a") and inside a tag ("<b"): both are dropped, not sent broken.
    const entity = clampMessageText('x'.repeat(TELEGRAM_TEXT_MAX - 7) + '&amp;&amp;&amp;');
    expect(entity).not.toMatch(/&[a-z]*\u2026?$/);
    expect(entity.endsWith('x\u2026')).toBe(true);
    const tag = clampMessageText('x'.repeat(TELEGRAM_TEXT_MAX - 7) + '<b>bold</b>');
    expect(tag).not.toMatch(/<[^>]*\u2026?$/);
    expect(tag.endsWith('x\u2026')).toBe(true);
  });
  it('is applied to every card message', () => {
    const huge: ApprovalCard = { ...approval, why: 'w'.repeat(9000), action: 'a'.repeat(9000) };
    const msg = cardToTelegramMessage(huge, { appUrl: APP });
    expect(msg.text.length).toBeLessThanOrEqual(TELEGRAM_TEXT_MAX);
    expect(msg.reply_markup?.inline_keyboard[0]).toHaveLength(2);
  });
});
