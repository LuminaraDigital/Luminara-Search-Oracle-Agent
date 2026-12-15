/**
 * How recalled memory is chosen and written into a prompt, decided once per request from
 * MEMORY_TRUST_LABELS (docs/plans/memory-trust-tiers.md, T5 and T7 to T11). With the switch off,
 * `LEGACY_STYLE` reproduces the earlier output byte for byte; retiring the switch means deleting it.
 */
import type { Env } from './env';
import {
  OWNER_TIERS_SQL,
  RECALL_GUIDANCE,
  cleanRecalledText,
  isOwnerRuleTier,
  isOwnerTier,
  keepInProactiveRecall,
  recallLabel,
  trustLabelsEnabled,
  type TrustTier,
} from './memoryTrust';

export type RecalledFact = { kind: string; text: string; trustTier: TrustTier; origin?: string | null; score?: number };
export type RecalledEdge = {
  subjectEntity: string;
  predicate: string;
  objectEntity: string;
  validFrom: number;
  derivation: string;
  trustTier: TrustTier;
  origin?: string | null;
};

export interface RecallStyle {
  labels: boolean;
  /** Rules (constraint facts and never_bring_up edges) the AI is told to obey (T5). */
  obeysRule(tier: TrustTier): boolean;
  /** Facts that may appear in recall the AI did not ask for (T8). */
  keepProactive(fact: RecalledFact): boolean;
  /** Facts the reply's number check may treat as the owner's (T10). */
  countsAsOwner(tier: TrustTier): boolean;
  /** WHERE fragments and limits for loading scoped facts; split by tier so agent facts cannot crowd out the owner's (T9). */
  factQueries: ReadonlyArray<{ where: string; limit: number }>;
  /** Heading above the fenced block, with the guidance sentence when labelled (T11). */
  heading(title: string): string;
  factLine(n: number, fact: RecalledFact, withScore?: boolean): string;
  edgeLine(edge: RecalledEdge): string;
}

const since = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const score = (fact: RecalledFact, withScore?: boolean) => (withScore ? ` (score ${(fact.score ?? 0).toFixed(2)})` : '');

const LEGACY_STYLE: RecallStyle = {
  labels: false,
  obeysRule: () => true,
  keepProactive: () => true,
  countsAsOwner: () => true,
  factQueries: [{ where: '', limit: 100 }],
  heading: (title) => title,
  factLine: (n, f, withScore) => `${n}. [${f.kind}]${score(f, withScore)} ${f.text}`,
  edgeLine: (e) => `- ${e.subjectEntity} -> ${e.predicate} -> ${e.objectEntity} (since ${since(e.validFrom)}, ${e.derivation})`,
};

const OWNER = `trust_tier IN (${OWNER_TIERS_SQL})`;

const LABELLED_STYLE: RecallStyle = {
  labels: true,
  obeysRule: isOwnerRuleTier,
  keepProactive: keepInProactiveRecall,
  countsAsOwner: isOwnerTier,
  factQueries: [
    { where: ` AND kind <> 'constraint' AND ${OWNER}`, limit: 100 },
    { where: ` AND kind <> 'constraint' AND NOT ${OWNER}`, limit: 40 },
    { where: ` AND kind = 'constraint'`, limit: 100 },
  ],
  heading: (title) => `${title}\n${RECALL_GUIDANCE}`,
  // The label says who saved the line; text is flattened and cleaned so it cannot pass for another line.
  factLine: (n, f, withScore) =>
    `${n}. [${f.kind} · ${recallLabel(f.trustTier, f.origin)}]${score(f, withScore)} ${cleanRecalledText(f.text)}`,
  edgeLine: (e) =>
    `- ${cleanRecalledText(e.subjectEntity)} -> ${cleanRecalledText(e.predicate)} -> ${cleanRecalledText(e.objectEntity)} (since ${since(e.validFrom)}, ${recallLabel(e.trustTier, e.origin)})`,
};

export function recallStyle(env: Pick<Env, 'MEMORY_TRUST_LABELS'>): RecallStyle {
  return trustLabelsEnabled(env) ? LABELLED_STYLE : LEGACY_STYLE;
}
