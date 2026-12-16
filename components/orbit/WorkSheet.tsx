import React, { useCallback, useEffect, useRef } from 'react';
import { CrewMark } from './Crew';
import { COMMAND_INPUT_ID } from './CommandBar';
import { STEP_LABELS, type AuditPhase } from './orbitActivity';

export const WORK_SHEET_ID = 'ob-work-sheet';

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

/**
 * The Work panel's one-line stand-in below wide screens: what the run is doing, and a press
 * opens the full panel. It exists only while an audit is running or has a result to open.
 */
export const LiveStrip: React.FC<{
  phase: Exclude<AuditPhase, 'idle'>;
  host: string;
  stepsDone: number;
  open: boolean;
  onOpen: () => void;
  buttonRef: React.Ref<HTMLButtonElement>;
}> = ({ phase, host, stepsDone, open, onOpen, buttonRef }) => {
  const words = stripWords(phase, host, stepsDone);
  return (
    <button ref={buttonRef} type="button" className="ob-strip" aria-haspopup="dialog" aria-expanded={open} aria-controls={WORK_SHEET_ID} onClick={onOpen}>
      <CrewMark id="auditor" name="Auditor" state={phase === 'running' ? 'working' : 'resting'} size={24} decorative />
      {/* The panel's own progress line is out of the page here, so the strip is what gets announced. */}
      <span className="ob-strip-text" aria-live="polite">
        {words.text}
        {words.detail && <span className="ob-muted"> · {words.detail}</span>}
      </span>
      <span className="ob-strip-go">{words.action}</span>
    </button>
  );
};

type FocusBack = Pick<HTMLElement, 'isConnected' | 'getClientRects' | 'focus'>;

/** The first of these that is on the page and showing: where focus can go back to when the sheet closes. */
export function focusBackTarget(candidates: ReadonlyArray<FocusBack | null | undefined>): FocusBack | null {
  return candidates.find((el): el is FocusBack => Boolean(el && el.isConnected && el.getClientRects().length > 0)) ?? null;
}

/** Whether a press landed outside the sheet's own box, on the dimmed page. The sheet's padding is still the sheet. */
export function outsideBox(point: { clientX: number; clientY: number }, box: { left: number; right: number; top: number; bottom: number }): boolean {
  return point.clientX < box.left || point.clientX > box.right || point.clientY < box.top || point.clientY > box.bottom;
}

/**
 * The Work panel as a sheet (phones) or a side drawer (from 640px). A modal dialog, so the
 * browser keeps focus inside it and closes it on Esc. Its body is drawn only while it is open.
 * On close, focus goes back to what had it when the sheet opened (the strip, a move chip, the
 * command field). `opener` is the strip, for where a pressed button never took focus; with no
 * strip on the page and the chip hidden again, the command field takes it. The same happens when
 * the sheet leaves the page while open (the screen widened and the panel is docked).
 */
export const WorkSheet: React.FC<{
  open: boolean;
  onClose: () => void;
  opener: React.RefObject<HTMLButtonElement | null>;
  children: React.ReactNode;
}> = ({ open, onClose, opener, children }) => {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedOutside = useRef(false);
  const cameFrom = useRef<HTMLElement | null>(null);
  const openNow = useRef(false);
  const handBack = useCallback(() => {
    focusBackTarget([cameFrom.current, opener.current, document.getElementById(COMMAND_INPUT_ID)])?.focus();
  }, [opener]);
  useEffect(() => {
    openNow.current = open;
    const el = ref.current;
    if (!el || Boolean(el.open) === open) return;
    // A webview without modal dialogs still shows the sheet; it only loses the focus trap.
    if (open) {
      const active = document.activeElement;
      cameFrom.current = active instanceof HTMLElement && active !== document.body ? active : null;
      if (typeof el.showModal === 'function') el.showModal();
      else el.setAttribute('open', '');
      return;
    }
    if (typeof el.close === 'function') el.close();
    else el.removeAttribute('open');
    handBack();
  }, [open, handBack]);
  // Leaving the page while open takes the focused sheet with it: focus goes back as on a close.
  useEffect(() => () => {
    if (openNow.current) handBack();
  }, [handBack]);
  return (
    <dialog
      ref={ref}
      id={WORK_SHEET_ID}
      className="ob-sheet"
      aria-labelledby="ob-work-title"
      // Esc: close through our own state at once. The browser's close event can wait for the next frame.
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClose={onClose}
      // A press on the dimmed page behind the sheet lands on the dialog itself, outside its box. One
      // on the sheet's own padding (Telegram's safe areas) is inside it, and one that began inside
      // (selecting text, a drag) and only ended out there does not close it either.
      onPointerDown={(e) => { pressedOutside.current = e.target === e.currentTarget && outsideBox(e, e.currentTarget.getBoundingClientRect()); }}
      onClick={(e) => { if (pressedOutside.current && e.target === e.currentTarget && outsideBox(e, e.currentTarget.getBoundingClientRect())) onClose(); }}
    >
      <div className="ob-sheet-bar">
        <button type="button" className="ob-btn" onClick={onClose}>Close</button>
      </div>
      <div className="ob-sheet-body">{open && children}</div>
    </dialog>
  );
};
