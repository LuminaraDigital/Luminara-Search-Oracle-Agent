// cardToSentence: how a host that cannot draw buttons shows a card. One sentence and one
// luminarasuite.com link. A value that was not measured reads "not measured", never 0.

import { isLuminaraUrl } from './link';
import type { CardCost, OrbitCard } from './types';

export const CARD_DEFAULT_LINK = 'https://luminarasuite.com/app';
export const NOT_MEASURED = 'not measured';
const MAX_AMOUNT = 1_000_000;

/** Only https links on luminarasuite.com (or a subdomain) are allowed; anything else falls back. */
function safeLink(link: string | undefined): string {
  return link && isLuminaraUrl(link) ? new URL(link).toString() : CARD_DEFAULT_LINK;
}

/**
 * Collapses whitespace, strips control, format and other invisible characters, and drops trailing sentence punctuation.
 * Protects the one-sentence text of a card that already passed validateCard. Separate from the feed and desktop cleaners on purpose.
 */
function t(s: string): string {
  return s
    .replace(/\s+/g, ' ')
    .replace(/\p{C}/gu, '')
    .trim()
    .replace(/[.!?:;,]+$/, '');
}

/** A plain decimal with at most two places, never exponent notation. */
function plain(n: number): string {
  return n.toFixed(2).replace(/\.?0+$/, '');
}

/** The amount of a cost in words: "not measured", "free", "$1.50", "2 credits". Never 0 for an amount that was not measured. */
export function costAmount(cost: CardCost): string {
  const a = cost.amount;
  if (a === null || typeof a !== 'number' || !Number.isFinite(a) || a < 0 || a > MAX_AMOUNT) return NOT_MEASURED;
  if (a === 0) return 'free';
  // Below one cent a plain amount would round to 0 and read as free.
  const tiny = a < 0.005;
  if (cost.unit === 'usd') return tiny ? 'less than $0.01' : `$${a.toFixed(2)}`;
  if (cost.unit === 'credits') return tiny ? 'less than 0.01 credits' : `${plain(a)} ${a === 1 ? 'credit' : 'credits'}`;
  if (cost.unit === 'stars') return tiny ? 'less than 0.01 Stars' : `${plain(a)} Stars`;
  return NOT_MEASURED;
}

function money(cost: CardCost | null): string {
  if (cost === null) return 'no cost';
  const amount = costAmount(cost);
  return amount === NOT_MEASURED ? `cost ${NOT_MEASURED}` : amount;
}

/** How far a run is, in words, from counts that may not be measured. */
export function progressPhrase(done: number | null, total: number | null): string {
  if (done !== null && total !== null) return `${done} of ${total} steps done`;
  if (total !== null) return `${total} steps, progress ${NOT_MEASURED}`;
  if (done !== null) return `${done} steps done, total ${NOT_MEASURED}`;
  return `progress ${NOT_MEASURED}`;
}

function sentenceFor(card: OrbitCard): string {
  switch (card.kind) {
    case 'progress':
      return `${t(card.teammate)} is working on ${t(card.project)}, now at ${t(card.step)} (${progressPhrase(card.done, card.total)}).`;
    case 'approval': {
      const expiry = card.expires ? `, expires ${t(card.expires)}` : '';
      return `${t(card.teammate)} asks to ${t(card.action)} ${t(card.target)} because ${t(card.why)} (${money(card.cost)}, ${card.risk} risk${expiry}).`;
    }
    case 'result': {
      const n = card.evidence.filter((e) => isLuminaraUrl(e.url)).length;
      const evidence = `${n} evidence link${n === 1 ? '' : 's'}`;
      const checked = card.checked ? `checked ${t(card.checked)}` : `date checked ${NOT_MEASURED}`;
      return `${t(card.teammate)} found: ${t(card.verdict)} (${evidence}, ${checked}).`;
    }
    case 'suggestion':
      return `${t(card.teammate)} suggests you ${t(card.action)} because ${t(card.reason)}.`;
    case 'question':
      return `${t(card.teammate)} asks: ${t(card.question)}? Options: ${card.options.map((o) => t(o.label)).join(', ')}.`;
  }
}

/**
 * Assumes a card that already passed validateCard. The link is checked against luminarasuite.com and
 * falls back to the default. `trustedLink` skips that check, for a caller that built the link itself
 * (the approval link on the app's own origin, which differs in staging).
 */
export function cardToSentence(card: OrbitCard, link?: string, options: { trustedLink?: boolean } = {}): string {
  return `${sentenceFor(card)} ${options.trustedLink && link ? link : safeLink(link)}`;
}
