/**
 * Draft segments (Track MK-2): parse what the model returned, build the paste-ready text from the
 * segments in code, and work out which segments an owner edited. Pure functions, no network.
 *
 * The model never writes the final text. It returns segments; `assembleDraft` joins them after
 * `checkAsset` and `checkFormat` have looked at exactly the segments that are joined.
 */
import type { AssetKind, AssetSegment, EmailFields } from './checkAsset';

export interface DraftSegment extends AssetSegment {
  /** Which part of the asset this fills: hook, body, cta, subject, preview, question, answer, scene, shot, on_screen, footer, hashtags. */
  part: string;
}

export const MAX_DRAFT_SEGMENTS = 40;
const MAX_TEXT = 1500;
const MAX_HASHTAGS = 10;

const PARTS_BY_KIND: Record<string, readonly string[]> = {
  social_post: ['hook', 'body', 'cta', 'hashtags'],
  gbp_post: ['hook', 'body', 'cta'],
  email: ['subject', 'preview', 'hook', 'body', 'cta', 'footer'],
  faq_block: ['question', 'answer'],
  video_script: ['hook', 'scene', 'shot', 'on_screen', 'cta', 'hashtags'],
};

export function partsFor(kind: AssetKind): readonly string[] {
  return PARTS_BY_KIND[kind] ?? ['body'];
}

export type ParsedDraft = { ok: true; segments: DraftSegment[] } | { ok: false; reason: string };

/** The model's JSON, or a plain reason it could not be used. Kinds the model invents become puffery. */
export function parseDraftOutput(raw: string, kind: AssetKind): ParsedDraft {
  let text = String(raw ?? '').trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, reason: 'The model did not return a draft in the expected shape.' };
  let data: unknown;
  try {
    data = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { ok: false, reason: 'The model returned a draft that could not be read.' };
  }
  const rows = (data as { segments?: unknown }).segments;
  if (!Array.isArray(rows) || rows.length === 0) return { ok: false, reason: 'The model returned no segments.' };
  const allowed = partsFor(kind);
  const segments: DraftSegment[] = [];
  for (const row of rows.slice(0, MAX_DRAFT_SEGMENTS)) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const body = typeof r.text === 'string' ? r.text.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT) : '';
    if (!body) continue;
    const rawPart = typeof r.part === 'string' ? r.part.trim().toLowerCase() : '';
    const sourceId = typeof r.source_id === 'string' ? r.source_id.trim().slice(0, 120) : '';
    const part = allowed.includes(rawPart) && rawPart !== 'footer' ? rawPart : kind === 'faq_block' ? 'answer' : 'body';
    const rawKind = typeof r.kind === 'string' ? r.kind.trim().toLowerCase() : '';
    // Only fact, puffery and cta are kinds a model may use. Anything else (a disclosure, which only code writes, or
    // a part name such as "shot" used as a kind) is checked as puffery, so it still gets every copy rule.
    // A question states no claim: it is always puffery and keeps no source.
    const isQuestion = part === 'question';
    const kindOut = isQuestion || !['fact', 'puffery', 'cta'].includes(rawKind) ? 'puffery' : rawKind;
    segments.push({
      kind: kindOut as AssetSegment['kind'],
      text: body,
      ...(sourceId && !isQuestion && kindOut === 'fact' ? { source_id: sourceId } : {}),
      // A part the kind does not use falls back to body (or answer for a FAQ), so it still lands in the text.
      part,
    });
  }
  if (segments.length === 0) return { ok: false, reason: 'The model returned no usable text.' };

  const tags = (data as { hashtags?: unknown }).hashtags;
  if (Array.isArray(tags) && allowed.includes('hashtags')) {
    const clean = [...new Set(tags.filter((t): t is string => typeof t === 'string').map(cleanHashtag).filter(Boolean))].slice(0, MAX_HASHTAGS);
    if (clean.length > 0) segments.push({ kind: 'puffery', text: clean.join(' '), part: 'hashtags' });
  }
  return { ok: true, segments };
}

function cleanHashtag(tag: string): string {
  const word = tag.replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '');
  return word ? `#${word.slice(0, 40)}` : '';
}

/** The sender block code adds to an email. A missing detail stays missing, so the check reports it. */
export function emailFooterSegments(email: EmailFields | undefined): DraftSegment[] {
  const bits: string[] = [];
  if (email?.senderName) bits.push(`Sent by ${email.senderName}.`);
  if (email?.postalAddress) bits.push(email.postalAddress.endsWith('.') ? email.postalAddress : `${email.postalAddress}.`);
  if (email?.unsubscribeUrl) bits.push(`Unsubscribe: ${email.unsubscribeUrl}`);
  return bits.length > 0 ? [{ kind: 'disclosure', text: bits.join(' '), part: 'footer' }] : [];
}

const section = (title: string, lines: string[]) => (lines.length > 0 ? `## ${title}\n${lines.join('\n')}` : '');

/** Paste-ready markdown, built from the segments only. */
export function assembleDraft(kind: AssetKind, segments: DraftSegment[]): string {
  const of = (part: string) => segments.filter((s) => s.part === part).map((s) => s.text.trim());
  const tail = of('hashtags').join(' ');

  if (kind === 'faq_block') {
    const questions = of('question');
    const answers = of('answer');
    return questions.map((q, i) => `### ${q}\n${answers[i] ?? ''}`.trim()).join('\n\n');
  }

  if (kind === 'video_script') {
    return [
      section('Hook', of('hook')),
      section('Script', of('scene').map((line, i) => `${i + 1}. ${line}`)),
      section('Shot list', of('shot').map((line) => `- ${line}`)),
      section('On-screen text', of('on_screen').map((line) => `- ${line}`)),
      section('Call to action', of('cta')),
      tail,
    ].filter(Boolean).join('\n\n');
  }

  const paragraphs: string[] = [];
  const subject = of('subject')[0];
  const preview = of('preview')[0];
  const head = [subject ? `Subject: ${subject}` : '', preview ? `Preview: ${preview}` : ''].filter(Boolean).join('\n');
  let run: string[] = [];
  const flush = () => {
    if (run.length > 0) paragraphs.push(run.join(' '));
    run = [];
  };
  for (const s of segments) {
    if (['subject', 'preview', 'hashtags', 'footer'].includes(s.part)) continue;
    if (s.part === 'hook' || s.part === 'cta') {
      flush();
      paragraphs.push(s.text.trim());
    } else run.push(s.text.trim());
  }
  flush();
  const footer = of('footer').join(' ');
  return [head, ...paragraphs, tail, footer ? `--\n${footer}` : ''].filter(Boolean).join('\n\n');
}

export interface SegmentEdit {
  index: number;
  before: string;
  after: string;
}

/** Segments whose text the owner changed. Kind, part and source stay as generated, so an edit cannot add a fact source. */
export function editedSegments(original: DraftSegment[], edited: DraftSegment[]): SegmentEdit[] {
  const out: SegmentEdit[] = [];
  edited.forEach((segment, index) => {
    const before = original[index]?.text ?? '';
    if (segment.text.trim() !== before.trim()) out.push({ index, before, after: segment.text });
  });
  return out;
}

/** Hash of the segment texts, so one edited version is recorded as a correction once. */
export async function textHash(segments: DraftSegment[]): Promise<string> {
  const data = new TextEncoder().encode(segments.map((s) => s.text.trim()).join('\n'));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}
