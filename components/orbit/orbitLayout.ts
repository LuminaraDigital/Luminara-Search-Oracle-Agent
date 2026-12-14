import { useEffect, useState } from 'react';
import { STEP_LABELS, type AuditPhase } from './orbitActivity';

/**
 * Below this width the Work panel leaves the page: a one-line strip stands in for it and opens
 * it as a sheet (phones) or a side drawer. The same width as the stage's layout rules in CSS.
 */
export const NARROW_QUERY = '(max-width: 1279px)';

export function narrowNow(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NARROW_QUERY).matches;
}

/** With `enabled` false (stage flag off) nothing is read or listened to: the panel stays docked, as in TM1. */
export function useNarrow(enabled: boolean): boolean {
  const [narrow, setNarrow] = useState(() => enabled && narrowNow());
  useEffect(() => {
    if (!enabled || typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia(NARROW_QUERY);
    const onChange = () => setNarrow(query.matches);
    onChange();
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, [enabled]);
  return narrow;
}

export interface StripWords {
  text: string;
  /** The step count, while a run has one. */
  detail: string | null;
  /** What pressing the strip does, in a word or two. */
  action: string;
}

/** The live strip's one line, from how the run stands and nothing else. */
export function stripWords(phase: Exclude<AuditPhase, 'idle'>, host: string, stepsDone: number): StripWords {
  if (phase === 'running') return { text: `Auditing ${host}`, detail: `${stepsDone} of ${STEP_LABELS.length} steps`, action: 'Watch' };
  if (phase === 'report') return { text: `Report ready for ${host}`, detail: null, action: 'See the work' };
  return { text: `No report for ${host} this time`, detail: null, action: 'See why' };
}
