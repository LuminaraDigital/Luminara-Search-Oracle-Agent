import React from 'react';
import { CrewMark } from './Crew';
import { CREW_STATE_WORDS, STEP_LABELS, TEAMMATES, type AuditPhase, type CrewState, type TeammateId } from './orbitActivity';
import { STAGE_X, stageLiveLine, type Handoff } from './orbitStage';

/**
 * A gold comet between two teammates. It exists only for a real hand-off (the audit's event
 * stream moving from one teammate to the next); with no hand-off, or in Calm mode, it renders
 * nothing. The caller keys it by the hand-off id so each one plays once.
 */
export const Comet: React.FC<{ handoff: Handoff | null; animate: boolean }> = ({ handoff, animate }) => {
  if (!handoff || !animate) return null;
  const style = { '--x0': STAGE_X[handoff.from], '--x1': STAGE_X[handoff.to] } as React.CSSProperties;
  return <span className="ob-comet" style={style} aria-hidden="true" />;
};

/**
 * Mission control (plan section 5): the business as a planet horizon, the crew in orbit around
 * it, each with the one line state backs. Pure CSS and SVG. Speech, the numeral and the comet
 * come only from real state (see orbitStage.ts); the live region says the same in words.
 */
export const Stage: React.FC<{
  states: Record<TeammateId, CrewState>;
  speech: Partial<Record<TeammateId, string>>;
  phase: AuditPhase;
  stepsDone: number;
  pendingCount: number;
  handoff: Handoff | null;
  businessName: string;
  animate: boolean;
}> = ({ states, speech, phase, stepsDone, pendingCount, handoff, businessName, animate }) => {
  const names = Object.fromEntries(TEAMMATES.map((t) => [t.id, t.name])) as Record<TeammateId, string>;
  return (
    <section className="ob-stage" aria-label="Mission control">
      <svg className="ob-orbits" viewBox="0 0 600 300" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <ellipse cx="300" cy="330" rx="290" ry="250" />
        <ellipse cx="300" cy="330" rx="210" ry="170" />
      </svg>
      <div className="ob-planet" aria-hidden="true" />
      <Comet key={handoff?.id ?? 'none'} handoff={handoff} animate={animate} />
      <ul className="ob-stage-crew" aria-label="Your crew">
        {TEAMMATES.map((t) => (
          <li key={t.id} className={`ob-stage-cell ob-stage-cell--${t.id}`}>
            <CrewMark id={t.id} name={t.name} state={states[t.id]} size={56} stage count={t.id === 'fixer' ? pendingCount : 0} />
            <span className="ob-crew-name">{t.name}</span>
            <span className="ob-crew-state">{CREW_STATE_WORDS[states[t.id]]}</span>
            {speech[t.id] && <span className="ob-bubble">{speech[t.id]}</span>}
          </li>
        ))}
      </ul>
      <div className="ob-horizon">
        <p className="ob-eyebrow">{businessName}</p>
        {phase !== 'idle' && (
          <p className="ob-stage-progress">
            <span className="ob-serif ob-stage-numeral">{stepsDone}</span>
            <span className="ob-muted"> of {STEP_LABELS.length} steps</span>
          </p>
        )}
      </div>
      <p className="ob-sr" role="status" aria-live="polite">{stageLiveLine(names, CREW_STATE_WORDS, states, speech)}</p>
    </section>
  );
};
