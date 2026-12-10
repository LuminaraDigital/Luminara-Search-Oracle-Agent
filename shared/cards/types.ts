// The five Orbit cards (plan 4.5). Hand-written types; card.schema.json is the source for the
// validator and the generated Kotlin, and tests/sharedCards.test.ts fails if the two drift.
// Nothing in shared/ may import from worker/ or app code.

import schema from './card.schema.json';

/** Bump with the schema's `version` const when the card shape changes. */
export const CARD_SCHEMA_VERSION = 1;

export type CardKind = 'progress' | 'approval' | 'result' | 'suggestion' | 'question';

export const CARD_KINDS: readonly CardKind[] = ['progress', 'approval', 'result', 'suggestion', 'question'];

/** ISO date (`2026-12-10`) or date-time (`2026-12-10T09:30:00Z`); null means not set or not measured. */
export type CardWhen = string | null;

export interface ProgressCard {
  version: typeof CARD_SCHEMA_VERSION;
  kind: 'progress';
  teammate: string;
  project: string;
  step: string;
  /** Steps finished; null when not measured. */
  done: number | null;
  /** Steps planned; null when not measured. */
  total: number | null;
  started: CardWhen;
}

export type ApprovalRisk = 'low' | 'medium' | 'high';

export interface ApprovalCard {
  version: typeof CARD_SCHEMA_VERSION;
  kind: 'approval';
  teammate: string;
  action: string;
  target: string;
  why: string;
  /** US dollars; null when not measured (never 0 for unknown). */
  cost: number | null;
  risk: ApprovalRisk;
  expires: CardWhen;
}

export interface EvidenceLink {
  label: string;
  /** https only. */
  url: string;
}

export interface ResultCard {
  version: typeof CARD_SCHEMA_VERSION;
  kind: 'result';
  teammate: string;
  verdict: string;
  evidence: EvidenceLink[];
  /** Date the evidence was checked; null when not measured. */
  checked: CardWhen;
}

export interface SuggestionCard {
  version: typeof CARD_SCHEMA_VERSION;
  kind: 'suggestion';
  teammate: string;
  action: string;
  reason: string;
}

export interface QuestionCard {
  version: typeof CARD_SCHEMA_VERSION;
  kind: 'question';
  teammate: string;
  question: string;
  /** The question's buttons, 2 to 6. */
  options: string[];
}

export type OrbitCard = ProgressCard | ApprovalCard | ResultCard | SuggestionCard | QuestionCard;

/** Fixed buttons per card kind, read from the schema's `x-buttons`. A question's buttons are its options. */
export const CARD_BUTTONS: Readonly<Record<Exclude<CardKind, 'question'>, readonly string[]>> = {
  progress: schema.$defs.progress['x-buttons'],
  approval: schema.$defs.approval['x-buttons'],
  result: schema.$defs.result['x-buttons'],
  suggestion: schema.$defs.suggestion['x-buttons'],
};
