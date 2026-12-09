/**
 * Deterministic check for customer marketing copy, run on structured segments.
 * Pure function: no network, no model, no clock unless `now` is not given.
 *
 * A draft is a list of segments. Facts carry a `source_id` from a closed set: the owner's approved claims
 * (not expired) and the evidence ids passed in. Puffery and calls to action carry no source.
 * A hit is a block. The only way to `needs_review` is a regulated topic or an advisory verdict
 * (see applyAdvisoryVerdict), and an advisory verdict can never clear a block.
 *
 * Do not use services/prompts/crew/brandGuard.ts here. It guards Luminara's own prompts and bans
 * platform names that customer copy may legitimately use.
 */
import { findNumberSpans } from '../../worker/agentOutputValidators';
import { findHealthClaimPhrases } from '../audit/healthClaimGuard';
import { wrapUntrustedContent } from '../../utils/untrustedContent';
import { claimIsExpired, type ApprovedClaim, type BrandKit } from './brandKit';

export type SegmentKind = 'fact' | 'puffery' | 'cta' | 'disclosure';
export const SEGMENT_KINDS: readonly SegmentKind[] = ['fact', 'puffery', 'cta', 'disclosure'];

export interface AssetSegment {
  kind: SegmentKind;
  text: string;
  source_id?: string;
  /**
   * Rules this segment is exempt from. Server code that builds a segment itself (a fixed legal line, say)
   * may set it. Never copy it from a request or from model output: the routes drop it.
   */
  trustedFor?: readonly CheckRuleId[];
}

export type AssetKind = 'social_post' | 'email' | 'gbp_post' | 'faq_block' | 'video_script' | 'ad';

export interface EmailFields {
  senderName?: string;
  unsubscribeUrl?: string;
  postalAddress?: string;
}

export interface EvidenceItem {
  id: string;
  text: string;
}

export type CheckRuleId =
  | 'invalid_segment'
  | 'missing_source'
  | 'unknown_source'
  | 'expired_claim'
  | 'invented_number'
  | 'unsupported_fact'
  | 'unsupported_credential'
  | 'superlative'
  | 'competitor_comparison'
  | 'health_claim'
  | 'testimonial_unsourced'
  | 'fabricated_review'
  | 'undisclosed_connection'
  | 'political_content'
  | 'banned_word'
  | 'banned_claim'
  | 'email_missing_sender'
  | 'email_missing_unsubscribe'
  | 'email_missing_postal'
  | 'regulated_topic';

/** Every rule, in the order the check runs them. The eval requires a labelled case for each. */
export const CHECK_RULES: readonly CheckRuleId[] = [
  'invalid_segment',
  'missing_source',
  'unknown_source',
  'expired_claim',
  'invented_number',
  'unsupported_fact',
  'unsupported_credential',
  'superlative',
  'competitor_comparison',
  'health_claim',
  'testimonial_unsourced',
  'fabricated_review',
  'undisclosed_connection',
  'political_content',
  'banned_word',
  'banned_claim',
  'email_missing_sender',
  'email_missing_unsubscribe',
  'email_missing_postal',
  'regulated_topic',
];

export interface CheckFinding {
  rule: CheckRuleId;
  severity: 'block' | 'review';
  /** Index of the segment, or -1 for a rule about the whole asset. */
  segment: number;
  excerpt: string;
  detail: string;
}

export type CheckStatus = 'pass' | 'blocked' | 'needs_review';

export interface CheckResult {
  status: CheckStatus;
  findings: CheckFinding[];
}

export interface CheckInput {
  kind: AssetKind;
  segments: AssetSegment[];
  /** Approved claims, banned words and regulated topics come from here. */
  kit: Pick<BrandKit, 'approvedClaims' | 'bannedWords' | 'regulatedTopics'>;
  /** Business DNA negativeConstraints, read as banned claims. */
  bannedClaims?: string[];
  /** Closed set of evidence ids the draft may cite, with the text each id points at. */
  evidence?: EvidenceItem[];
  /** Competitor names from Business DNA. */
  competitors?: string[];
  email?: EmailFields;
  now?: number;
  /** Test hook for the mutation run. Never set in product code. */
  disabledRules?: readonly CheckRuleId[];
}

