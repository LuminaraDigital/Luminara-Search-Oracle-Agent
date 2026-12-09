/**
 * Platform format rules as data (Track MK-2). One row per channel: how long a draft may be, how long its
 * hook may run, what shape it takes, how many hashtags it carries and how links behave.
 *
 * Written by us from what each platform publishes in its own help pages and creator guidance, rounded to
 * the conservative side, and reviewed by hand. Platforms change these limits, so `checkedOn` says when the
 * row was last compared with the platform's own page. The drafting prompt is built from this table and
 * `checkFormat` enforces it, so the two cannot drift apart.
 *
 * Pure functions, no network. Length counts characters of the text the owner would paste.
 */
import type { AssetKind } from './checkAsset';

export type SocialChannel = 'linkedin' | 'facebook' | 'instagram' | 'x' | 'threads';
export type VideoChannel = 'tiktok' | 'reels' | 'shorts';
export type DraftChannel = SocialChannel | VideoChannel | 'email' | 'gbp' | 'faq';

export const SOCIAL_CHANNELS: readonly SocialChannel[] = ['linkedin', 'facebook', 'instagram', 'x', 'threads'];
export const VIDEO_CHANNELS: readonly VideoChannel[] = ['tiktok', 'reels', 'shorts'];

export type LinkHandling = 'clickable' | 'not_clickable' | 'button_only' | 'counted_fixed';

export interface FormatRule {
  channel: DraftChannel;
  label: string;
  /** Longest paste-ready text, in characters. */
  maxChars: number;
  /** The first line carries the hook. It must be no longer than this, because the rest sits behind "see more" or is cut. */
  maxHookChars: number;
  /** Plain words for the prompt: the shape the draft takes, in order. */
  structure: string[];
  minHashtags: number;
  maxHashtags: number;
  links: LinkHandling;
  /** Most links the text may carry. */
  maxLinks: number;
  /** Plain-words note for the owner and the prompt. */
  linkNote: string;
  /** Video only: spoken words the script may hold, and scenes. */
  maxSpokenWords?: number;
  minScenes?: number;
  maxScenes?: number;
  /** FAQ only: number of question and answer pairs, and the longest answer. */
  minPairs?: number;
  maxPairs?: number;
  maxAnswerChars?: number;
  /** Email only: subject and preview lengths. */
  maxSubjectChars?: number;
  maxPreviewChars?: number;
  checkedOn: string;
}

const CHECKED = '2026-12-09';

export const FORMAT_RULES: Record<DraftChannel, FormatRule> = {
  linkedin: {
    channel: 'linkedin', label: 'LinkedIn post', maxChars: 3000, maxHookChars: 140,
    structure: ['hook line', 'two to four short value paragraphs', 'one call to action'],
    minHashtags: 0, maxHashtags: 5, links: 'clickable', maxLinks: 1,
    linkNote: 'One link at most. Posts with a link tend to travel less, so make the post stand on its own.',
    checkedOn: CHECKED,
  },
  facebook: {
    channel: 'facebook', label: 'Facebook post', maxChars: 1000, maxHookChars: 120,
    structure: ['hook line', 'one or two short value paragraphs', 'one call to action'],
    minHashtags: 0, maxHashtags: 3, links: 'clickable', maxLinks: 1,
    linkNote: 'One link at most.',
    checkedOn: CHECKED,
  },
  instagram: {
    channel: 'instagram', label: 'Instagram caption', maxChars: 2200, maxHookChars: 125,
    structure: ['hook line', 'short value paragraph', 'one call to action', 'hashtags last'],
    minHashtags: 0, maxHashtags: 5, links: 'not_clickable', maxLinks: 0,
    linkNote: 'Links in a caption are not clickable. Point to the link in the profile instead of pasting one.',
    checkedOn: CHECKED,
  },
  x: {
    channel: 'x', label: 'X post', maxChars: 280, maxHookChars: 100,
    structure: ['one sharp line that is the hook', 'one short supporting line', 'call to action only if there is room'],
    minHashtags: 0, maxHashtags: 2, links: 'counted_fixed', maxLinks: 1,
    linkNote: 'A link counts as a fixed 23 characters whatever its length. One link at most.',
    checkedOn: CHECKED,
  },
  threads: {
    channel: 'threads', label: 'Threads post', maxChars: 500, maxHookChars: 120,
    structure: ['hook line', 'one short supporting paragraph', 'one question or call to action'],
    minHashtags: 0, maxHashtags: 1, links: 'clickable', maxLinks: 1,
    linkNote: 'One link at most. A post carries one topic tag, not a stack.',
    checkedOn: CHECKED,
  },
  gbp: {
    channel: 'gbp', label: 'Business profile update', maxChars: 1500, maxHookChars: 160,
    structure: ['what is new or on offer in the first sentence', 'one or two short detail sentences', 'one call to action'],
    minHashtags: 0, maxHashtags: 0, links: 'button_only', maxLinks: 0,
    linkNote: 'Put no link and no phone number in the text. The profile update has a button for the link.',
    checkedOn: CHECKED,
  },
  email: {
    channel: 'email', label: 'Email', maxChars: 3000, maxHookChars: 90,
    structure: ['subject', 'preview line', 'opening line that is the hook', 'short body', 'one call to action'],
    minHashtags: 0, maxHashtags: 0, links: 'clickable', maxLinks: 3,
    linkNote: 'Up to three links. The unsubscribe link and postal address are added for you from the sender details.',
    maxSubjectChars: 60, maxPreviewChars: 100,
    checkedOn: CHECKED,
  },
  faq: {
    channel: 'faq', label: 'FAQ block', maxChars: 4000, maxHookChars: 140,
    structure: ['a question a customer really asks', 'a direct answer in the first sentence', 'repeat for each question'],
    minHashtags: 0, maxHashtags: 0, links: 'clickable', maxLinks: 2,
    linkNote: 'Answers stand on their own. Up to two links in the whole block.',
    minPairs: 3, maxPairs: 8, maxAnswerChars: 600,
    checkedOn: CHECKED,
  },
  tiktok: videoRule('tiktok', 'TikTok script', 2200),
  reels: videoRule('reels', 'Reels script', 2200),
  shorts: videoRule('shorts', 'Shorts script', 100),
};

