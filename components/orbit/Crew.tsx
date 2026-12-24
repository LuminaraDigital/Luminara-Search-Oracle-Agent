import React from 'react';
import { CREW_STATE_WORDS, type CrewState, type TeammateId } from './orbitActivity';

const portraits = { auditor: 'audit', fixer: 'fixer', coach: 'oracle' };

/** `decorative` hides the mark from screen readers where the text beside it already names the teammate. */
export const CrewMark: React.FC<{
  id: TeammateId;
  name: string;
  state: CrewState;
  size?: number;
  decorative?: boolean;
  /** Enable state motion on the stage. */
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
      <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
        <image width="64" height="64" href={'/crew/' + portraits[id] + '.webp'} />
      </svg>
      {waiting > 0 && <span className="ob-crew-count" aria-hidden="true">{waiting}</span>}
    </span>
  );
};
