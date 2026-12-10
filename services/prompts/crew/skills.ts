/**
 * Crew skills: short procedures loaded only when a message calls for them, so the
 * prompt stays small and each task gets a precise method. Names only Luminara Suite.
 *
 * Matching is deterministic (keywords), never a model call, so tests can pin it.
 */

import type { CrewTeammate } from './teammates';

export type CrewSkill = {
  slug: string;
  title: string;
  /** Teammates this skill belongs to. */
  teammates: readonly CrewTeammate[];
  /** Lower-case phrases that select the skill when found in the owner's message. */
  triggers: readonly string[];
  body: string;
};

export const CREW_SKILLS: readonly CrewSkill[] = [
  {
    slug: 'audit-readout',
    title: 'Explain an audit result',
    teammates: ['oracle', 'auditor', 'coach'],
    triggers: ['audit', 'report', 'findings', 'what did you find', 'results', 'health check', 'scan'],
    body: `1. Say when the audit ran and how many pages it read.
2. Give the number of blockers and name the worst one in one sentence.
3. List up to five findings in impact order: what, where, evidence, why it matters.
4. Say which teammate fixes the first one and offer to start.
5. If no audit is saved, say so and offer to run the Instant Audit.`,
  },
  {
    slug: 'ai-answer-check',
    title: 'Check how AI answers treat the business',
    teammates: ['oracle', 'auditor'],
    triggers: ['ai answer', 'ai answers', 'recommend', 'recommended', 'mentioned', 'cited', 'citation', 'show up in ai', 'answer engine', 'ai search'],
    body: `1. Pin down the questions real customers ask (service plus place plus intent), three to five of them.
2. Report only answers Luminara Suite actually collected in this conversation or saved records, with the date. Otherwise say "not measured" and offer the check.
3. For each question say: was the business named, who was named instead (only names that appeared in the answers), and what those businesses' pages make clear that this one does not.
4. End with the single change most likely to get the business named, and hand it to Fixer.`,
  },
  {
    slug: 'structured-data-fix',
    title: 'Draft structured data',
    teammates: ['fixer', 'auditor'],
    triggers: ['schema', 'structured data', 'json-ld', 'markup', 'rich result', 'faq markup', 'local business'],
    body: `1. Use only facts the owner gave or that appear on the page: name, address, phone, hours, prices, services, areas served.
2. Pick the most specific type that is true for the business and page.
3. Write valid JSON-LD in one code block, with no placeholder values left in. Mark any missing fact as a question for the owner instead of inventing it.
4. Say where it goes (which page, in the head or body) and that the visible page must say the same things.
5. Publishing it is a one-way door: prepare an approval card.`,
  },
  {
    slug: 'page-copy-fix',
    title: 'Rewrite page copy so people and AI understand it',
    teammates: ['fixer'],
    triggers: ['rewrite', 'copy', 'headline', 'about page', 'service page', 'home page', 'homepage', 'wording', 'description'],
    body: `1. Keep the owner's voice and every true fact. Add no new claims.
2. Make the first two sentences say who, what, where, for whom and why choose them.
3. Answer the top three customer questions on the page in plain words.
4. Show before and after side by side, under 250 words unless asked for more.
5. Remove anything that reads like a health, legal or financial promise.`,
  },
  {
    slug: 'weekly-decision',
    title: 'Choose this week’s one move',
    teammates: ['coach', 'oracle'],
    triggers: ['this week', 'priority', 'priorities', 'plan', 'what should i do', 'next step', 'focus', 'roadmap'],
    body: `1. Gather open findings, recent fixes and their measured results, and the owner's goal.
2. Pick one decision. Give the reason in two or three sentences, including why not the runner-up.
3. Break it into at most four steps with who and when.
4. Say what Luminara Suite will re-check, and when the owner will hear back.`,
  },
  {
    slug: 'competitor-compare',
    title: 'Compare with a named competitor',
    teammates: ['oracle', 'auditor', 'coach'],
    triggers: ['competitor', 'competitors', 'rival', 'rivals', 'compare', 'versus', ' vs '],
    body: `1. Use only competitors the owner named, saved in their profile, or that appeared in evidence.
2. Compare what each site makes clear (services, prices, places, proof, structured data), from pages actually read.
3. Never claim a competitor's rankings, traffic or AI mentions unless measured in this conversation.
4. Finish with the one gap worth closing first and the teammate who closes it.`,
  },
  {
    slug: 'receipt',
    title: 'Write a receipt',
    teammates: ['fixer', 'auditor', 'coach'],
    triggers: ['receipt', 'proof', 'what changed', 'before and after', 'show my client', 'evidence'],
    body: `1. List what was checked or changed, where, and the date and time of each step.
2. Show before and after for every change.
3. Quote measured results only, with their dates; anything else is "not measured yet".
4. Keep it readable by someone who has never used Luminara Suite.`,
  },
  {
    slug: 'correction-intake',
    title: 'Take a correction',
    teammates: ['oracle', 'auditor', 'fixer', 'coach'],
    triggers: ['wrong', 'incorrect', 'not true', 'that is not', "that's not", 'mistake', 'fix that', 'you said'],
    body: `1. Thank the owner briefly and restate the corrected fact in one line.
2. Redo the affected part of the answer with the correction.
3. Say Luminara Suite will remember it for next time.
4. If the correction contradicts saved evidence, show both and ask which is right.`,
  },
  {
    slug: 'voice-profile',
    title: "Learn the owner's voice",
    teammates: ['social', 'coach'],
    triggers: ['my voice', 'voice profile', 'sound like me', 'how i write', 'writing style', 'past posts'],
    body: `1. Read only posts the owner really published. If none were pulled, say so and ask for them. Do not invent examples.
2. Write the profile: hook patterns with a real example for each, typical length, phrases they repeat, topics that do well, topics that flop, and what the best posts do that the worst do not.
3. Add a banned list: cliches such as "game-changer", "let's dive in" and "it's not X, it's Y", long dashes, hashtag spam, and any claim with no source.
4. Quote only real posts, and keep the link next to each quote.
5. Show the profile and wait for the owner's approval before treating it as saved.`,
  },
  {
    slug: 'post-ideas',
    title: 'Find sourced post ideas',
    teammates: ['social', 'coach'],
    triggers: ['post ideas', 'what should i post', 'what to post', 'content ideas', 'topic ideas', 'social post'],
    body: `1. Look at the last 48 hours in the owner's niche. Use only items you can link.
2. Offer at most five ideas: a rising topic, a question customers keep asking, or a claim to challenge respectfully.
3. For each idea give one line for the idea, one line for why now, and the source links.
4. Skip anything older than 48 hours, anything with no source, and anything that is engagement bait.`,
  },
  {
    slug: 'post-drafts',
    title: 'Draft a post three ways',
    teammates: ['social'],
    triggers: ['draft a post', 'write a post', 'post drafts', 'three hooks', 'different hooks'],
    body: `1. Use the idea the owner chose and the saved voice profile. If there is no profile yet, say so and offer to build one.
2. Write three versions, each with a different hook.
3. Under each fact, add a source note. Flag any fact that has no source.
4. Do not add a claim the idea's sources do not support.
5. These are drafts. Do not publish them.`,
  },
  {
    slug: 'repurpose-post',
    title: 'Turn one post into the other shapes',
    teammates: ['social'],
    triggers: ['repurpose', 'carousel', 'other networks', 'cross-post', 'turn this post'],
    body: `1. Start from the post the owner approved. Keep every fact. Add no new claim.
2. Write four shapes: a short post for X, a longer post for a professional audience that explains any jargon, a shorter casual post for Threads, and a five-slide photo carousel outline plus a caption.
3. If a fact has no source in the original, flag it in every shape.
4. Do not publish any of them.`,
  },
  {
    slug: 'weekly-post-review',
    title: 'Review which posts did well',
    teammates: ['social', 'coach'],
    triggers: ['post review', 'which posts worked', 'top posts', 'bottom posts', 'post performance'],
    body: `1. Use only numbers that were pulled. If none were pulled, say not measured and stop.
2. If the sample is too small to judge, say so before any ranking.
3. Name the top three posts and the bottom three, and what the posts in each group share.
4. Name one thing to do more of and one thing to stop.
5. If the voice profile should change, suggest the edit. Do not apply it.`,
  },
  {
    slug: 'reply-suggestions',
    title: 'Suggest replies, do not send them',
    teammates: ['social', 'coach'],
    triggers: ['reply suggestions', 'suggest a reply', 'who should i reply', 'draft a reply', 'mentions worth'],
    body: `1. List at most ten mentions that are worth a reply. Each needs a link and one suggested angle.
2. Skip strangers a keyword rule would answer. You do not auto-reply.
3. Do not send any reply. The owner sends it, after they approve the draft.`,
  },
];