function videoRule(channel: VideoChannel, label: string, captionChars: number): FormatRule {
  return {
    channel, label, maxChars: 2500, maxHookChars: 90,
    structure: ['hook in the first three seconds', 'scene by scene script', 'shot list', 'on-screen text', 'call to action'],
    minHashtags: 0, maxHashtags: channel === 'shorts' ? 3 : 5, links: 'not_clickable', maxLinks: 0,
    linkNote: `Say where to go in the call to action. No pasted links. Caption limit about ${captionChars} characters.`,
    maxSpokenWords: 150, minScenes: 3, maxScenes: 8,
    checkedOn: CHECKED,
  };
}

/** Channel to use when the request names none, per kind. A social post and a video script must name one. */
export function channelFor(kind: AssetKind, requested: unknown): DraftChannel | null {
  const value = typeof requested === 'string' ? requested.trim().toLowerCase() : '';
  if (kind === 'social_post') return (SOCIAL_CHANNELS as readonly string[]).includes(value) ? (value as SocialChannel) : null;
  if (kind === 'video_script') return (VIDEO_CHANNELS as readonly string[]).includes(value) ? (value as VideoChannel) : null;
  if (kind === 'email') return 'email';
  if (kind === 'gbp_post') return 'gbp';
  if (kind === 'faq_block') return 'faq';
  return null;
}

export interface FormatSegment {
  kind: string;
  text: string;
  /** Which part of the asset the segment fills: hook, body, cta, subject, preview, question, answer, scene, shot, on_screen, hashtags. */
  part?: string;
}

export type FormatRuleId = 'format_length' | 'format_hook' | 'format_hashtags' | 'format_links' | 'format_structure';

export interface FormatFinding {
  rule: FormatRuleId;
  severity: 'block' | 'review';
  detail: string;
}

const URL_RE = /\bhttps?:\/\/\S+|\bwww\.\S+/gi;
const HASHTAG_RE = /(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_]{1,60}/gu;
const PHONE_RE = /(?<![\p{N}])\+?\d[\d\s().-]{7,}\d(?![\p{N}])/gu;

function hasPhoneNumber(text: string): boolean {
  return (text.match(PHONE_RE) ?? []).some((hit) => hit.replace(/\D/g, '').length >= 8 && !/^\d{4}-\d{2}-\d{2}$/.test(hit.trim()));
}

export function countHashtags(text: string): number {
  return (text.match(HASHTAG_RE) ?? []).length;
}

export function countLinks(text: string): number {
  return (text.match(URL_RE) ?? []).length;
}

