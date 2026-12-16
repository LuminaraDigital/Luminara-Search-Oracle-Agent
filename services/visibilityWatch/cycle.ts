import { decideBudget, type BudgetState } from './budget';
import { diffSignals, type SignalChange, type WatchSignal } from './changeCheck';

export type WatchOutcome = 'baseline' | 'no_change' | 'changed' | 'changed_llm_blocked';

export type WatchPlan = {
  snapshot: WatchSignal[];
  changes: SignalChange[];
  outcome: WatchOutcome;
  callModel: boolean;
  costCents: number;
};

/**
 * The model is eligible only after a pass/fail flip, and only when the cap still covers the estimate.
 * A missing model stays a plain-code proposal with outcome `changed`.
 */
export function planWatchCycle(input: {
  previous: WatchSignal[] | null;
  current: readonly WatchSignal[];
  budget: BudgetState;
  llmCostCents: number;
  modelAvailable: boolean;
}): WatchPlan {
  const diff = diffSignals(input.previous, input.current);
  if (diff.kind !== 'changed') {
    return {
      snapshot: diff.snapshot,
      changes: [],
      outcome: diff.kind === 'baseline' ? 'baseline' : 'no_change',
      callModel: false,
      costCents: 0,
    };
  }
  if (!input.modelAvailable) {
    return { snapshot: diff.snapshot, changes: diff.changes, outcome: 'changed', callModel: false, costCents: 0 };
  }
  if (decideBudget(input.budget, input.llmCostCents).kind === 'blocked') {
    return { snapshot: diff.snapshot, changes: diff.changes, outcome: 'changed_llm_blocked', callModel: false, costCents: 0 };
  }
  return {
    snapshot: diff.snapshot,
    changes: diff.changes,
    outcome: 'changed',
    callModel: true,
    costCents: input.llmCostCents,
  };
}
