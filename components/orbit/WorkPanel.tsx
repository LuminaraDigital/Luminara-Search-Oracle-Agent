import React, { useMemo } from 'react';
import type { AgentActivityEvent } from '../../services/agentCore/types';
import { CrewMark } from './Crew';
import { STEP_LABELS, TEAMMATE_NAMES, hostOf, stepReached, workLines, type AuditPhase, type WorkLine } from './orbitActivity';
import { stepsDone as countStepsDone } from './orbitStage';
import { TypedLine } from './TypedLine';
import { WorkStory } from './WorkStory';

/**
 * "Watch it work" (plan 4.4): the audit's own events as a ledger, newest at the bottom. Every
 * line is an event the crew sent; nothing here is written for effect.
 *
 * With `stage` (TM1.5) the panel also types out the current step with a caret, and the ledger is
 * told as four chapters, one per step (WorkStory.tsx). Below wide screens the stage shows the same
 * body in a sheet (WorkSheet.tsx). The week's tiles are Home's, not here.
 */
export interface WorkStage {
  animate: boolean;
}

interface WorkProps {
  events: readonly AgentActivityEvent[];
  phase: AuditPhase;
  url: string | null;
  stage?: WorkStage;
}

/** The panel docked beside the page. */
export const WorkPanel: React.FC<WorkProps> = (props) => (
  <aside
    className={`ob-work ob-work--${props.phase}`}
    aria-labelledby="ob-work-title"
    {...(props.stage ? { id: 'ob-work', tabIndex: -1 } : {})}
  >
    <WorkBody {...props} />
  </aside>
);

/** What the panel says, wherever it is drawn. */
export const WorkBody: React.FC<WorkProps> = ({ events, phase, url, stage }) => {
  const lines = useMemo(() => workLines(events), [events]);
  const step = useMemo(() => stepReached(events), [events]);
  // A finished report covers every step; otherwise the count is the step the events reached.
  const stepsDone = countStepsDone(events, phase);
  const current = phase === 'running' ? lines[lines.length - 1] : undefined;

  return (
    <>
      <header className="ob-work-head">
        <p className="ob-eyebrow">Watch it work</p>
        <h2 id="ob-work-title" className="ob-serif">{url ? hostOf(url) : 'Nothing running'}</h2>
        {phase !== 'idle' && (
          <p className="ob-progress" aria-live="polite">
            <span className="ob-numeral ob-serif">{stepsDone}</span>
            <span> of {STEP_LABELS.length} steps{phase === 'running' ? ` · ${STEP_LABELS[step]}` : ''}</span>
          </p>
        )}
        {stage && current && <TypedLine text={current.text} animate={stage.animate} live />}
      </header>
      {phase === 'idle' && <p className="ob-muted ob-work-empty">Give Auditor a website and every step shows here as it happens.</p>}
      {phase !== 'idle' && (stage
        ? <WorkStory events={events} phase={phase} />
        : <FlatLedger lines={lines} phase={phase} step={step} stepsDone={stepsDone} />)}
    </>
  );
};

/** The run without the stage: the four steps, then every line with its clock time. */
const FlatLedger: React.FC<{ lines: readonly WorkLine[]; phase: AuditPhase; step: number; stepsDone: number }> = ({ lines, phase, step, stepsDone }) => (
  <>
    <ol className="ob-steps" aria-label="Audit steps">
      {STEP_LABELS.map((label, i) => {
        const state = i < stepsDone ? 'done' : phase === 'running' && i === step ? 'now' : 'todo';
        return (
          <li key={label} className={`ob-step ob-step--${state}`}>
            {label}
            <span className="ob-sr"> ({state === 'done' ? 'done' : state === 'now' ? 'in progress' : 'not started'})</span>
          </li>
        );
      })}
    </ol>
    {lines.length === 0 && <p className="ob-muted ob-work-empty">Starting…</p>}
    {lines.length > 0 && (
      <ol className="ob-ledger" aria-label="What the crew did">
        {lines.map((line) => (
          <li key={line.id} className={line.failed ? 'ob-line ob-line--failed' : 'ob-line'}>
            <CrewMark id={line.teammate} name={TEAMMATE_NAMES[line.teammate]} state="resting" size={20} decorative />
            <span className="ob-line-body">
              <b>{TEAMMATE_NAMES[line.teammate]}</b> {line.text}
              {line.evidence && <q className="ob-evidence">{line.evidence}</q>}
            </span>
            <time className="ob-time" dateTime={new Date(line.at).toISOString()}>
              {new Date(line.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </time>
          </li>
        ))}
      </ol>
    )}
  </>
);