function words(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Length of the pasted text for one channel. A link on X counts as a fixed 23, whatever its length.
 */
function effectiveLength(rule: FormatRule, text: string): number {
  if (rule.links !== 'counted_fixed') return text.length;
  const links = text.match(URL_RE) ?? [];
  return links.reduce((len, link) => len - link.length + 23, text.length);
}

const byPart = (segments: FormatSegment[], part: string) => segments.filter((s) => s.part === part);

/**
 * Deterministic format check. `text` is the assembled, paste-ready body. A hit on a hard platform limit is a block;
 * a missed structure or an over-long hook is a review, because the owner can fix it in a minute.
 */
export function checkFormat(input: { kind: AssetKind; channel: DraftChannel; segments: FormatSegment[]; text: string }): FormatFinding[] {
  const rule = FORMAT_RULES[input.channel];
  if (!rule) return [];
  const findings: FormatFinding[] = [];
  const { segments, text } = input;

  const length = effectiveLength(rule, text);
  if (length > rule.maxChars) {
    findings.push({ rule: 'format_length', severity: 'block', detail: `${rule.label} allows ${rule.maxChars} characters; this is ${length}.` });
  }

  const hook = byPart(segments, 'hook')[0] ?? segments.find((s) => s.kind !== 'disclosure');
  if (hook && input.kind !== 'faq_block' && hook.text.trim().length > rule.maxHookChars) {
    findings.push({ rule: 'format_hook', severity: 'review', detail: `The hook runs ${hook.text.trim().length} characters; keep it to ${rule.maxHookChars} so it shows before the cut.` });
  }

  const tags = countHashtags(text);
  if (tags > rule.maxHashtags) {
    findings.push({ rule: 'format_hashtags', severity: 'block', detail: `${rule.label} takes ${rule.maxHashtags} hashtag${rule.maxHashtags === 1 ? '' : 's'} at most; this has ${tags}.` });
  } else if (tags < rule.minHashtags) {
    findings.push({ rule: 'format_hashtags', severity: 'review', detail: `${rule.label} should carry at least ${rule.minHashtags} hashtag${rule.minHashtags === 1 ? '' : 's'}.` });
  }

  const links = countLinks(text);
  if (links > rule.maxLinks) {
    findings.push({ rule: 'format_links', severity: 'block', detail: rule.maxLinks === 0 ? rule.linkNote : `Too many links: ${links} found, ${rule.maxLinks} allowed.` });
  }
  if (rule.links === 'button_only' && hasPhoneNumber(text)) {
    findings.push({ rule: 'format_links', severity: 'block', detail: 'A phone number does not belong in the update text. Use the profile button.' });
  }

  if (input.kind === 'email') {
    const subject = byPart(segments, 'subject')[0];
    const preview = byPart(segments, 'preview')[0];
    if (!subject) findings.push({ rule: 'format_structure', severity: 'block', detail: 'The email has no subject line.' });
    else if (subject.text.trim().length > (rule.maxSubjectChars ?? 60)) findings.push({ rule: 'format_structure', severity: 'review', detail: `The subject runs ${subject.text.trim().length} characters; keep it to ${rule.maxSubjectChars}.` });
    if (preview && preview.text.trim().length > (rule.maxPreviewChars ?? 100)) findings.push({ rule: 'format_structure', severity: 'review', detail: `The preview runs past ${rule.maxPreviewChars} characters.` });
  }

  if (input.kind === 'faq_block') {
    const questions = byPart(segments, 'question');
    const answers = byPart(segments, 'answer');
    if (questions.length < (rule.minPairs ?? 3) || questions.length > (rule.maxPairs ?? 8)) {
      findings.push({ rule: 'format_structure', severity: 'review', detail: `A FAQ block holds ${rule.minPairs} to ${rule.maxPairs} questions; this has ${questions.length}.` });
    }
    if (answers.length < questions.length) findings.push({ rule: 'format_structure', severity: 'block', detail: 'A question has no answer.' });
    if (answers.some((a) => a.text.trim().length > (rule.maxAnswerChars ?? 600))) {
      findings.push({ rule: 'format_structure', severity: 'review', detail: `An answer runs past ${rule.maxAnswerChars} characters.` });
    }
  }

  if (input.kind === 'video_script') {
    const scenes = byPart(segments, 'scene');
    const spoken = scenes.reduce((n, s) => n + words(s.text), 0) + byPart(segments, 'hook').reduce((n, s) => n + words(s.text), 0);
    if (scenes.length < (rule.minScenes ?? 3) || scenes.length > (rule.maxScenes ?? 8)) {
      findings.push({ rule: 'format_structure', severity: 'review', detail: `A script holds ${rule.minScenes} to ${rule.maxScenes} scenes; this has ${scenes.length}.` });
    }
    if (spoken > (rule.maxSpokenWords ?? 150)) {
      findings.push({ rule: 'format_length', severity: 'review', detail: `About ${spoken} spoken words; keep it to ${rule.maxSpokenWords} to fit a short video.` });
    }
    for (const part of ['shot', 'on_screen', 'cta']) {
      if (byPart(segments, part).length === 0) findings.push({ rule: 'format_structure', severity: 'review', detail: `The script has no ${part.replace('_', '-')} section.` });
    }
  }

  return findings;
}
