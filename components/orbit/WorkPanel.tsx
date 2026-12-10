import React from 'react';
import type { AgentActivityEvent } from '../../services/agentCore/types';
import { CrewMark } from './Crew';
import { STEP_LABELS, TEAMMATES, hostOf, stepReached, workLines, type AuditPhase } from './orbitActivity';

/**
 * "Watch it work" (plan 4.4): the audit's own events as a ledger, newest at the bottom. Every
 * line is an event the crew sent; nothing here is written for effect.
 */
export const WorkPanel: React.FC<{ events: readonly AgentActivityEvent[]; phase: AuditPhase; url: string | null }> = ({
  events, phase, url,
}) => {
  const lines = workLines(events);
  const step = stepReached(events);
  const names = Object.fromEntries(TEAMMATES.map((t) => [t.id, t.name]));
  // A finished report covers every step; otherwise the count is the step the events reached.
  const stepsDone = phase === 'report' ? STEP_LABELS.length : phase === 'idle' ? 0 : step;

  return (
    <aside className={`ob-work ob-work--${phase}`} aria-labelledby="ob-work-title">
      <header className="ob-work-head">
        <p className="ob-eyebrow">Watch it work</p>
        <h2 id="ob-work-title" className="ob-serif">{url ? hostOf(url) : 'Nothing running'}</h2>
        {phase !== 'idle' && (
          <p className="ob-progress" aria-live="polite">
            <span className="ob-numeral ob-serif">{stepsDone}</span>
            <span> of {STEP_LABELS.length} steps{phase === 'running' ? ` · ${STEP_LABELS[step]}` : ''}</span>
          </p>
        )}
      </header>
      {phase !== 'idle' && (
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
      )}
      {lines.length === 0 ? (
        <p className="ob-muted ob-work-empty">
          {phase === 'idle' ? 'Give Auditor a website and every step shows here as it happens.' : 'Starting…'}
        </p>
      ) : (
        <ol className="ob-ledger" aria-label="What the crew did">
          {lines.map((line) => (
            <li key={line.id} className={line.failed ? 'ob-line ob-line--failed' : 'ob-line'}>
              <CrewMark id={line.teammate} name={names[line.teammate]} state="resting" size={20} decorative />
              <span className="ob-line-body">
                <b>{names[line.teammate]}</b> {line.text}
                {line.evidence && <q className="ob-evidence">{line.evidence}</q>}
              </span>
              <time className="ob-time" dateTime={new Date(line.at).toISOString()}>
                {new Date(line.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
              </time>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
};