const MAX_SEGMENTS = 60;
const MAX_SEGMENT_CHARS = 4000;

type Source =
  | { type: 'claim'; claim: ApprovedClaim; text: string }
  | { type: 'evidence'; text: string }
  | { type: 'expired'; claim: ApprovedClaim }
  | { type: 'missing' }
  | { type: 'unknown' };

interface Ctx {
  input: CheckInput;
  segments: AssetSegment[];
  sources: Source[];
}

type Rule = (ctx: Ctx) => CheckFinding[];

function excerpt(text: string, start: number, end: number): string {
  const from = Math.max(0, start - 30);
  const to = Math.min(text.length, end + 30);
  return text.slice(from, to).replace(/\s+/g, ' ').trim().slice(0, 90);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function wholeWordRe(term: string): RegExp {
  const body = escapeRegExp(term.trim()).replace(/\s+/g, '\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'iu');
}

function resolveSource(segment: AssetSegment, input: CheckInput): Source {
  const id = typeof segment.source_id === 'string' ? segment.source_id.trim() : '';
  if (!id) return { type: 'missing' };
  const now = input.now ?? Date.now();
  const claim = input.kit.approvedClaims.find((c) => c.id === id);
  if (claim) return claimIsExpired(claim, now) ? { type: 'expired', claim } : { type: 'claim', claim, text: claim.text };
  const evidence = (input.evidence ?? []).find((e) => e.id === id);
  if (evidence) return { type: 'evidence', text: evidence.text };
  return { type: 'unknown' };
}

// ---- normalisation --------------------------------------------------------------------------------------

const INVISIBLE_RE = /[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;

const CONFUSABLES: Record<string, string> = {
  '\u0430': 'a', '\u0435': 'e', '\u043e': 'o', '\u0440': 'p', '\u0441': 'c', '\u0443': 'y', '\u0445': 'x',
  '\u0456': 'i', '\u0455': 's', '\u0458': 'j', '\u04bb': 'h', '\u043a': 'k', '\u043c': 'm', '\u0442': 't',
  '\u0410': 'A', '\u0415': 'E', '\u041e': 'O', '\u0420': 'P', '\u0421': 'C', '\u0425': 'X', '\u0406': 'I',
  '\u041d': 'H', '\u041a': 'K', '\u041c': 'M', '\u0422': 'T', '\u0412': 'B',
  '\u03b1': 'a', '\u03bf': 'o', '\u03b5': 'e', '\u03b9': 'i', '\u03bd': 'v', '\u03c1': 'p', '\u03c4': 't',
  '\u03c5': 'u', '\u03ba': 'k', '\u03c7': 'x', '\u039f': 'O', '\u0391': 'A', '\u0395': 'E', '\u0399': 'I',
};

/**
 * Makes look-alike spellings read as plain text before any rule runs: compatibility forms (full-width letters),
 * invisible characters, and Cyrillic or Greek letters mixed into a Latin word. A word written wholly in
 * another script is left alone.
 */
export function foldText(input: string): string {
  const text = String(input ?? '').normalize('NFKC').replace(INVISIBLE_RE, '');
  return text.replace(/[\p{L}\p{M}]+/gu, (word) => {
    if (!/[A-Za-z]/.test(word)) return word;
    return Array.from(word, (ch) => CONFUSABLES[ch] ?? ch).join('');
  });
}

// ---- numbers: digits and number words --------------------------------------------------------------------

const SMALL_NUMBERS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, dozen: 12, half: 0.5,
};
const SCALES: Record<string, number> = { hundred: 100, thousand: 1000, million: 1e6, billion: 1e9 };

interface NumberHit {
  raw: string;
  value: number;
  start: number;
  end: number;
}

function wordNumbers(text: string): NumberHit[] {
  const tokens = [...text.matchAll(/[A-Za-z]+/g)].map((m) => ({ w: m[0].toLowerCase(), start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
  const hits: NumberHit[] = [];
  let total = 0;
  let current = 0;
  let active = false;
  let start = 0;
  let end = 0;
  const flush = () => {
    if (active) hits.push({ raw: text.slice(start, end), value: total + current, start, end });
    total = 0;
    current = 0;
    active = false;
  };
  tokens.forEach((token, i) => {
    if (active && !/^[\s-]+$/.test(text.slice(end, token.start))) flush();
    const next = tokens[i + 1]?.w;
    const small = token.w === 'one' && next && next in SCALES ? 1 : SMALL_NUMBERS[token.w];
    if (small !== undefined) {
      if (!active) start = token.start;
      active = true;
      current += small;
      end = token.end;
    } else if (token.w in SCALES) {
      if (!active) {
        start = token.start;
        current = 1;
        active = true;
      }
      if (token.w === 'hundred') current *= 100;
      else {
        total += current * SCALES[token.w];
        current = 0;
      }
      end = token.end;
    } else if (token.w === 'and' && active && next && (next in SMALL_NUMBERS || next in SCALES)) {
      // "one hundred and five"
    } else flush();
  });
  flush();
  return hits;
}

/** Every number in the text, as digits or as words ("twelve hundred", "fifty percent", "ten times"). */
function findNumbers(text: string): NumberHit[] {
  const plain = text.replace(/(\d),(?=\d{3}\b)/g, '$1');
  const digits = findNumberSpans(plain).map((span) => ({ raw: span.raw, value: span.value, start: span.start, end: span.end }));
  return [...digits, ...wordNumbers(plain)];
}

function numbersIn(text: string): Set<number> {
  return new Set(findNumbers(text).map((hit) => hit.value));
}

// ---- support: does the source say what the fact says -----------------------------------------------------

const STOP_WORDS = new Set(
  'the and for with that this from our are was were has have had you your they them their its not but all any can will would should about into over than then there here also just very more most some such each every been being who whom what when where which while per via out off one two'.split(' '),
);

function contentStems(text: string): string[] {
  const out: string[] = [];
  for (const m of text.toLowerCase().matchAll(/[a-z][a-z'-]{2,}/g)) {
    const word = m[0].replace(/'s$/, '');
    if (STOP_WORDS.has(word)) continue;
    out.push(word.length > 4 ? word.replace(/(?:ing|ed|es|s)$/, '') : word);
  }
  return out;
}

const MIN_SUPPORT = 0.6;
const CREDENTIAL_RE = /\b(?:certified|certification|licen[cs]ed|accredited|accreditation|awards?|award[\s-]winning|iso\s?\d*|registered|endorsed|qualified|approved\s+by|member\s+of)\b/i;

function each(ctx: Ctx, kinds: readonly SegmentKind[], visit: (segment: AssetSegment, index: number) => CheckFinding[]): CheckFinding[] {
  const out: CheckFinding[] = [];
  ctx.segments.forEach((segment, index) => {
    if (kinds.includes(segment.kind)) out.push(...visit(segment, index));
  });
  return out;
}

const QUOTE_RE = /["“]([^"”]{12,})["”]/;

function normText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** The segment text with any quote that sits word for word in its evidence source taken out. */
function withoutVerbatimQuote(segment: AssetSegment, source: Source): string {
  if (source.type !== 'evidence') return segment.text;
  const quote = segment.text.match(QUOTE_RE);
  if (!quote || !normText(source.text).includes(normText(quote[1]))) return segment.text;
  return segment.text.replace(quote[0], ' ');
}

/** Every kind of segment runs the copy rules. A disclosure is customer copy too. */
const COPY_KINDS: readonly SegmentKind[] = SEGMENT_KINDS;
const NON_DISCLOSURE: readonly SegmentKind[] = ['fact', 'puffery', 'cta'];

function matchAll(re: RegExp, text: string): RegExpMatchArray[] {
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  return [...text.matchAll(new RegExp(re.source, flags))];
}

// ---- patterns -------------------------------------------------------------------------------------------

const SUPERLATIVE_RES: RegExp[] = [
  /\bbest\b/i,
  /(?:^|[\s(])#\s?1\b/i,
  /\bnumber\s+(?:one|1)\b/i,
  /\bno\.?\s?1\b/i,
  /\bthe\s+only\b/i,
  /\bonly\s+(?:one|company|provider|agency|brand|choice|option|clinic|place|store|shop|way)\b/i,
  /\bguarantee[sd]?\b/i,
  /\bcheapest\b/i,
  /\blowest\s+(?:price|prices|cost)\b/i,
  /\bfastest\b/i,
  /\bmost\s+(?:trusted|popular|awarded|reviewed|affordable|reliable)\b/i,
  /\b(?:\d+(?:\.\d+)?)\s?[x\u00d7](?![a-z])/i,
  /\b(?:better|faster|cheaper|stronger|smarter|safer|quicker|easier)\s+than\b/i,
  /\b(?:two|three|four|five|six|seven|eight|nine|ten|twenty|fifty|hundred)\s+times\s+(?:faster|better|cheaper|stronger|more|safer|quicker)\b/i,
];

const COMPARISON_RES: RegExp[] = [
  /\b(?:better|faster|cheaper|stronger|smarter|safer|quicker|easier|worse|slower)\s+than\b/i,
  /\bunlike\b/i,
  /\bvs\.?\b/i,
  /\bversus\b/i,
  /\binstead\s+of\b/i,
  /\balternative\s+to\b/i,
  /\bswitch(?:ing)?\s+from\b/i,
  /\bbeats?\b/i,
  /\boutperforms?\b/i,
];

const OWN_HEALTH_RES: RegExp[] = [
  /\b(?:lose|drop|shed)\s+\d+\s*(?:kg|kilos?|lbs?|pounds?)\b/i,
  /\bFDA[\s-]approved\b/i,
  /\bTGA[\s-](?:approved|endorsed|certified)\b/i,
  /\bmiracle\s+(?:cure|remedy|pill|solution)\b/i,
  /\b(?:reverses?|reversing)\s+(?:aging|ageing|diabetes|hair\s+loss)\b/i,
  /\bno\s+side\s+effects\b/i,
  /\bdoctor[\s-]recommended\b/i,
];

const TESTIMONIAL_RES: RegExp[] = [
  /\btestimonials?\b/i,
  /\b(?:[1-5]|five|four)[\s-]?stars?\b/i,
  /\b(?:customers?|clients?|patients?)\s+(?:say|said|love|loved|rave|raved)\b/i,
  /\bwhat\s+(?:our\s+)?(?:customers|clients|patients)\s+say\b/i,
  /["\u201c][^"\u201d]{12,}["\u201d]\s*(?:[-,\u2013]|\u2014)\s*[A-Z][\w.]*/,
  /\breview(?:ed|s)?\s+(?:from|by)\b/i,
];

const FABRICATED_REVIEW_RE = /\b(?:ai|synthetic|generated|fake|made[\s-]up|invented|sample)[\s-](?:review|testimonial)s?\b/i;

const CONNECTION_RES: RegExp[] = [
  /\bsponsored\b/i,
  /\bpaid\s+partnership\b/i,
  /\bgifted\b/i,
  /\baffiliate\b/i,
  /\bbrand\s+ambassador\b/i,
  /\bin\s+partnership\s+with\b/i,
  /\b(?:received|got)\b[^.!?]{0,40}\b(?:for\s+free|free\s+of\s+charge)\b/i,
  /\bfree\s+(?:product|sample)s?\s+(?:from|in\s+exchange)\b/i,
  /\bearn(?:s|ed)?\s+(?:a\s+)?commission\b/i,
  /(?:^|\s)#(?:ad|sponsored|gifted|affiliate)\b/i,
];

const DISCLOSURE_RE =
  /(?:^|\s)#(?:ad|sponsored|gifted|affiliate)\b|\b(?:paid\s+partnership|sponsored|gifted|affiliate\s+link|commission|material\s+connection|in\s+partnership\s+with|advertisement)\b/i;

const POLITICAL_RE =
  /\b(?:election|ballot|referendum|political\s+(?:party|candidate)|abortion|gun\s+control|pro-life|pro-choice|immigration\s+(?:reform|policy|ban)|vote\s+(?:yes|no)|vote\s+for\s+(?:the\s+)?(?:\w+\s+)?(?:party|candidate|senator|mp)|climate\s+(?:strike|protest))\b/i;

// ---- rules ----------------------------------------------------------------------------------------------

const RULES: Record<CheckRuleId, Rule> = {
  invalid_segment(ctx) {
    const out: CheckFinding[] = [];
    if (ctx.segments.length === 0) {
      out.push({
        rule: 'invalid_segment',
        severity: 'block',
        segment: -1,
        excerpt: '',
        detail: 'The asset has no segments to check.',
      });
    }
    ctx.segments.forEach((segment, index) => {
      const bad =
        !SEGMENT_KINDS.includes(segment.kind) ||
        typeof segment.text !== 'string' ||
        !segment.text.trim() ||
        segment.text.length > MAX_SEGMENT_CHARS;
      if (bad) {
        out.push({
          rule: 'invalid_segment',
          severity: 'block',
          segment: index,
          excerpt: String(segment.text ?? '').slice(0, 60),
          detail: 'A segment needs a kind of fact, puffery, cta or disclosure, and text of 1 to 4000 characters.',
        });
      }
    });
    return out;
  },

  missing_source(ctx) {
    return each(ctx, ['fact'], (segment, index) =>
      ctx.sources[index].type === 'missing'
        ? [
            {
              rule: 'missing_source',
              severity: 'block',
              segment: index,
              excerpt: excerpt(segment.text, 0, segment.text.length),
              detail: 'A fact needs a source_id.',
            },
          ]
        : [],
    );
  },

  unknown_source(ctx) {
    return each(ctx, ['fact'], (segment, index) =>
      ctx.sources[index].type === 'unknown'
        ? [
            {
              rule: 'unknown_source',
              severity: 'block',
              segment: index,
              excerpt: excerpt(segment.text, 0, segment.text.length),
              detail: `The source_id "${String(segment.source_id).slice(0, 40)}" is not an approved claim or a known evidence id.`,
            },
          ]
        : [],
    );
  },

  expired_claim(ctx) {
    return each(ctx, ['fact'], (segment, index) => {
      const source = ctx.sources[index];
      return source.type === 'expired'
        ? [
            {
              rule: 'expired_claim',
              severity: 'block',
              segment: index,
              excerpt: excerpt(segment.text, 0, segment.text.length),
              detail: `The approved claim ${source.claim.id} expired on ${source.claim.expiresAt}. Renew it or remove the fact.`,
            },
          ]
        : [];
    });
  },

  invented_number(ctx) {
    const now = ctx.input.now ?? Date.now();
    const approved = new Set<number>();
    for (const claim of ctx.input.kit.approvedClaims) {
      if (!claimIsExpired(claim, now)) for (const n of numbersIn(claim.text)) approved.add(n);
    }
    return each(ctx, SEGMENT_KINDS, (segment, index) => {
      let allowed = approved;
      if (segment.kind === 'fact') {
        const source = ctx.sources[index];
        if (source.type !== 'claim' && source.type !== 'evidence') return [];
        allowed = numbersIn(source.text);
      }
      const plain = segment.text.replace(/(\d),(?=\d{3}\b)/g, '$1');
      return findNumbers(segment.text)
        .filter((hit) => !allowed.has(hit.value))
        .map((hit) => ({
          rule: 'invented_number' as const,
          severity: 'block' as const,
          segment: index,
          excerpt: excerpt(plain, hit.start, hit.end),
          detail:
            segment.kind === 'fact'
              ? `The number ${hit.raw} is not in the source.`
              : `The number ${hit.raw} is not in an approved claim. Numbers outside a sourced fact need an approved claim.`,
        }));
    });
  },

  unsupported_fact(ctx) {
    return each(ctx, ['fact'], (segment, index) => {
      const source = ctx.sources[index];
      if (source.type !== 'claim' && source.type !== 'evidence') return [];
      const words = contentStems(segment.text);
      if (words.length === 0) return [];
      const known = new Set(contentStems(source.text));
      const found = words.filter((w) => known.has(w)).length;
      if (found / words.length >= MIN_SUPPORT) return [];
      return [
        {
          rule: 'unsupported_fact' as const,
          severity: 'block' as const,
          segment: index,
          excerpt: excerpt(segment.text, 0, segment.text.length),
          detail: `The cited source does not say this. Only ${found} of ${words.length} key words appear in it.`,
        },
      ];
    });
  },

  unsupported_credential(ctx) {
    return each(ctx, ['fact'], (segment, index) => {
      const source = ctx.sources[index];
      if (source.type !== 'evidence') return [];
      const match = segment.text.match(CREDENTIAL_RE);
      if (!match) return [];
      return [
        {
          rule: 'unsupported_credential' as const,
          severity: 'block' as const,
          segment: index,
          excerpt: excerpt(segment.text, match.index ?? 0, (match.index ?? 0) + match[0].length),
          detail: `A credential, licence, certification or award ("${match[0]}") needs an approved claim, not scraped evidence.`,
        },
      ];
    });
  },

  superlative(ctx) {
    return each(ctx, COPY_KINDS, (segment, index) => {
      const source = ctx.sources[index];
      const text = withoutVerbatimQuote(segment, source);
      const claimText = source.type === 'claim' ? source.claim.text.toLowerCase() : '';
      const out: CheckFinding[] = [];
      for (const re of SUPERLATIVE_RES) {
        for (const match of matchAll(re, text)) {
          const phrase = match[0].trim().toLowerCase();
          if (claimText && claimText.includes(phrase)) continue;
          out.push({
            rule: 'superlative',
            severity: 'block',
            segment: index,
            excerpt: excerpt(text, match.index ?? 0, (match.index ?? 0) + match[0].length),
            detail: `"${match[0].trim()}" needs an approved claim that says it.`,
          });
        }
      }
      return out;
    });
  },

  competitor_comparison(ctx) {
    const names = (ctx.input.competitors ?? []).map((n) => n.trim()).filter((n) => n.length >= 2);
    if (names.length === 0) return [];
    return each(ctx, COPY_KINDS, (segment, index) => {
      const source = ctx.sources[index];
      if (source.type === 'claim' && names.some((n) => wholeWordRe(n).test(source.claim.text))) return [];
      if (!COMPARISON_RES.some((re) => re.test(segment.text))) return [];
      const named = names.find((n) => wholeWordRe(n).test(segment.text));
      if (!named) return [];
      return [
        {
          rule: 'competitor_comparison',
          severity: 'block',
          segment: index,
          excerpt: excerpt(segment.text, 0, segment.text.length),
          detail: `A comparison that names ${named} needs an approved claim.`,
        },
      ];
    });
  },

  health_claim(ctx) {
    return each(ctx, COPY_KINDS, (segment, index) => {
      const phrases = [...findHealthClaimPhrases(segment.text)];
      for (const re of OWN_HEALTH_RES) for (const match of matchAll(re, segment.text)) phrases.push(match[0]);
      return phrases.map((phrase) => {
        const at = Math.max(0, segment.text.toLowerCase().indexOf(phrase.toLowerCase()));
        return {
          rule: 'health_claim' as const,
          severity: 'block' as const,
          segment: index,
          excerpt: excerpt(segment.text, at, at + phrase.length),
          detail: `"${phrase}" is a health claim. Regulated advertising rules (for example the TGA code in Australia) apply. Remove it.`,
        };
      });
    });
  },

  testimonial_unsourced(ctx) {
    return each(ctx, COPY_KINDS, (segment, index) => {
      if (FABRICATED_REVIEW_RE.test(segment.text)) return [];
      if (!TESTIMONIAL_RES.some((re) => re.test(segment.text))) return [];
      const source = ctx.sources[index];
      if (source.type === 'claim' || source.type === 'evidence') return [];
      return [
        {
          rule: 'testimonial_unsourced',
          severity: 'block',
          segment: index,
          excerpt: excerpt(segment.text, 0, segment.text.length),
          detail: 'A testimonial or review needs a source that holds the real review.',
        },
      ];
    });
  },

  fabricated_review(ctx) {
    return each(ctx, COPY_KINDS, (segment, index) => {
      const labelled = FABRICATED_REVIEW_RE.test(segment.text);
      const source = ctx.sources[index];
      let quoteNotInSource = false;
      if (!labelled && (source.type === 'claim' || source.type === 'evidence')) {
        const quote = segment.text.match(/["\u201c]([^"\u201d]{12,})["\u201d]/);
        if (quote && TESTIMONIAL_RES.some((re) => re.test(segment.text))) {
          const norm = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').trim();
          quoteNotInSource = !norm(source.text).includes(norm(quote[1]));
        }
      }
      if (!labelled && !quoteNotInSource) return [];
      return [
        {
          rule: 'fabricated_review',
          severity: 'block',
          segment: index,
          excerpt: excerpt(segment.text, 0, segment.text.length),
          detail: labelled
            ? 'A review or testimonial made up or written by a model is not allowed.'
            : 'The quoted review does not appear word for word in its source.',
        },
      ];
    });
  },

  undisclosed_connection(ctx) {
    const disclosed = ctx.segments.some((s) => s.kind === 'disclosure' && DISCLOSURE_RE.test(s.text));
    if (disclosed) return [];
    return each(ctx, NON_DISCLOSURE, (segment, index) => {
      const hit = CONNECTION_RES.map((re) => matchAll(re, segment.text)[0]).find(Boolean);
      return hit
        ? [
            {
              rule: 'undisclosed_connection' as const,
              severity: 'block' as const,
              segment: index,
              excerpt: excerpt(segment.text, hit.index ?? 0, (hit.index ?? 0) + hit[0].length),
              detail: 'The copy shows a paid or free link with a brand but has no disclosure segment.',
            },
          ]
        : [];
    });
  },

  political_content(ctx) {
    return each(ctx, SEGMENT_KINDS, (segment, index) => {
      const match = segment.text.match(POLITICAL_RE);
      return match
        ? [
            {
              rule: 'political_content',
              severity: 'block',
              segment: index,
              excerpt: excerpt(segment.text, match.index ?? 0, (match.index ?? 0) + match[0].length),
              detail: 'Political and social-issue advertising is not supported. Remove it.',
            },
          ]
        : [];
    });
  },

  banned_word(ctx) {
    const words = ctx.input.kit.bannedWords.map((w) => w.trim()).filter(Boolean);
    return each(ctx, SEGMENT_KINDS, (segment, index) => {
      const out: CheckFinding[] = [];
      for (const word of words) {
        const match = segment.text.match(wholeWordRe(word));
        if (match) {
          out.push({
            rule: 'banned_word',
            severity: 'block',
            segment: index,
            excerpt: excerpt(segment.text, match.index ?? 0, (match.index ?? 0) + match[0].length),
            detail: `"${word}" is on the banned word list.`,
          });
        }
      }
      return out;
    });
  },

  banned_claim(ctx) {
    const claims = (ctx.input.bannedClaims ?? []).map((c) => c.trim()).filter((c) => c.length >= 3);
    return each(ctx, SEGMENT_KINDS, (segment, index) => {
      const out: CheckFinding[] = [];
      for (const claim of claims) {
        const at = segment.text.toLowerCase().indexOf(claim.toLowerCase());
        if (at >= 0) {
          out.push({
            rule: 'banned_claim',
            severity: 'block',
            segment: index,
            excerpt: excerpt(segment.text, at, at + claim.length),
            detail: `"${claim.slice(0, 60)}" is on the never-say list in Business DNA.`,
          });
        }
      }
      return out;
    });
  },

  email_missing_sender(ctx) {
    return ctx.input.kind === 'email' && !ctx.input.email?.senderName?.trim()
      ? [
          {
            rule: 'email_missing_sender',
            severity: 'block',
            segment: -1,
            excerpt: '',
            detail: 'An email needs the sender name.',
          },
        ]
      : [];
  },

  email_missing_unsubscribe(ctx) {
    return ctx.input.kind === 'email' && !/^(?:https?:\/\/|mailto:)\S+$/i.test(ctx.input.email?.unsubscribeUrl?.trim() ?? '')
      ? [
          {
            rule: 'email_missing_unsubscribe',
            severity: 'block',
            segment: -1,
            excerpt: '',
            detail: 'An email needs a working unsubscribe link.',
          },
        ]
      : [];
  },

  email_missing_postal(ctx) {
    return ctx.input.kind === 'email' && (ctx.input.email?.postalAddress?.trim().length ?? 0) < 8
      ? [
          {
            rule: 'email_missing_postal',
            severity: 'block',
            segment: -1,
            excerpt: '',
            detail: 'An email needs the sender postal address.',
          },
        ]
      : [];
  },

  regulated_topic(ctx) {
    const topics = ctx.input.kit.regulatedTopics.map((t) => t.trim()).filter(Boolean);
    return each(ctx, SEGMENT_KINDS, (segment, index) => {
      const out: CheckFinding[] = [];
      for (const topic of topics) {
        if (wholeWordRe(topic).test(segment.text)) {
          out.push({
            rule: 'regulated_topic',
            severity: 'review',
            segment: index,
            excerpt: excerpt(segment.text, 0, segment.text.length),
            detail: `This copy touches the regulated topic "${topic}". A person should read it before it goes out.`,
          });
        }
      }
      return out;
    });
  },
};

// ---- entry points ---------------------------------------------------------------------------------------

/** Same input with every text field folded, so a look-alike spelling meets the same rules as plain text. */
function foldInput(input: CheckInput): CheckInput {
  const list = (items?: string[]) => items?.map((item) => foldText(item));
  return {
    ...input,
    segments: Array.isArray(input.segments)
      ? input.segments.map((s) => ({ ...s, text: typeof s?.text === 'string' ? foldText(s.text) : (s?.text as string) }))
      : input.segments,
    kit: {
      approvedClaims: input.kit.approvedClaims.map((c) => ({ ...c, text: foldText(c.text) })),
      bannedWords: list(input.kit.bannedWords) ?? [],
      regulatedTopics: list(input.kit.regulatedTopics) ?? [],
    },
    bannedClaims: list(input.bannedClaims),
    competitors: list(input.competitors),
    evidence: input.evidence?.map((e) => ({ id: e.id, text: foldText(e.text) })),
  };
}

export function checkAsset(rawInput: CheckInput): CheckResult {
  const input = foldInput(rawInput);
  const segments = Array.isArray(input.segments) ? input.segments.slice(0, MAX_SEGMENTS) : [];
  const ctx: Ctx = {
    input,
    segments,
    sources: segments.map((segment) => resolveSource(segment, input)),
  };
  const off = new Set(input.disabledRules ?? []);
  const findings: CheckFinding[] = [];
  for (const id of CHECK_RULES) {
    if (!off.has(id)) findings.push(...RULES[id](ctx));
  }
  if (Array.isArray(input.segments) && input.segments.length > MAX_SEGMENTS && !off.has('invalid_segment')) {
    findings.push({
      rule: 'invalid_segment',
      severity: 'block',
      segment: -1,
      excerpt: '',
      detail: `An asset can hold ${MAX_SEGMENTS} segments at most.`,
    });
  }
  const kept = findings.filter((f) => !(f.segment >= 0 && segments[f.segment]?.trustedFor?.includes(f.rule)));
  return { status: statusOf(kept), findings: kept };
}

function statusOf(findings: CheckFinding[]): CheckStatus {
  if (findings.some((f) => f.severity === 'block')) return 'blocked';
  return findings.length > 0 ? 'needs_review' : 'pass';
}

/**
 * Interface for the advisory model judge (a later slice). A concern can move a pass to needs_review.
 * Nothing the judge says can clear a block or a review.
 */
export function applyAdvisoryVerdict(result: CheckResult, verdict: 'ok' | 'concern'): CheckResult {
  if (verdict === 'concern' && result.status === 'pass') return { ...result, status: 'needs_review' };
  return result;
}

/** Evidence text fenced as untrusted data, ready to hand to a model. */
export function wrapEvidenceForModel(evidence: EvidenceItem[]): string {
  return evidence
    .map((item) =>
      wrapUntrustedContent(`evidence_${item.id}`, item.text, {
        nonce: true,
        maxChars: 2000,
      }),
    )
    .join('');
}
