import React, { useRef, useState } from 'react';
import { CrewMark } from './Crew';
import { CHIPS, answeringTeammate, chipNeedsInput, parseCommand, type ChipId } from './orbitCommands';
import { TEAMMATES, type CrewState } from './orbitActivity';

export interface CommandBarProps {
  /**
   * No audit yet: the bar is the audit field (a visible label, a larger field, "Start the audit")
   * with the moves on show under it. After that the moves sit above the field and show only
   * while the bar has focus.
   */
  firstRun: boolean;
  returning?: boolean;
  /** A site to start with (a Telegram bot link carries one). */
  initialText?: string;
  /** The host an audit is running on, or null: a new link waits for it. */
  busyHost: string | null;
  onAudit: (url: string) => void;
  onFix: () => void;
  onPlan: () => void;
  onWatch: () => void;
}

export const COMMAND_INPUT_ID = 'ob-command-input';

/**
 * The command bar (plan section 5): a pill with the answering teammate's face, the moves that
 * work today as chips, and a place to paste a link. Hold-to-talk and `@teammate` are not here.
 */
export const CommandBar: React.FC<CommandBarProps> = ({ firstRun, returning, initialText, busyHost, onAudit, onFix, onPlan, onWatch }) => {
  const [text, setText] = useState(initialText ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const teammate = TEAMMATES.find((t) => t.id === answeringTeammate(text)) ?? TEAMMATES[0];
  const face: CrewState = busyHost && teammate.id === 'auditor' ? 'working' : 'resting';

  const run = (raw: string) => {
    const cmd = parseCommand(raw);
    if (cmd.kind === 'empty') { setProblem('Paste a website, or pick a move.'); return; }
    if (cmd.kind === 'problem') { setProblem(cmd.message); return; }
    if (cmd.kind === 'audit' && busyHost) {
      setProblem(`I am still on ${busyHost}. Send this one when I am done.`);
      return;
    }
    setProblem(null);
    setText('');
    if (cmd.kind === 'audit') onAudit(cmd.url);
    else if (cmd.kind === 'fix') onFix();
    else if (cmd.kind === 'plan') onPlan();
    else if (firstRun) setProblem('Start an audit to follow its progress here.');
    else onWatch();
  };

  const chip = (id: ChipId, label: string) => {
    if (chipNeedsInput(id)) {
      setText('/audit ');
      setProblem(null);
      input.current?.focus();
      return;
    }
    run(label.split(' ')[0]);
  };

  const moves = (
    <ul className="ob-chips" aria-label="Moves">
      {CHIPS.filter(c => !firstRun || c.id !== 'watch').map((c) => (
        <li key={c.id}>
          {/* Keeping focus in the bar keeps the moves on show until the press lands (Safari drops focus on a pressed button). */}
          <button type="button" className="ob-chip" onMouseDown={(e) => e.preventDefault()} onClick={() => chip(c.id, c.label)}>{c.label}</button>
        </li>
      ))}
    </ul>
  );

  return (
    <form className={`ob-command${firstRun ? ' ob-command--first' : ''}`} onSubmit={(e) => { e.preventDefault(); run(text); }} aria-label="Command bar" noValidate>
      {firstRun && !returning && <div className="desk-head">
        <div><h1>Site review</h1><p id="ob-command-hint">Check what search engines can read and get the first fix to make.</p></div>
        <svg viewBox="0 0 260 112" aria-hidden="true" fill="none" stroke="currentColor">
          {Array.from({ length: 22 }, (_, i) => (
            <path key={i} d={`M0 ${83+i} Q42 ${40+i*3} 85 ${61+i*1.9} T158 ${37+i*2.4} T260 ${24+i*3}`} />
          ))}
        </svg>
      </div>}
      <label htmlFor={COMMAND_INPUT_ID} className={firstRun ? 'ob-serif ob-command-label' : 'ob-sr'}>
        {firstRun ? returning ? 'Review another website' : 'Website' : `Tell ${teammate.name} what to do, or paste a website`}
      </label>
      {!firstRun && moves}
      <div className="ob-pill">
        <CrewMark id={teammate.id} name={teammate.name} state={face} size={32} stage />
        <input
          id={COMMAND_INPUT_ID}
          ref={input}
          type="text"
          inputMode="url"
          autoComplete="off"
          placeholder={firstRun ? 'example.com' : 'Paste a website, or pick a move'}
          value={text}
          onChange={(e) => { setText(e.target.value); setProblem(null); }}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? 'ob-command-problem' : firstRun && !returning ? 'ob-command-hint' : undefined}
        />
        <button type="submit" className="ob-btn ob-btn--gold ob-send">{firstRun ? 'Start the audit' : 'Send'}</button>
      </div>
      {problem && <p id="ob-command-problem" className="ob-warn ob-command-problem" role="alert">{problem}</p>}
      {firstRun && <details className="desk-shortcuts"><summary>Shortcuts</summary>{moves}</details>}
    </form>
  );
};
