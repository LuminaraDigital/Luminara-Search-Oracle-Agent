import { useEffect, useRef } from 'react';

/** Where focus goes around an audit's result on Home (stage only). */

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

/** Once per settled audit: its result comes into view and its heading takes focus. */
export function useResultFocus(settledKey: number | null, dialogOpen: boolean): void {
  const shown = useRef<number | null>(null);
  useEffect(() => {
    if (!resultDue(shown.current, settledKey)) return;
    if (showResult(document, mayTakeFocus(dialogOpen, document.activeElement))) shown.current = settledKey;
  }, [settledKey, dialogOpen]);
}

/** When `open` turns false again, focus goes back to the control that opened it. */
export function useFocusReturn(open: boolean, openerId: string): void {
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) { wasOpen.current = true; return; }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    document.getElementById(openerId)?.focus();
  }, [open, openerId]);
}
