/**
 * Provenance for a marketing asset: who or what wrote it, which prompt, who approved it, and when.
 * Type only in MK-1. The storage column arrives with the first slice that stores assets:
 * `provenance_json TEXT` on the asset row, written once at approval and never edited.
 */

export interface AssetProvenance {
  /** Model id that wrote the draft, or `human` when a person wrote it. */
  model: string;
  /** Version of the drafting prompt. Empty for human-written copy. */
  promptVersion: string;
  /** Login id of the person who approved the asset. Empty until approved. */
  approvedBy: string;
  createdAt: number;
  approvedAt: number | null;
  /** Result of the last asset check, so an export shows what the check said. */
  lastCheckStatus: 'pass' | 'blocked' | 'needs_review' | null;
  lastCheckedAt: number | null;
}
