import React, { useCallback, useState } from 'react';
import './orbit.css';
import { InstantAuditView, type InstantAuditOutcome } from '../audit/InstantAuditView';
import { McpApprovalDialog } from '../settings/McpApprovalDialog';
import { validateAuditTargetUrl } from '../../services/audit/auditTargetUrl';
import type { AgentActivityEvent } from '../../services/agentCore/types';
import type { BusinessDNA } from '../../types';
import { CrewMark } from './Crew';
import { ReceiptCard, type ReceiptData } from './ReceiptCard';
import { WorkPanel } from './WorkPanel';
import { CREW_STATE_WORDS, TEAMMATES, crewStates, hostOf, workLines, type AuditPhase, type TeammateId } from './orbitActivity';
import { actionQuestion, useActionRequests } from './useActionRequests';
import { focusAskInput, useDesktopFocusAsk, useDesktopNeedsYou } from '../../services/orbit/desktopBridge';

/**
 * The Orbit app shell (Track TM1, web only, behind ORBIT_SHELL): Home, Teammates and Inbox,
 * with the Work panel beside them. The Instant Audit itself is the classic engine, unchanged;
 * Orbit starts it, watches its events and ends it in a receipt.
 */

export type OrbitPlace = 'home' | 'teammates' | 'inbox';

export interface OrbitShellProps {
  dna: BusinessDNA | null;
  accountLabel: string | null;
  /** Open the classic workspace for this page view only (Orbit stays the default). */
  onOpenClassic: (target: 'chat' | 'workspace') => void;
  /** Leave Orbit on this device (?orbit=1 brings it back). */
  onLeaveOrbit: () => void;
  onSignOut: () => void;
}

type Audit = { key: number; url: string; events: AgentActivityEvent[]; phase: AuditPhase; outcome: InstantAuditOutcome | null };

const PLACES: Array<{ id: OrbitPlace; label: string }> = [
  { id: 'home', label: 'Home' },
  { id: 'teammates', label: 'Teammates' },
  { id: 'inbox', label: 'Inbox' },
];

