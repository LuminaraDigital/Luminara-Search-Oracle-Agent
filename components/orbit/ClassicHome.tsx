import React from 'react';
import { CrewMark } from './Crew';
import { CREW_STATE_WORDS, TEAMMATES, type CrewState, type TeammateId } from './orbitActivity';

const CrewRow: React.FC<{ states: Record<TeammateId, CrewState>; say?: Partial<Record<TeammateId, string>> }> = ({ states, say }) => (
  <ul className="ob-crew-row" aria-label="Your crew">
    {TEAMMATES.map((t) => (
      <li key={t.id} className="ob-crew-cell">
        <CrewMark id={t.id} name={t.name} state={states[t.id]} />
        <span className="ob-crew-name">{t.name}</span>
        <span className="ob-crew-state">{CREW_STATE_WORDS[states[t.id]]}</span>
        {say?.[t.id] && <span className="ob-bubble">{say[t.id]}</span>}
      </li>
    ))}
  </ul>
);

/**
 * The Home without the stage (Worker flag ORBIT_STAGE off): the crew row, a "needs you" card when
 * requests wait, then whatever the shell puts after (the audit form and result).
 */
export const ClassicHome: React.FC<{
  states: Record<TeammateId, CrewState>;
  say: Partial<Record<TeammateId, string>>;
  openCount: number;
  onInbox: () => void;
  children: React.ReactNode;
}> = ({ states, say, openCount, onInbox, children }) => (
  <>
    <CrewRow states={states} say={say} />
    {openCount > 0 && (
      <section className="ob-card ob-card--needs" aria-label="Needs you">
        <p><b>{openCount === 1 ? 'One action is' : `${openCount} actions are`} waiting for your OK.</b> Nothing happens until you decide.</p>
        <button type="button" className="ob-btn ob-btn--gold" onClick={onInbox}>Open Inbox</button>
      </section>
    )}
    {children}
  </>
);
