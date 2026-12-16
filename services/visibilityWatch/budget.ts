/** Per-agency UTC-month cap for Visibility Watch model calls. Zero-cost work is always allowed. */

export type BudgetState = {
  capCents: number;
  spentCents: number;
};

export type BudgetDecision = { kind: 'allowed' } | { kind: 'blocked' };

function wholeCents(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 9_999_999;
}

export function decideBudget(state: BudgetState, costCents: number): BudgetDecision {
  if (!wholeCents(state.capCents) || !wholeCents(state.spentCents) || !wholeCents(costCents)) {
    return { kind: 'blocked' };
  }
  if (costCents === 0) return { kind: 'allowed' };
  if (state.spentCents + costCents > state.capCents) return { kind: 'blocked' };
  return { kind: 'allowed' };
}

/** A missing or non-numeric var keeps the fallback. The fallback is the production default. */
export function readCents(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  if (!/^\d{1,7}$/.test(raw.trim())) return fallback;
  const value = Number(raw.trim());
  return Number.isInteger(value) ? value : fallback;
}

export function utcPeriodKey(ms: number): string {
  const date = new Date(ms);
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${date.getUTCFullYear()}-${month}`;
}
