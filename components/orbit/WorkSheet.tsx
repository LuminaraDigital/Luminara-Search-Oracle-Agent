import React, { useEffect, useRef } from 'react';
import { CrewMark } from './Crew';
import { stripWords } from './orbitLayout';
import type { AuditPhase } from './orbitActivity';

export const WORK_SHEET_ID = 'ob-work-sheet';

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
}> = ({ phase, host, stepsDone, open, onOpen }) => {
  const words = stripWords(phase, host, stepsDone);
  return (
    <button type="button" className="ob-strip" aria-haspopup="dialog" aria-expanded={open} aria-controls={WORK_SHEET_ID} onClick={onOpen}>
      <CrewMark id="auditor" name="Auditor" state={phase === 'running' ? 'working' : 'resting'} size={24} decorative />
      <span className="ob-strip-text">
        {words.text}
        {words.detail && <span className="ob-muted"> · {words.detail}</span>}
      </span>
      <span className="ob-strip-go">{words.action}</span>
    </button>
  );
};

/**
 * The Work panel as a sheet (phones) or a side drawer (from 640px). A modal dialog, so the
 * browser keeps focus inside it, closes it on Esc and hands focus back to what opened it.
 */
export const WorkSheet: React.FC<{ open: boolean; onClose: () => void; children: React.ReactNode }> = ({ open, onClose, children }) => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || Boolean(el.open) === open) return;
    // A webview without modal dialogs still shows the sheet; it only loses the focus trap.
    if (open) {
      if (typeof el.showModal === 'function') el.showModal();
      else el.setAttribute('open', '');
    } else if (typeof el.close === 'function') el.close();
    else el.removeAttribute('open');
  }, [open]);
  return (
    <dialog
      ref={ref}
      id={WORK_SHEET_ID}
      className="ob-sheet"
      aria-labelledby="ob-work-title"
      // Esc: close through our own state at once. The browser's close event can wait for the next frame.
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClose={onClose}
      // A press on the dimmed page behind the sheet lands on the dialog itself.
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="ob-sheet-bar">
        <button type="button" className="ob-btn" onClick={onClose}>Close</button>
      </div>
      <div className="ob-sheet-body">{children}</div>
    </dialog>
  );
};
