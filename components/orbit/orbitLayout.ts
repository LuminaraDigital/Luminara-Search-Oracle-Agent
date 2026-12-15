import { useEffect, useState } from 'react';

/**
 * Below this width the Work panel leaves the page: a one-line strip stands in for it and opens
 * it as a sheet (phones) or a side drawer. The same width as the stage's layout rules in CSS.
 */
export const NARROW_QUERY = '(max-width: 1279px)';

export function narrowNow(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NARROW_QUERY).matches;
}

/** With `enabled` false (stage flag off) nothing is read or listened to, and the panel stays docked. */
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

/**
 * Whether being at this place closes the report screen. With the stage on the report belongs to Home:
 * leaving Home closes it. Without the stage the classic report stays as it was left.
 */
export function reportClosesAt(stage: boolean, place: 'home' | 'teammates' | 'inbox'): boolean {
  return stage && place !== 'home';
}

/**
 * Whether the classic audit engine's wrapper is hidden. With the stage on it always is: Orbit draws
 * the result itself (ReportView.tsx). Without the stage it shows on Home when the report is asked for.
 */
export function engineHidden(stage: boolean, onHome: boolean, reportShown: boolean): boolean {
  return stage || !(onHome && reportShown);
}
