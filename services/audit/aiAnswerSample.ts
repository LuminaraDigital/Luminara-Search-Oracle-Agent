/**
 * One capped live answer sample for the free check.
 * The Worker asks Tavily (web search with its own answer). The label names that
 * provider only. A single sample is not a score and not a ranking.
 */
import { classifyMention, hostCountry, sameSite } from './entityMatch';

export const AI_SAMPLE_PROVIDER = 'Tavily';

export const AI_SAMPLE_ANON_DAILY = 1;
export const AI_SAMPLE_FREE_DAILY = 3;
/** Tavily calls per UTC day for every caller. 0 pauses live calls. */
export const AI_SAMPLE_BUDGET_DEFAULT = 30;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export type AiSamplePrompt = {
  prompt: string;
  answer: string;
  named: boolean;
  siteIsSource: boolean;
  namesake: boolean;
  citedDomains: string[];
};

export type AiSampleReasonCode =
  | 'paused'
  | 'budget'
  | 'no_key'
  | 'no_signal'
  | 'cap'
  | 'unavailable'
  | 'empty'
  | 'paid';

export type AiAnswerSample =
  | {
      status: 'measured';
      label: string;
      provider: typeof AI_SAMPLE_PROVIDER;
      answeredAt: string;
      named: boolean;
      siteIsSource: boolean;
      namesake: boolean;
      citedDomains: string[];
      prompts: AiSamplePrompt[];
      nextStep: string;
    }
  | {
      status: 'not_measured';
      label: 'Not measured';
      reasonCode: AiSampleReasonCode;
      reason: string;
      nextStep: string;
    };

export function sampleBudget(raw: string | undefined): number {
  if (raw == null || raw.trim() === '') return AI_SAMPLE_BUDGET_DEFAULT;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return AI_SAMPLE_BUDGET_DEFAULT;
  return Math.floor(parsed);
}

/** Suburb, then region, then country. A .au host supplies Australia when the page states none. */
export function buyerPlace(input: { host?: string; suburb?: string; region?: string; country?: string }): string {
  const stated = (input.country || '').trim();
  const country = stated || hostCountry(input.host || '');
  return [input.suburb, input.region, country].map((part) => (part || '').trim()).filter(Boolean).join(', ');
}

/** Buyer, reviews, then a seller question. At most three. Empty when the page named neither. */
export function buyerPrompts(input: {
  agencyName: string;
  suburb: string;
  host?: string;
  region?: string;
  country?: string;
}): string[] {
  const suburb = input.suburb.trim();
  const agency = input.agencyName.trim();
  const place = suburb ? buyerPlace(input) : '';
  const prompts: string[] = [];
  if (place) prompts.push(`best real estate agent in ${place}`);
  if (agency) prompts.push(`${agency} reviews`);
  if (place && prompts.length < 3) prompts.push(`who should I use to sell my home in ${place}`);
  return prompts.slice(0, 3);
}

export function sampleDate(answeredAt: string): string {
  const at = new Date(answeredAt);
  if (Number.isNaN(at.getTime())) return answeredAt.slice(0, 10);
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
}

/**
 * Tavily does not return a model id. The label says what was asked (live web search) and names
 * Tavily as the source, and no other product.
 */
export function sampleLabel(count: number, answeredAt: string): string {
  const word = count === 1 ? 'one live web-search answer' : `${count === 2 ? 'two' : 'three'} live web-search answers`;
  return `Measured: ${word} on ${sampleDate(answeredAt)} (source: ${AI_SAMPLE_PROVIDER})`;
}

export function sampleNextStep(tier: 'guest' | 'free' | 'paid'): string {
  if (tier === 'paid') {
    return 'Weekly re-audit reminders start on Growth. Live answers from specific AI products stay on Agency or your own search login.';
  }
  if (tier === 'free') return 'Upgrade for weekly re-audit reminders.';
  return 'Create a free account for more daily samples. Upgrade for weekly re-audit reminders.';
}

const TOOL_HOSTS = ['tavily.com', 'exa.ai'];

function toolHost(host: string): boolean {
  return TOOL_HOSTS.some((tool) => host === tool || host.endsWith(`.${tool}`));
}

export type SampleMention = {
  named: boolean;
  siteIsSource: boolean;
  namesake: boolean;
};

/** Named is prose. A hostname match is a source. A namesake is neither. */
export function sampleMention(input: {
  domain: string;
  agencyName: string;
  answer: string;
  urls: readonly string[];
  prompt?: string;
}): SampleMention {
  const entity = { domain: input.domain, brandName: input.agencyName };
  const kind = classifyMention(entity, { text: input.answer, query: input.prompt });
  return {
    named: kind === 'same',
    namesake: kind === 'namesake',
    siteIsSource: input.urls.some((url) => classifyMention(entity, { url }) === 'source'),
  };
}

export function answerNamesAgency(input: {
  domain: string;
  agencyName: string;
  answer: string;
  urls: readonly string[];
  prompt?: string;
}): boolean {
  return sampleMention(input).named;
}

/** Hosts cited in the answer or the search results, excluding the audited site and search tools. At most eight. */
export function citedDomains(urls: readonly string[], auditedDomain: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of urls) {
    let host = '';
    try {
      host = new URL(raw).hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
    } catch {
      continue;
    }
    if (!host.includes('.') || toolHost(host) || sameSite(host, auditedDomain) || seen.has(host)) continue;
    seen.add(host);
    out.push(host);
    if (out.length === 8) break;
  }
  return out;
}

/** Keep a whole sentence when the answer is longer than the cap. */
export function clipSampleAnswer(text: string, max = 500): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const window = trimmed.slice(0, max);
  let end = -1;
  for (let i = 0; i < window.length; i += 1) {
    const ch = window[i];
    if (ch !== '.' && ch !== '!' && ch !== '?') continue;
    const next = window[i + 1];
    if (next && next !== ' ' && next !== '\n') continue;
    end = i;
  }
  if (end >= 40) return window.slice(0, end + 1).trim();
  const space = window.lastIndexOf(' ');
  if (space >= 40) return window.slice(0, space).trim();
  return window.trim();
}

export function urlsInText(text: string): string[] {
  return text.match(/https:\/\/[^\s)>\],"']+/g) || [];
}
