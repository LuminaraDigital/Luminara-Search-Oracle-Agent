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

/** The settled audit's heading on Home (the receipt, or the "no report" card). */
export const RESULT_TITLE = '.ob-result h2[tabindex="-1"]';

/** Whether a settled audit (its key, or null when none is on Home) still has to be brought into view. */
export function resultDue(shown: number | null, settledKey: number | null): settledKey is number {
  return settledKey !== null && shown !== settledKey;
}

/** Settling may take focus unless a dialog holds it or the owner is part-way through typing something. */
export function mayTakeFocus(dialogOpen: boolean, active: { tagName: string; value?: unknown } | null): boolean {
  if (dialogOpen) return false;
  const typing = active !== null && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') && Boolean(active.value);
  return !typing;
}

/**
 * Brings the settled audit's card to the top of the page area, clear of the command bar, and moves
 * focus to its heading when allowed. False when the result is not on screen (another place is open).
 */
export function showResult(root: Pick<Document, 'querySelector'>, focus: boolean): boolean {
  const title = root.querySelector<HTMLElement>(RESULT_TITLE);
  if (!title) return false;
  (title.closest<HTMLElement>('.ob-card') ?? title).scrollIntoView({ block: 'start' });
  if (focus) title.focus({ preventScroll: true });
  return true;
}
