import React from 'react';
import { CREW_STATE_WORDS, type CrewState, type TeammateId } from './orbitActivity';

/**
 * A crew character (plan section 5): a gold shape with a two-mark face. The state shows as a ring
 * style and always as words, never by colour or motion alone.
 * Auditor is a lens, Fixer a faceted diamond, Coach a four-point star.
 *
 * Without `stage` (TM1) the eyes are short bars and nothing moves. With `stage` (TM1.5) each
 * character has eyes of its own (Auditor slits, Fixer slanted slits, Coach small crescents) and
 * moves by state in CSS (transforms and opacity only; see orbit.css, `.ob-app--stage`).
 */
const SHAPES: Record<TeammateId, React.ReactNode> = {
  auditor: (
    <>
      <circle cx="24" cy="24" r="15" className="ob-body" />
      <circle cx="24" cy="24" r="19.5" className="ob-lens-ring" />
    </>
  ),
  fixer: <path d="M24 6 L40 20 L24 42 L8 20 Z M8 20 H40 M17 20 L24 6 L31 20" className="ob-body ob-facets" />,
  coach: <path d="M24 5 C26 18 30 22 43 24 C30 26 26 30 24 43 C22 30 18 26 5 24 C18 22 22 18 24 5 Z" className="ob-body" />,
};

const EYE_Y: Record<TeammateId, number> = { auditor: 21, fixer: 22, coach: 21 };

const STAGE_EYES: Record<TeammateId, React.ReactNode> = {
  auditor: (
    <>
      <rect x="16.5" y="22.4" width="6.5" height="1.8" rx="0.9" className="ob-eye" />
      <rect x="25" y="22.4" width="6.5" height="1.8" rx="0.9" className="ob-eye" />
    </>
  ),
  fixer: (
    <>
      <path d="M17 21.2 L22.4 23.4" className="ob-eye-line" />
      <path d="M31 21.2 L25.6 23.4" className="ob-eye-line" />
    </>
  ),
  coach: (
    <>
      <path d="M18 23.6 Q20.3 20.2 22.6 23.6" className="ob-eye-line" />
      <path d="M25.4 23.6 Q27.7 20.2 30 23.6" className="ob-eye-line" />
    </>
  ),
};

/** `decorative` hides the mark from screen readers where the text beside it already names the teammate. */
export const CrewMark: React.FC<{
  id: TeammateId;
  name: string;
  state: CrewState;
  size?: number;
  decorative?: boolean;
  /** TM1.5: per-character eyes and state motion. */
  stage?: boolean;
  /** Open requests waiting on the owner: shown beside a "needs you" mark and named in its label. */
  count?: number;
}> = ({ id, name, state, size = 48, decorative = false, stage = false, count = 0 }) => {
  const waiting = state === 'needs' && count > 0 ? count : 0;
  return (
    <span
      className={`ob-crew ob-crew--${state}${stage ? ` ob-crew--${id}` : ''}`}
      {...(decorative
        ? { 'aria-hidden': true }
        : { role: 'img', 'aria-label': `${name}, ${CREW_STATE_WORDS[state]}${waiting ? `, ${waiting} waiting` : ''}` })}
    >
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
        {SHAPES[id]}
        {stage ? STAGE_EYES[id] : (
          <>
            <rect x="19" y={EYE_Y[id]} width="2.6" height="6" rx="1.3" className="ob-eye" />
            <rect x="26.4" y={EYE_Y[id]} width="2.6" height="6" rx="1.3" className="ob-eye" />
          </>
        )}
      </svg>
      {waiting > 0 && <span className="ob-crew-count" aria-hidden="true">{waiting}</span>}
    </span>
  );
};
