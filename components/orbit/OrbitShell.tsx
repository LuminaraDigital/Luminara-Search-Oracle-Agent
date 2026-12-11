import React, { useCallback, useEffect, useMemo, useState } from 'react';
import './orbit.css';
import './orbitStage.css';
import './orbitTelegram.css';
import { InstantAuditView, type InstantAuditOutcome } from '../audit/InstantAuditView';
import { McpApprovalDialog } from '../settings/McpApprovalDialog';
import { validateAuditTargetUrl } from '../../services/audit/auditTargetUrl';
import type { AgentActivityEvent } from '../../services/agentCore/types';
import type { BusinessDNA } from '../../types';
import { CrewMark } from './Crew';
import { CommandBar } from './CommandBar';
import { DecisionCard } from './DecisionCard';
import { ReceiptCard, type ReceiptData } from './ReceiptCard';
import { Stage } from './Stage';
import { WorkPanel } from './WorkPanel';
import { WeekTiles, useWeekTiles, type WeekSync } from './WeekTiles';
import { liveHandoff, stageCrewStates, stageSpeech, stepsDone, type WeekTile } from './orbitStage';
import { useOrbitMotion } from './orbitMotion';
import { telegramMotionFocus, type OrbitLaunch } from '../../services/orbit/orbitTelegram';
import { CREW_STATE_WORDS, TEAMMATES, crewStates, hostOf, workLines, type AuditPhase, type TeammateId } from './orbitActivity';
import { actionWording } from '../../services/orbit/actionWording';
import { useActionRequests, type ActionRequestRow } from './useActionRequests';
import { focusAskInput, useDesktopFocusAsk, useDesktopNeedsYou } from '../../services/orbit/desktopBridge';
import { RulesPanel } from './RulesPanel';

/**
 * The Orbit app shell (Track TM1, web only, behind ORBIT_SHELL): Home, Teammates and Inbox,
 * with the Work panel beside them. The Instant Audit itself is the classic engine, unchanged;
 * Orbit starts it, watches its events and ends it in a receipt.
 */

const NO_EVENTS: readonly AgentActivityEvent[] = [];

export type OrbitPlace = 'home' | 'teammates' | 'inbox';

export interface OrbitShellProps {
  dna: BusinessDNA | null;
  accountLabel: string | null;
  /** Open the classic workspace for this page view only (Orbit stays the default). */
  onOpenClassic: (target: 'chat' | 'workspace') => void;
  /** Leave Orbit on this device (?orbit=1 brings it back). */
  onLeaveOrbit: () => void;
  onSignOut: () => void;
  /** TM1.5 (Worker flag ORBIT_STAGE): mission-control stage, command bar, week tiles, motion, seal, decision cards. Off: exactly TM1. */
  stage?: boolean;
  /**
   * TM2: the Mini App. Adds Telegram's safe areas, lets only one character move, sends the receipt link
   * through the SDK's link API, and never offers a way to pay outside Telegram Stars.
   */
  inTelegram?: boolean;
  /** Where a bot button asked the Mini App to open (?orbit_open=), when inside Telegram. */
  launch?: OrbitLaunch | null;
  /** A site the bot link carried (startapp=audit_<domain>), put in the audit box. */
  initialAuditUrl?: string;
}

type Audit = { key: number; url: string; events: AgentActivityEvent[]; phase: AuditPhase; outcome: InstantAuditOutcome | null };

const PLACES: Array<{ id: OrbitPlace; label: string }> = [
  { id: 'home', label: 'Home' },
  { id: 'teammates', label: 'Teammates' },
  { id: 'inbox', label: 'Inbox' },
];

