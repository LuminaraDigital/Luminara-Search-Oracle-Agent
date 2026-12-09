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
];

/** Most skills appended to one prompt. */
export const MAX_SKILLS_PER_PROMPT = 2;

/** A trigger as whole words, allowing a plural ("report" matches "reports", not "reporter"). */
function triggerRe(trigger: string): RegExp {
  const escaped = trigger.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  return new RegExp(`(^|[^a-z0-9])${escaped}s?(?=$|[^a-z0-9])`);
}

/** Skills for this teammate whose triggers appear in the message, best match first. */
export function selectCrewSkills(teammate: CrewTeammate, message: string, max = MAX_SKILLS_PER_PROMPT): CrewSkill[] {
  const text = ` ${String(message ?? '').toLowerCase()} `;
  const scored = CREW_SKILLS.filter((s) => s.teammates.includes(teammate))
    .map((s, index) => ({ s, index, hits: s.triggers.filter((t) => triggerRe(t).test(text)).length }))
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits || a.index - b.index);
  return scored.slice(0, Math.max(0, max)).map((x) => x.s);
}

export function renderSkillsBlock(skills: readonly CrewSkill[]): string {
  if (skills.length === 0) return '';
  return ['# Methods for this request', ...skills.map((s) => `## ${s.title}\n${s.body}`)].join('\n\n');
}
