// cardToSentence: how a host that cannot draw buttons shows a card. One sentence and one
// luminarasuite.com link. A value that was not measured reads "not measured", never 0.

import type { OrbitCard } from './types';

export const CARD_DEFAULT_LINK = 'https://luminarasuite.com/app';
const NOT_MEASURED = 'not measured';

/** Only https links on luminarasuite.com (or a subdomain) are allowed; anything else falls back. */
function safeLink(link: string | undefined): string {
  if (!link) return CARD_DEFAULT_LINK;
  try {
    const u = new URL(link);
    const host = u.hostname.toLowerCase();
    if (u.protocol === 'https:' && (host === 'luminarasuite.com' || host.endsWith('.luminarasuite.com')) && !u.username && !u.password) {
      return u.toString();
    }
  } catch {
    // fall through
  }
  return CARD_DEFAULT_LINK;
}

/** Collapses whitespace and drops trailing sentence punctuation so the sentence reads as one. */
function t(s: string): string {
  return s.replace(/\s+/g, ' ').trim().replace(/[.!?:;,]+$/, '');
}

function money(cost: number | null): string {
  return cost === null ? `cost ${NOT_MEASURED}` : `cost $${cost.toFixed(2)}`;
}

function sentenceFor(card: OrbitCard): string {
  switch (card.kind) {
    case 'progress': {
      const count =
        card.done !== null && card.total !== null ? `${card.done} of ${card.total} steps done` : `progress ${NOT_MEASURED}`;
      return `${t(card.teammate)} is working on ${t(card.project)}, now at ${t(card.step)} (${count}).`;
    }
    case 'approval': {
      const expiry = card.expires ? `, expires ${t(card.expires)}` : '';
      return `${t(card.teammate)} asks to ${t(card.action)} ${t(card.target)} because ${t(card.why)} (${money(card.cost)}, ${card.risk} risk${expiry}).`;
    }
    case 'result': {
      const n = card.evidence.length;
      const evidence = `${n} evidence link${n === 1 ? '' : 's'}`;
      const checked = card.checked ? `checked ${t(card.checked)}` : `date checked ${NOT_MEASURED}`;
      return `${t(card.teammate)} found: ${t(card.verdict)} (${evidence}, ${checked}).`;
    }
    case 'suggestion':
      return `${t(card.teammate)} suggests you ${t(card.action)} because ${t(card.reason)}.`;
    case 'question':
      return `${t(card.teammate)} asks: ${t(card.question)}? Options: ${card.options.map(t).join(', ')}.`;
  }
}

/** Assumes a card that already passed validateCard. */
export function cardToSentence(card: OrbitCard, link?: string): string {
  return `${sentenceFor(card)} ${safeLink(link)}`;
}
