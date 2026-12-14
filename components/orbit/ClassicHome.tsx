import React, { useState } from 'react';
import { validateAuditTargetUrl } from '../../services/audit/auditTargetUrl';
import { CrewMark } from './Crew';
import { AUDIT_PROMISE, CREW_STATE_WORDS, TEAMMATES, type CrewState, type TeammateId } from './orbitActivity';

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

export interface StartFormState {
  site: string;
  setSite: (site: string) => void;
  problem: string | null;
  submit: (e: React.FormEvent) => void;
}

/**
 * What the audit form holds. Home owns it, not the form: the form is not drawn while an audit is
 * on screen, and the website typed before stays in the box when "Audit another site" brings it back.
 */
export function useStartForm(initialUrl: string | undefined, onStart: (url: string) => void): StartFormState {
  const [site, setSite] = useState(initialUrl ?? '');
  const [problem, setProblem] = useState<string | null>(null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const err = validateAuditTargetUrl(site.trim());
    if (err) { setProblem(err); return; }
    setProblem(null);
    onStart(site.trim());
  };
  return { site, setSite, problem, submit };
}

/** The audit form of the Home without the stage. With the stage on, the command bar takes the website. */
export const StartForm: React.FC<{ form: StartFormState }> = ({ form: { site, setSite, problem, submit } }) => {
  return (
    <form className="ob-card ob-start" onSubmit={submit} aria-labelledby="ob-start-title" noValidate>
      <h2 id="ob-start-title" className="ob-serif">Give Auditor your website</h2>
      <p className="ob-muted">{AUDIT_PROMISE}</p>
      <div className="ob-field">
        <label htmlFor="ob-site" className="ob-sr">Your website</label>
        <input
          id="ob-site"
          type="text"
          inputMode="url"
          autoComplete="url"
          placeholder="yourbusiness.com"
          value={site}
          onChange={(e) => setSite(e.target.value)}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? 'ob-site-problem' : undefined}
        />
        <button type="submit" className="ob-btn ob-btn--gold">Start the audit</button>
      </div>
      {problem && <p id="ob-site-problem" className="ob-warn" role="alert">{problem}</p>}
    </form>
  );
};

/**
 * The Home without the stage (Worker flag ORBIT_STAGE off): the crew row, a "needs you" card when
 * requests wait, then whatever the shell puts after (the audit form above and the result).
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