export const OrbitShell: React.FC<OrbitShellProps> = ({ dna, accountLabel, onOpenClassic, onLeaveOrbit, onSignOut }) => {
  const [place, setPlace] = useState<OrbitPlace>('home');
  const [audit, setAudit] = useState<Audit | null>(null);
  const [reportShown, setReportShown] = useState(false);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const inbox = useActionRequests(true);
  useDesktopNeedsYou(inbox, (id) => { setPlace('inbox'); setReviewing(id); });
  useDesktopFocusAsk(focusAskInput);

  const startAudit = useCallback((url: string) => {
    setReportShown(false);
    setAudit((prev) => ({ key: (prev?.key ?? 0) + 1, url, events: [], phase: 'running', outcome: null }));
  }, []);
  const onActivity = useCallback((event: AgentActivityEvent) => {
    setAudit((prev) => (prev ? { ...prev, events: [...prev.events, event] } : prev));
  }, []);
  const onSettled = useCallback((outcome: InstantAuditOutcome) => {
    setAudit((prev) => (prev ? { ...prev, outcome, phase: outcome.kind === 'report' ? 'report' : 'no_report' } : prev));
  }, []);

  const phase: AuditPhase = audit?.phase ?? 'idle';
  const states = crewStates(audit?.events ?? [], phase);
  const openCount = inbox.open.length;

  return (
    <div className="ob-app">
      <a className="ob-skip" href="#ob-main">Skip to content</a>
      <aside className="ob-rail" aria-label="Orbit">
        <div className="ob-brand">
          <img src="/boot-mark.webp" width={32} height={32} alt="" decoding="async" />
          <b>Luminara</b>
        </div>
        <nav className="ob-nav" aria-label="Places">
          {PLACES.map((p) => (
            <button key={p.id} type="button" onClick={() => setPlace(p.id)} aria-current={place === p.id ? 'page' : undefined}>
              {p.label}
              {p.id === 'inbox' && openCount > 0 && <span className="ob-count">{openCount}<span className="ob-sr"> waiting</span></span>}
            </button>
          ))}
        </nav>
        <div className="ob-rail-foot">
          {accountLabel && <p className="ob-muted ob-account">{accountLabel}</p>}
          <button type="button" className="ob-link" onClick={() => onOpenClassic('workspace')}>All tools</button>
          <button type="button" className="ob-link" onClick={onLeaveOrbit}>Switch to classic</button>
          <button type="button" className="ob-link" onClick={onSignOut}>Log out</button>
        </div>
      </aside>

      <main id="ob-main" className="ob-main" tabIndex={-1}>
        {place === 'home' && (
          <Home
            audit={audit}
            states={states}
            openCount={openCount}
            dnaName={dna?.name}
            reportShown={reportShown}
            onStart={startAudit}
            onShowReport={() => setReportShown((v) => !v)}
            onReset={() => { setAudit(null); setReportShown(false); }}
            onInbox={() => setPlace('inbox')}
          />
        )}
        {place === 'teammates' && (
          <Teammates states={states} onAudit={() => setPlace('home')} onChat={() => onOpenClassic('chat')} />
        )}
        {place === 'inbox' && (
          <Inbox open={inbox.open} state={inbox.state} onReview={setReviewing} />
        )}

        {/* The classic audit engine runs here for the whole run, shown only when asked for. */}
        {audit && (
          <div className="ob-classic-audit" hidden={!(place === 'home' && reportShown)}>
            <InstantAuditView
              key={audit.key}
              dna={dna}
              initialUrl={audit.url}
              autoStart
              hostedRail="signed_in_hosted"
              onActivity={onActivity}
              onSettled={onSettled}
              showTour={false}
            />
          </div>
        )}
      </main>

      <WorkPanel events={audit?.events ?? []} phase={phase} url={audit?.url ?? null} />

      <nav className="ob-tabbar" aria-label="Places">
        {PLACES.map((p) => (
          <button key={p.id} type="button" onClick={() => setPlace(p.id)} aria-current={place === p.id ? 'page' : undefined}>
            {p.label}
            {p.id === 'inbox' && openCount > 0 && <span className="ob-count">{openCount}<span className="ob-sr"> waiting</span></span>}
          </button>
        ))}
      </nav>

      {reviewing && (
        <McpApprovalDialog
          requestId={reviewing}
          onClose={() => { setReviewing(null); void inbox.refresh(); }}
        />
      )}
    </div>
  );
};

