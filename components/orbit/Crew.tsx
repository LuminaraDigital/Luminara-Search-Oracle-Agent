import React from 'react';
import { CREW_STATE_WORDS, type CrewState, type TeammateId } from './orbitActivity';

/**
 * A crew character (plan section 5): a gold shape with a two-mark face. TM1 draws them static;
 * the state shows as a ring style and always as words, never by colour or motion alone.
 * Auditor is a lens, Fixer a faceted diamond, Coach a four-point star. Eyes are short bars, not dots.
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

/** `decorative` hides the mark from screen readers where the text beside it already names the teammate. */
export const CrewMark: React.FC<{ id: TeammateId; name: string; state: CrewState; size?: number; decorative?: boolean }> = ({
  id, name, state, size = 48, decorative = false,
}) => (
  <span
    className={`ob-crew ob-crew--${state}`}
    {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': `${name}, ${CREW_STATE_WORDS[state]}` })}
  >
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      {SHAPES[id]}
      <rect x="19" y={EYE_Y[id]} width="2.6" height="6" rx="1.3" className="ob-eye" />
      <rect x="26.4" y={EYE_Y[id]} width="2.6" height="6" rx="1.3" className="ob-eye" />
    </svg>
  </span>
);
