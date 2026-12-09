import { apiBase, workerFetchWithAuthRetry } from '../apiClient';
import type { CheckFinding } from './checkAsset';
import type { DraftSegment } from './draftSegments';
import type { FormatFinding } from './platformFormats';

export type DraftKindId = 'social_post' | 'email' | 'gbp_post' | 'faq_block' | 'video_script';

export interface DraftView {
  id: string;
  kind: DraftKindId;
  channel: string;
  title: string;
  status: 'draft' | 'ready' | 'exported';
  checkStatus: 'pass' | 'blocked' | 'needs_review';
  blocks: CheckFinding[];
  formatFindings: FormatFinding[];
  segments: DraftSegment[];
  bodyMd: string;
  findingId: string | null;
  decisionId: string | null;
  provenance: { model: string; promptVersion: string; byok: boolean; tokensIn: number; tokensOut: number };
  edited: boolean;
}

export const DRAFT_KIND_OPTIONS: ReadonlyArray<{ kind: DraftKindId; label: string; channels: ReadonlyArray<{ id: string; label: string }> }> = [
  { kind: 'social_post', label: 'Social post', channels: [{ id: 'linkedin', label: 'LinkedIn' }, { id: 'facebook', label: 'Facebook' }, { id: 'instagram', label: 'Instagram' }, { id: 'x', label: 'X' }, { id: 'threads', label: 'Threads' }] },
  { kind: 'email', label: 'Email', channels: [] },
  { kind: 'gbp_post', label: 'Business profile update', channels: [] },
  { kind: 'faq_block', label: 'FAQ block', channels: [] },
  { kind: 'video_script', label: 'Short video script', channels: [{ id: 'tiktok', label: 'TikTok' }, { id: 'reels', label: 'Reels' }, { id: 'shorts', label: 'Shorts' }] },
];

export interface DraftAnchor {
  findingId?: string;
  decisionId?: string;
}

type Failure = { ok: false; error: string };

/** Null when the feature is off (the route answers 404), the user is signed out, or the call fails. */
export async function fetchDrafts(anchor: DraftAnchor): Promise<DraftView[] | null> {
  const base = apiBase();
  if (!base) return null;
  const query = new URLSearchParams();
  if (anchor.findingId) query.set('findingId', anchor.findingId);
  if (anchor.decisionId) query.set('decisionId', anchor.decisionId);
  try {
    const response = await workerFetchWithAuthRetry(`${base}/api/marketing/drafts?${query.toString()}`);
    if (!response.ok) return null;
    const data = (await response.json()) as { drafts?: DraftView[] };
    return data.drafts ?? [];
  } catch {
    return null;
  }
}

async function send(url: string, method: string, body: unknown): Promise<{ ok: true; draft: DraftView; corrections?: number } | (Failure & { draft?: DraftView })> {
  try {
    const response = await workerFetchWithAuthRetry(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = (await response.json().catch(() => ({}))) as { draft?: DraftView; error?: string; corrections?: number };
    if (!response.ok || !data.draft) return { ok: false, error: data.error || 'The draft was not saved. Try again.', draft: data.draft };
    return { ok: true, draft: data.draft, corrections: data.corrections };
  } catch {
    return { ok: false, error: 'The draft was not saved. Check your connection and try again.' };
  }
}

export async function createDraft(input: DraftAnchor & { kind: DraftKindId; channel?: string; email?: { senderName?: string; unsubscribeUrl?: string; postalAddress?: string } }) {
  const base = apiBase();
  if (!base) return { ok: false as const, error: 'Sign in to write a draft.' };
  return send(`${base}/api/marketing/drafts`, 'POST', input);
}

export async function updateDraft(id: string, patch: { texts?: string[]; status?: 'draft' | 'ready' | 'exported' }) {
  const base = apiBase();
  if (!base) return { ok: false as const, error: 'Sign in to edit a draft.' };
  return send(`${base}/api/marketing/drafts/${encodeURIComponent(id)}`, 'PATCH', patch);
}