export const OrbitShell: React.FC<OrbitShellProps> = ({
  dna, accountLabel, onOpenClassic, onLeaveOrbit, onSignOut, stage = false, inTelegram = false, launch = null, initialAuditUrl,
}) => {
  const [place, setPlace] = useState<OrbitPlace>(launch === 'inbox' ? 'inbox' : 'home');
  const [audit, setAudit] = useState<Audit | null>(null);
  const [reportShown, setReportShown] = useState(false);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const inbox = useActionRequests(true);
  const motion = useOrbitMotion(stage);
  const week = useWeekTiles(stage);
  const [workOpen, setWorkOpen] = useState(false);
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
  const openCount = inbox.open.length;
  const auditStates = crewStates(audit?.events ?? NO_EVENTS, phase);
  const states = stage ? stageCrewStates(auditStates, openCount) : auditStates;

  const watchLive = useCallback(() => {
    setWorkOpen(true);
    // The panel may only just have been shown: focus it after it paints.
    window.requestAnimationFrame(() => {
      const panel = document.getElementById('ob-work');
      panel?.scrollIntoView?.({ block: 'nearest' });
      panel?.focus();
    });
  }, []);

  // A bot's "Watch" button opens the Work panel once, after the first paint.
  useEffect(() => {
    if (launch === 'work') watchLive();
  }, [launch, watchLive]);

  const focus = inTelegram ? telegramMotionFocus(states) : null;

  return (
    <div
      className={`ob-app${stage ? ' ob-app--stage' : ''}${motion.calm ? ' ob-app--calm' : ''}${motion.hidden ? ' ob-app--hidden' : ''}${inTelegram ? ' ob-app--tg' : ''}`}
      {...(inTelegram ? { 'data-tg-focus': focus ?? 'none' } : {})}
    >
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
          {stage && (
            <button type="button" role="switch" aria-checked={motion.calm} className="ob-link ob-calm" onClick={() => motion.setCalm(!motion.calm)}>
              Calm mode: {motion.calm ? 'on' : 'off'}
            </button>
          )}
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
            initialUrl={initialAuditUrl}
            inTelegram={inTelegram}
            reportShown={reportShown}
            stage={stage ? { animate: motion.animate, open: inbox.open, inboxState: inbox.state, tiles: week.tiles, sync: week.sync, onShowMe: setReviewing, onDecided: () => void inbox.refresh() } : undefined}
            onStart={startAudit}
            onShowReport={() => setReportShown((v) => !v)}
            onReset={() => { setAudit(null); setReportShown(false); }}
            onInbox={() => setPlace('inbox')}
          />
        )}
        {place === 'teammates' && (
          <Teammates stage={stage} states={states} onAudit={() => setPlace('home')} onChat={() => onOpenClassic('chat')} />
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

        {stage && (
          <CommandBar
            busyHost={audit?.phase === 'running' ? hostOf(audit.url) : null}
            onAudit={(url) => { setPlace('home'); startAudit(url); }}
            onFix={() => onOpenClassic('workspace')}
            onPlan={() => onOpenClassic('chat')}
            onWatch={watchLive}
          />
        )}
      </main>

      <WorkPanel
        events={audit?.events ?? NO_EVENTS}
        phase={phase}
        url={audit?.url ?? null}
        stage={stage ? { animate: motion.animate, forced: workOpen, tiles: week.tiles, sync: week.sync } : undefined}
      />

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

/** What Home needs for the TM1.5 stage and decision cards. Absent: Home is exactly TM1. */
interface HomeStage {
  animate: boolean;
  open: ReturnType<typeof useActionRequests>['open'];
  inboxState: ReturnType<typeof useActionRequests>['state'];
  tiles: readonly WeekTile[];
  sync: WeekSync;
  onShowMe: (id: string) => void;
  onDecided: () => void;
}

const MAX_DECISIONS = 3;

const Home: React.FC<{
  audit: Audit | null;
  states: ReturnType<typeof crewStates>;
  openCount: number;
  dnaName?: string;
  initialUrl?: string;
  inTelegram: boolean;
  reportShown: boolean;
  stage?: HomeStage;
  onStart: (url: string) => void;
  onShowReport: () => void;
  onReset: () => void;
  onInbox: () => void;
}> = ({ audit, states, openCount, dnaName, initialUrl, inTelegram, reportShown, stage, onStart, onShowReport, onReset, onInbox }) => {
  const [site, setSite] = useState(initialUrl ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  // A decided card stays until "Got it", even after the next Inbox read no longer lists it.
  const [pinned, setPinned] = useState<Record<string, ActionRequestRow>>({});
  const lines = useMemo(() => workLines(audit?.events ?? NO_EVENTS), [audit?.events]);
  const last = lines[lines.length - 1];
  const say: Partial<Record<TeammateId, string>> = audit?.phase === 'running' && last ? { [last.teammate]: last.text } : {};

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const err = validateAuditTargetUrl(site.trim());
    if (err) { setProblem(err); return; }
    setProblem(null);
    onStart(site.trim());
  };

  const cards = stage ? [...stage.open, ...Object.values(pinned).filter((p) => !stage.open.some((o) => o.id === p.id))] : [];

  const receipt: ReceiptData | null = audit?.outcome?.kind === 'report' ? audit.outcome : null;

  return (
    <div className="ob-home">
      <h1 className="ob-sr">Home</h1>
      {stage ? (
        <>
          <Stage
            states={states}
            speech={stageSpeech(audit?.events ?? NO_EVENTS, audit?.phase ?? 'idle', openCount)}
            phase={audit?.phase ?? 'idle'}
            stepsDone={stepsDone(audit?.events ?? NO_EVENTS, audit?.phase ?? 'idle')}
            pendingCount={openCount}
            handoff={liveHandoff(audit?.events ?? NO_EVENTS, audit?.phase ?? 'idle')}
            businessName={dnaName || (audit ? hostOf(audit.url) : 'Your business')}
            animate={stage.animate}
          />
          {stage.inboxState === 'error' && <p className="ob-warn" role="alert">I could not check your Inbox just now. I will try again in a minute.</p>}
          {cards.slice(0, MAX_DECISIONS).map((row) => (
            <DecisionCard
              key={row.id}
              row={row}
              first={row.id === stage.open[0]?.id}
              onShowMe={stage.onShowMe}
              onSettled={(r) => setPinned((p) => ({ ...p, [r.id]: r }))}
              onDecided={() => {
                setPinned((p) => Object.fromEntries(Object.entries(p).filter(([id]) => id !== row.id)));
                stage.onDecided();
              }}
            />
          ))}
          {cards.length > MAX_DECISIONS && (
            <button type="button" className="ob-link" onClick={onInbox}>{cards.length - MAX_DECISIONS} more waiting in your Inbox</button>
          )}
        </>
      ) : (
        <CrewRow states={states} say={say} />
      )}

      {!stage && openCount > 0 && (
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
          <ReceiptCard receipt={receipt} dnaName={dnaName} onShowReport={onShowReport} reportShown={reportShown} stage={Boolean(stage)} inTelegram={inTelegram} />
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

      {stage && <div className="ob-week-home"><WeekTiles tiles={stage.tiles} sync={stage.sync} /></div>}
    </div>
  );
};

const Teammates: React.FC<{ stage: boolean; states: ReturnType<typeof crewStates>; onAudit: () => void; onChat: () => void }> = ({ stage, states, onAudit, onChat }) => (
  <div className="ob-list-page">
    <h1 className="ob-serif">Teammates</h1>
    <ul className="ob-list">
      {TEAMMATES.map((t) => (
        <li key={t.id} className="ob-card ob-teammate">
          <CrewMark id={t.id} name={t.name} state={states[t.id]} stage={stage} />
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
    <RulesPanel />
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
              <h2>{actionWording(row.tool_name).question}</h2>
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
