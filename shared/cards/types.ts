// The five Orbit cards (plan 4.5). The interfaces are generated from card.schema.json into
// types.generated.ts (tests fail when it is stale), so types, validator and Kotlin share one source.
// Nothing in shared/ may import from worker/ or app code.

import schema from './card.schema.json';
import type { ApprovalCard, ProgressCard, QuestionCard, ResultCard, SuggestionCard } from './types.generated';

export type {
  ApprovalCard,
  CardCost,
  EvidenceLink,
  ProgressCard,
  QuestionCard,
  QuestionOption,
  ResultCard,
  SuggestionCard,
} from './types.generated';

/** Bump with the schema's `version` const when the card shape changes. */
export const CARD_SCHEMA_VERSION = 1;

export type CardKind = 'progress' | 'approval' | 'result' | 'suggestion' | 'question';

export const CARD_KINDS: readonly CardKind[] = ['progress', 'approval', 'result', 'suggestion', 'question'];

export type ApprovalRisk = ApprovalCard['risk'];

export type OrbitCard = ProgressCard | ApprovalCard | ResultCard | SuggestionCard | QuestionCard;

/** Fixed buttons per card kind, read from the schema's `x-buttons`. A question's buttons are its options. */
export const CARD_BUTTONS: Readonly<Record<Exclude<CardKind, 'question'>, readonly string[]>> = {
  progress: schema.$defs.progress['x-buttons'],
  approval: schema.$defs.approval['x-buttons'],
  result: schema.$defs.result['x-buttons'],
  suggestion: schema.$defs.suggestion['x-buttons'],
};