const CrewRow: React.FC<{ states: Record<TeammateId, ReturnType<typeof crewStates>[TeammateId]>; say?: Partial<Record<TeammateId, string>> }> = ({ states, say }) => (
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

const Home: React.FC<{
  audit: Audit | null;
  states: ReturnType<typeof crewStates>;
  openCount: number;
  dnaName?: string;
  reportShown: boolean;
  onStart: (url: string) => void;
  onShowReport: () => void;
  onReset: () => void;
  onInbox: () => void;
}> = ({ audit, states, openCount, dnaName, reportShown, onStart, onShowReport, onReset, onInbox }) => {
  const [site, setSite] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const lines = workLines(audit?.events ?? []);
  const last = lines[lines.length - 1];
  const say: Partial<Record<TeammateId, string>> = audit?.phase === 'running' && last ? { [last.teammate]: last.text } : {};

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const err = validateAuditTargetUrl(site.trim());
    if (err) { setProblem(err); return; }
    setProblem(null);
    onStart(site.trim());
  };

  const receipt: ReceiptData | null = audit?.outcome?.kind === 'report' ? audit.outcome : null;

  return (
    <div className="ob-home">
      <h1 className="ob-sr">Home</h1>
      <CrewRow states={states} say={say} />

      {openCount > 0 && (
        <section className="ob-card ob-card--needs" aria-label="Needs you">
          <p><b>{openCount === 1 ? 'One action is' : `${openCount} actions are`} waiting for your OK.</b> Nothing happens until you decide.</p>
          <button type="button" className="ob-btn ob-btn--gold" onClick={onInbox}>Open Inbox</button>
        </section>
      )}

      {!audit && (
        <form className="ob-card ob-start" onSubmit={submit} aria-labelledby="ob-start-title" noValidate>
          <h2 id="ob-start-title" className="ob-serif">Give Auditor your website</h2>
          <p className="ob-muted">Auditor reads it the way search and AI answer engines do, and shows you what stops them recommending you.</p>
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
      )}

      <div role="status" className="ob-result">
      {audit?.phase === 'running' && (
        <section className="ob-card">
          <h2 className="ob-serif">Auditor is on {hostOf(audit.url)}</h2>
          <p className="ob-muted">Your crew has it from here. Every step shows in Watch it work as it happens.</p>
        </section>
      )}

      {receipt && (
        <>
          <ReceiptCard receipt={receipt} dnaName={dnaName} onShowReport={onShowReport} reportShown={reportShown} />
          <button type="button" className="ob-link" onClick={onReset}>Audit another site</button>
        </>
      )}

      {audit?.phase === 'no_report' && (
        <section className="ob-card">
          <h2 className="ob-serif">Auditor could not finish a report this time</h2>
          {audit.outcome?.kind === 'no_report' && audit.outcome.reason
            ? <p>{audit.outcome.reason}</p>
            : <p className="ob-muted">Not enough of the site could be measured for an honest report.</p>}
          <div className="ob-actions">
            <button type="button" className="ob-btn" onClick={onShowReport} aria-expanded={reportShown}>
              {reportShown ? 'Hide the details' : 'See what happened'}
            </button>
            <button type="button" className="ob-btn ob-btn--gold" onClick={onReset}>Try another site</button>
          </div>
        </section>
      )}
      </div>
    </div>
  );
};

const Teammates: React.FC<{ states: ReturnType<typeof crewStates>; onAudit: () => void; onChat: () => void }> = ({ states, onAudit, onChat }) => (
  <div className="ob-list-page">
    <h1 className="ob-serif">Teammates</h1>
    <ul className="ob-list">
      {TEAMMATES.map((t) => (
        <li key={t.id} className="ob-card ob-teammate">
          <CrewMark id={t.id} name={t.name} state={states[t.id]} />
          <div>
            <h2>{t.name} <span className="ob-crew-state">· {CREW_STATE_WORDS[states[t.id]]}</span></h2>
            <p className="ob-muted">{t.job}</p>
          </div>
          {t.id === 'auditor'
            ? <button type="button" className="ob-btn" onClick={onAudit}>Audit a site</button>
            : <button type="button" className="ob-btn" onClick={onChat}>Ask in chat</button>}
        </li>
      ))}
    </ul>
  </div>
);

const Inbox: React.FC<{
  open: ReturnType<typeof useActionRequests>['open'];
  state: ReturnType<typeof useActionRequests>['state'];
  onReview: (id: string) => void;
}> = ({ open, state, onReview }) => (
  <div className="ob-list-page">
    <h1 className="ob-serif">Inbox</h1>
    {state === 'error' && <p className="ob-warn" role="alert">The Inbox could not load. It tries again every minute.</p>}
    {open.length === 0 && state !== 'error' && (
      <p className="ob-muted">
        {state === 'ready'
          ? 'Inbox zero. When a teammate or a connected agent wants to change your site or run something on your behalf, it waits here for your OK.'
          : 'Loading…'}
      </p>
    )}
    {open.length > 0 && (
      <ul className="ob-list">
        {open.map((row) => (
          <li key={row.id} className="ob-card ob-card--needs ob-request">
            <div>
              <h2>{actionQuestion(row)}</h2>
              <p className="ob-muted">
                Asked {new Date(row.created_at).toLocaleString()} · expires {new Date(row.expires_at).toLocaleString()}
              </p>
            </div>
            <button type="button" className="ob-btn ob-btn--gold" onClick={() => onReview(row.id)}>Review</button>
          </li>
        ))}
      </ul>
    )}
  </div>
);