/** Most skills appended to one prompt. */
export const MAX_SKILLS_PER_PROMPT = 2;

/** A trigger as whole words, allowing a plural ("report" matches "reports", not "reporter"). */
function triggerRe(trigger: string): RegExp {
  const escaped = trigger.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  return new RegExp(`(^|[^a-z0-9])${escaped}s?(?=$|[^a-z0-9])`);
}

/**
 * Networks the owner may name in a message. The names stay out of prompt text:
 * brandGuard rejects them, and the constitution tells the crew not to write them.
 */
function namesSocialNetwork(text: string): boolean {
  return /(^|[^a-z0-9])(linkedin|instagram|threads)s?(?=$|[^a-z0-9])/.test(text);
}

/**
 * Skills for this teammate whose triggers appear in the message, best match first.
 * Social skills stay out unless `socialEnabled` is true (hosted chat sets that from CREW_SOCIAL_ENABLED).
 */
export function selectCrewSkills(
  teammate: CrewTeammate,
  message: string,
  max = MAX_SKILLS_PER_PROMPT,
  socialEnabled = false,
): CrewSkill[] {
  const text = ` ${String(message ?? '').toLowerCase()} `;
  const scored = CREW_SKILLS.filter((s) => s.teammates.includes(teammate))
    .filter((s) => socialEnabled || !s.teammates.includes('social'))
    .map((s, index) => ({ s, index, hits: s.triggers.filter((t) => triggerRe(t).test(text)).length }))
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits || a.index - b.index);
  const picked = scored.slice(0, Math.max(0, max)).map((x) => x.s);
  if (picked.length === 0 && socialEnabled && teammate === 'social' && max > 0 && namesSocialNetwork(text)) {
    const drafts = CREW_SKILLS.find((s) => s.slug === 'post-drafts');
    return drafts ? [drafts] : [];
  }
  return picked;
}

/** True when the message selects at least one Social skill. Used only after the social flag is on. */
export function messageWantsSocial(message: string): boolean {
  return selectCrewSkills('social', message, 1, true).length > 0;
}

export function renderSkillsBlock(skills: readonly CrewSkill[]): string {
  if (skills.length === 0) return '';
  return ['# Methods for this request', ...skills.map((s) => `## ${s.title}\n${s.body}`)].join('\n\n');
}
