/**
 * Brand guard for Luminara Suite prompt text.
 *
 * Every prompt the crew runs on, and every learned playbook line that can join it,
 * names only Luminara Suite. This scan finds names of other companies, apps, AI
 * products and model families so a test, the prompt assembler and the self-improvement
 * gate can refuse text that carries one.
 *
 * It scans prompt text written by Luminara. It is not applied to what a person types or
 * to tool results. The Oracle's output monitor uses `replyMode` to flag a reply that
 * names a company the owner and the evidence did not name.
 */

/** AI companies, assistants, model families and AI tools. Replies are checked for these. */
export const AI_BRAND_TERMS: readonly string[] = [
  'anthropic', 'claude', 'sonnet', 'opus', 'haiku', 'openai', 'chatgpt', 'gpt', 'codex', 'sora', 'dall-e',
  'xai', 'x.ai', 'grok', 'gemini', 'gemma', 'bard', 'deepmind', 'llama', 'muse', 'mistral', 'mixtral',
  'deepseek', 'qwen', 'kimi', 'moonshot', 'ernie', 'alibaba', 'baidu', 'groq', 'perplexity', 'copilot',
  'cohere', 'hugging face', 'huggingface', 'nous research', 'hermes', 'cursor', 'antigravity',
  'windsurf', 'replit', 'midjourney', 'jasper', 'typesafe', 'openrouter', 'cerebras', 'fireworks',
  'together ai', 'manus', 'rakazo', 'codync', 'openmausbot', 'oai-search', 'ccbot',
];

/** Lower-case names that must not appear in Luminara Suite prompt text. */
export const FOREIGN_BRAND_TERMS: readonly string[] = [
  ...AI_BRAND_TERMS,
  // Search engines, apps, platforms and other companies
  'google', 'alphabet', 'meta', 'microsoft', 'bing', 'yahoo', 'duckduckgo', 'yandex',
  'telegram', 'whatsapp', 'slack', 'teams', 'discord', 'apple', 'iphone', 'android', 'amazon',
  'windows', 'macos', 'linux', 'facebook', 'instagram', 'tiktok', 'youtube', 'linkedin', 'reddit',
  'twitter', 'wikipedia', 'yelp', 'tripadvisor', 'trustpilot', 'shopify', 'wordpress', 'wix',
  'squarespace', 'webflow', 'hubspot', 'salesforce', 'zapier', 'notion', 'canva', 'stripe', 'paypal',
  'semrush', 'ahrefs', 'moz', 'yoast', 'cloudflare', 'github', 'firebase', 'schema.org',
];

/** Words that contain a banned term but are ordinary English or Luminara's own words. */
const ALLOWED_WORDS: readonly string[] = ['metadata', 'metaphor', 'meta description', 'meta tag', 'meta tags', 'teams up'];

/**
 * Terms that are also everyday words ("sales teams", "the notion that", "an apple orchard").
 * Prompt text Luminara writes avoids them entirely; a model's reply to an owner may use
 * them as ordinary words, so reply checks skip them.
 */
export const AMBIGUOUS_BRAND_TERMS: readonly string[] = [
  'alphabet', 'amazon', 'apple', 'bard', 'codex', 'cursor', 'ernie', 'fireworks', 'haiku', 'hermes',
  'jasper', 'kimi', 'manus', 'meta', 'moonshot', 'moz', 'muse', 'notion', 'opus', 'sonnet', 'sora',
  'teams', 'windows', 'windsurf',
];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** AI model names commonly written with an attached version suffix (GPT4o, Llama3, Qwen2.5, DeepSeekV3). */
const VERSIONED_MODEL_TERMS = new Set([
  'claude', 'sonnet', 'opus', 'haiku', 'chatgpt', 'gpt', 'sora', 'gemini', 'gemma', 'llama',
  'mistral', 'mixtral', 'deepseek', 'qwen', 'grok', 'ernie', 'kimi',
]);

/** A term, optionally followed by a model version or "bot" and a plural, so GPT4o and GPTBot match. */
const TERM_RES: Array<{ term: string; re: RegExp }> = FOREIGN_BRAND_TERMS.map((term) => {
  const suffix = VERSIONED_MODEL_TERMS.has(term) ? '(?:v?\\d+[a-z0-9.]*|(?:-?bot)?s?)' : '(?:-?bot)?s?';
  return {
    term,
    re: new RegExp(`(^|[^a-z0-9])${escapeRe(term)}${suffix}(?=$|[^a-z0-9])`, 'i'),
  };
});

/** The terms `replyMode` checks: AI names that are not also everyday words. */
const REPLY_TERM_RES = TERM_RES.filter(
  ({ term }) => AI_BRAND_TERMS.includes(term) && !AMBIGUOUS_BRAND_TERMS.includes(term),
);

/** Spaced or hyphenated spellings of joined names ("Open AI", "Chat-GPT"). */
const SPACED_FORMS: ReadonlyArray<{ term: string; re: RegExp }> = [
  { term: 'openai', re: /(^|[^a-z0-9])open[\s_-]+ai(?=$|[^a-z0-9])/i },
  { term: 'chatgpt', re: /(^|[^a-z0-9])chat[\s_-]+gpt/i },
  { term: 'deepseek', re: /(^|[^a-z0-9])deep[\s_-]+seek(?=$|[^a-z0-9])/i },
  { term: 'openrouter', re: /(^|[^a-z0-9])open[\s_-]+router(?=$|[^a-z0-9])/i },
  { term: 'deepmind', re: /(^|[^a-z0-9])deep[\s_-]+mind(?=$|[^a-z0-9])/i },
];

/** Common look-alike letters (Cyrillic and Greek) mapped to the Latin letter they imitate. */
const CONFUSABLES: Record<string, string> = {
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x', 'і': 'i', 'ј': 'j', 'к': 'k',
  'м': 'm', 'т': 't', 'в': 'b', 'н': 'h', 'ο': 'o', 'α': 'a', 'ε': 'e', 'ρ': 'p', 'κ': 'k', 'ν': 'v',
  'τ': 't', 'ι': 'i', 'μ': 'm', 'χ': 'x',
};

/** Lower-case, strip accents, fold look-alikes, and drop zero-width characters, so disguised names still match. */
export function normalizeForBrandScan(text: string): string {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '')
    .toLowerCase()
    .replace(/[\u0400-\u04FF\u0370-\u03FF]/g, (ch) => CONFUSABLES[ch] ?? ch);
}

/**
 * Names of other companies or products found in text, lower-case, de-duplicated.
 * `replyMode` checks only AI companies, assistants and models, and skips the terms that
 * are also everyday words: a reply about the owner's own market may need to name a search
 * engine or a platform the owner uses.
 */
export function findForeignBrands(text: string, opts: { replyMode?: boolean } = {}): string[] {
  let hay = ` ${normalizeForBrandScan(text)} `;
  for (const ok of ALLOWED_WORDS) hay = hay.split(ok).join(' ');
  const hits = new Set<string>();
  for (const { term, re } of opts.replyMode ? REPLY_TERM_RES : TERM_RES) {
    if (re.test(hay)) hits.add(term);
  }
  for (const { term, re } of SPACED_FORMS) if (re.test(hay)) hits.add(term);
  return [...hits].sort();
}

/** True when the text names no company or product other than Luminara Suite. */
export function isLuminaraOnly(text: string): boolean {
  return findForeignBrands(text).length === 0;
}
