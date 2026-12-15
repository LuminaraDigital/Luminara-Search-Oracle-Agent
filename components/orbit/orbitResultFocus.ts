import { useEffect, useRef } from 'react';

/** Where focus goes around an audit's result on Home (stage only). */

/** The settled audit's heading on Home (the receipt, or the "no report" card). */
export const RESULT_TITLE = '.ob-result h2[tabindex="-1"]';

/** Whether a settled audit (its key, or null when none is on Home) still has to be brought into view. */
export function resultDue(shown: number | null, settledKey: number | null): settledKey is number {
  return settledKey !== null && shown !== settledKey;
}

export type ResultMove = 'wait' | 'scroll' | 'focus';

const TEXT_INPUTS = new Set(['text', 'url', 'search', 'email', 'tel', '']);

/**
 * What a settled result may do right now. A field with text in it is someone typing: nothing
 * moves until they leave it or send it. A focused empty field keeps its focus (on a phone, taking
 * it away drops the keyboard), and so does an open dialog: the result only scrolls into view.
 */
export function resultMove(dialogOpen: boolean, active: { tagName: string; type?: unknown; value?: unknown } | null): ResultMove {
  // A checkbox or a button is an INPUT too, and always has a value: only a field one types in counts.
  const typed = active?.tagName === 'TEXTAREA' || (active?.tagName === 'INPUT' && TEXT_INPUTS.has(String(active.type ?? 'text')));
  const inField = active !== null && typed;
  if (inField && Boolean(active.value)) return 'wait';
  return dialogOpen || inField ? 'scroll' : 'focus';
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

/** One attempt to show the settled result. False while it has to wait, or when it is not on screen. */
export function tryShowResult(doc: Pick<Document, 'querySelector' | 'activeElement'>, dialogOpen: boolean): boolean {
  const move = resultMove(dialogOpen, doc.activeElement);
  return move !== 'wait' && showResult(doc, move === 'focus');
}

/** Once per settled audit: its result comes into view, and its heading takes focus when that is free. */
export function useResultFocus(settledKey: number | null, dialogOpen: boolean): void {
  const shown = useRef<number | null>(null);
  useEffect(() => {
    if (!resultDue(shown.current, settledKey)) return undefined;
    const attempt = () => {
      if (shown.current !== settledKey && tryShowResult(document, dialogOpen)) shown.current = settledKey;
    };
    attempt();
    if (shown.current === settledKey) return undefined;
    // Someone is typing: try again once they leave the field or send what they typed.
    let timer = 0;
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(attempt, 0);
    };
    document.addEventListener('focusout', later);
    document.addEventListener('submit', later);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('focusout', later);
      document.removeEventListener('submit', later);
    };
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
