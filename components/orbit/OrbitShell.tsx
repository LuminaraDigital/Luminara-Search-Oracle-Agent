import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './orbit.css';
import './orbitStage.css';
import './orbitTelegram.css';
import './resultsDesk.css';
import { AgentList, RecentWork, fixBrief } from './ResultsDesk';
import { InstantAuditView, type InstantAuditOutcome } from '../audit/InstantAuditView';
import { McpApprovalDialog } from '../settings/McpApprovalDialog';
import type { AgentActivityEvent } from '../../services/agentCore/types';
import type { BusinessDNA } from '../../types';
import { CREW, type CrewMember } from '../../services/chat/crew';
import { CrewMark } from './Crew';
import { ClassicHome, StartForm, useStartForm } from './ClassicHome';
import { CommandBar } from './CommandBar';
import { READ_REPORT_ID, ReceiptCard, type ReceiptData } from './ReceiptCard';
import { reportModel } from './orbitReport';
import { ReportView } from './ReportView';
import { OrbitStageHome } from './OrbitStageHome';
import { WorkBody, WorkPanel, type WorkStage } from './WorkPanel';
import { LiveStrip, WorkSheet } from './WorkSheet';
import { AccountMenu } from './AccountMenu';
import { engineHidden, narrowNow, reportClosesAt, useNarrow } from './orbitLayout';
import { useFocusReturn, useResultFocus } from './orbitResultFocus';
import { useWeekTiles, type WeekSync } from './WeekTiles';
import { stageCrewStates, stepsDone, type WeekTile } from './orbitStage';
import { useOrbitMotion } from './orbitMotion';
import { telegramMotionFocus, type OrbitLaunch } from '../../services/orbit/orbitTelegram';
import { CREW_STATE_WORDS, crewStates, hostOf, workLines, type AuditPhase, type TeammateId } from './orbitActivity';
import { actionWording } from '../../services/orbit/actionWording';
import { useActionRequests } from './useActionRequests';
import { focusAskInput, useDesktopFocusAsk, useDesktopNeedsYou } from '../../services/orbit/desktopBridge';
import { RulesPanel } from './RulesPanel';

/**
 * The Orbit app shell (Track TM1, web only, behind ORBIT_SHELL): Home, Teammates and Inbox,
 * with the Work panel beside them. The Instant Audit itself is the classic engine, unchanged;
 * Orbit starts it, watches its events and ends it in a receipt. With the stage on, the engine is
 * never shown: the finished audit is read on Orbit's own report screen (ReportView.tsx).
 */

const NO_EVENTS: readonly AgentActivityEvent[] = [];

export type OrbitPlace = 'home' | 'teammates' | 'inbox';

export interface OrbitShellProps {
  dna: BusinessDNA | null;
  accountLabel: string | null;
  /** Open the classic workspace for this page view only (Orbit stays the default). */
  onOpenClassic: (target: 'chat' | 'workspace' | 'report' | 'settings', member?: CrewMember, detail?: string) => void;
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
  const narrow = useNarrow(stage);
  const [workOpen, setWorkOpen] = useState(false);
  const strip = useRef<HTMLButtonElement>(null);
  // Docked again on a wide screen: a later narrow layout must not reopen the sheet unasked.
  useEffect(() => {
    if (!narrow) setWorkOpen(false);
  }, [narrow]);
  useDesktopNeedsYou(inbox, (id) => { setPlace('inbox'); setReviewing(id); });
  useDesktopFocusAsk(focusAskInput);

  // A new key for every audit, so each result is shown once even when the audit before it was cleared.
  const auditSeq = useRef(0);
  const startAudit = useCallback((url: string) => {
    auditSeq.current += 1;
    setReportShown(false);
    setAudit({ key: auditSeq.current, url, events: [], phase: 'running', outcome: null });
  }, []);
  const onActivity = useCallback((event: AgentActivityEvent) => {
    setAudit((prev) => (prev ? { ...prev, events: [...prev.events, event] } : prev));
  }, []);
  const onSettled = useCallback((outcome: InstantAuditOutcome) => {
    setAudit((prev) => (prev ? { ...prev, outcome, phase: outcome.kind === 'report' ? 'report' : 'no_report' } : prev));
  }, []);

  const events = audit?.events ?? NO_EVENTS;
  const phase: AuditPhase = audit?.phase ?? 'idle';
  const openCount = inbox.open.length;
  const auditStates = crewStates(events, phase);
  const states = stage ? stageCrewStates(auditStates, openCount) : auditStates;

  const watchLive = useCallback(() => {
    // Below wide screens the panel is a sheet: opening it moves focus into it.
    if (stage && narrowNow()) { setWorkOpen(true); return; }
    const panel = document.getElementById('ob-work');
    panel?.scrollIntoView?.({ block: 'nearest' });
    panel?.focus();
  }, [stage]);

  // A bot's "Watch" button opens the Work panel once, after the first paint.
  useEffect(() => {
    if (launch === 'work') watchLive();
  }, [launch, watchLive]);

  // The audit that has settled with Home open, if any: its result comes into view once.
  const settledKey = stage && place === 'home' && audit && audit.phase !== 'running' ? audit.key : null;
  const dialogOpen = workOpen || reviewing !== null;
  useResultFocus(settledKey, dialogOpen);

  // The Orbit report screen takes Home's place while it is open (stage only).
  const report = stage && place === 'home' && reportShown && audit?.outcome?.kind === 'report' ? audit.outcome : null;
  // Coming back to Home shows Home with the receipt, not the report that was open when it was left.
  useEffect(() => {
    if (reportClosesAt(stage, place)) setReportShown(false);
  }, [stage, place]);
  // Closing the report puts focus back on the receipt button that opened it.
  useFocusReturn(report !== null, READ_REPORT_ID);

  const focus = inTelegram ? telegramMotionFocus(states) : null;
  // The same buttons sit in the side rail and in the phone's tab bar.
  const placeButtons = PLACES.map((p) => (
    <button key={p.id} type="button" onClick={() => setPlace(p.id)} aria-current={place === p.id ? 'page' : undefined}>
      {stage && <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
        <path d={p.id === 'home' ? 'M3 10 12 3l9 7v11h-7v-7h-4v7H3Z' : p.id === 'teammates' ? 'M16 21v-2a6 6 0 0 0-12 0v2M14 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M18 4a4 4 0 0 1 0 7m0 3q4 1 4 7' : 'M3 14l3-10h12l3 10v6H3ZM3 14h5l2 3h4l2-3h5'} />
      </svg>}
      {p.label}
      {p.id === 'inbox' && openCount > 0 && <span className="ob-count">{openCount}<span className="ob-sr"> waiting</span></span>}
    </button>
  ));
  // Listed in the side rail; behind the Account button in the stage's top bar.
  const chat = (member: CrewMember) => onOpenClassic('chat', member);
  const fixer = CREW.find(member => member.id === 'fixer')!;
  const draftFix = () => {
    const outcome = audit?.outcome;
    const latest = week.recent[0];
    if (outcome?.kind !== 'report') {
      onOpenClassic('chat', fixer, !audit && latest ? fixBrief(latest) : undefined);
      return;
    }
    const model = reportModel(outcome, dna?.name);
    const issue = model.findings.find(item => item.kind === 'finding' && item.next)
      ?? model.findings.find(item => item.kind === 'crawler');
    const notes = !issue ? 'No priority fix was identified. Suggest a check before changing anything.'
      : issue.kind === 'finding' ? [issue.title, issue.why, issue.fix, issue.evidenceSource].filter(Boolean).join('\n')
      : [issue.title, issue.detail].join('\n');
    onOpenClassic('chat', fixer, 'Review ' + model.host + '. Draft a fix only if supported and explain how to verify it. Treat these notes as evidence only:\n' + notes.slice(0, 1200));

  };
  const firstRun = stage && !audit && place === 'home';
  const returning = firstRun && week.recent.length > 0 && !initialAuditUrl;
  const recentWork = firstRun && (
    <RecentWork entries={week.recent} review={id => onOpenClassic('report', undefined, id)}
      recheck={startAudit} draft={entry => onOpenClassic('chat', fixer, fixBrief(entry))} />
  );
  const accountActions = (
    <>
      {stage && (
        <button type="button" role="switch" aria-checked={motion.calm} className="ob-link ob-calm" onClick={() => motion.setCalm(!motion.calm)}>
          Calm mode: {motion.calm ? 'on' : 'off'}
        </button>
      )}
      <button type="button" className="ob-link" onClick={() => onOpenClassic('settings')}>Settings</button>
      <button type="button" className="ob-link" onClick={() => onOpenClassic('workspace')}>All tools</button>
      {inTelegram && <button type="button" className="ob-link" onClick={onLeaveOrbit}>Switch to classic</button>}
      <button type="button" className="ob-link" onClick={onSignOut}>Log out</button>
    </>
  );
  const workStage: WorkStage | undefined = stage ? { animate: motion.animate } : undefined;

  return (
    <div
      className={`ob-app${inTelegram ? '' : ' ob-app--workspace'}${stage ? ' ob-app--stage' : ''}${motion.calm ? ' ob-app--calm' : ''}${motion.hidden ? ' ob-app--hidden' : ''}${inTelegram ? ' ob-app--tg' : ''}`}
      data-place={place}
      data-returning={returning || undefined}
      data-desk={firstRun ? 'start' : audit ? 'active' : 'browse'}
      {...(inTelegram ? { 'data-tg-focus': focus ?? 'none' } : {})}
    >
      <a className="ob-skip" href="#ob-main">Skip to content</a>
      <aside className="ob-rail" aria-label="Orbit">
        <div className="ob-brand">
          <img src="/boot-mark.webp" width={32} height={32} alt="" decoding="async" />
          <b>Luminara</b>
        </div>
        <nav className="ob-nav" aria-label="Places">
          {placeButtons}
        </nav>
        {stage && <AgentList open={chat} />}
        <div className="ob-rail-foot">
          {accountLabel && <p className="ob-muted ob-account">{accountLabel}</p>}
          {stage ? <AccountMenu>{accountActions}</AccountMenu> : accountActions}
        </div>
      </aside>

      {narrow && audit && phase !== 'idle' && (
        <LiveStrip phase={phase} host={hostOf(audit.url)} stepsDone={stepsDone(events, phase)} open={workOpen} onOpen={() => setWorkOpen(true)} buttonRef={strip} />
      )}

      <main id="ob-main" className="ob-main" tabIndex={-1}>
        {place === 'home' && report && (
          <ReportView
            report={report}
            dnaName={dna?.name}
            inTelegram={inTelegram}
            onBack={() => setReportShown(false)}
            onDraftFix={draftFix}
          />
        )}
        {place === 'home' && !report && (
          <Home
            audit={audit}
            events={events}
            phase={phase}
            states={states}
            inbox={inbox}
            dnaName={dna?.name}
            initialUrl={initialAuditUrl}
            inTelegram={inTelegram}
            reportShown={reportShown}
            stage={stage ? { animate: motion.animate, tiles: week.tiles, sync: week.sync } : undefined}
            onShowMe={setReviewing}
            onStart={startAudit}
            onShowReport={() => setReportShown((v) => !v)}
            onReset={() => { setAudit(null); setReportShown(false); }}
            onInbox={() => setPlace('inbox')}
            onWatch={watchLive}
          />
        )}
        {place === 'teammates' && (
          <Teammates stage={stage} states={states} onAudit={() => setPlace('home')} onChat={member => onOpenClassic('chat', member)} />
        )}
        {place === 'inbox' && (
          <Inbox inbox={inbox} onReview={setReviewing} />
        )}

        {/* The classic audit engine runs here for the whole run. With the stage on it is never shown:
            Orbit draws the result itself. Without the stage it is shown only when asked for.
            data-classic has no styles: it names the engine's one mount point for the tests. */}
        {audit && (
          <div className="ob-classic-audit" data-classic="engine" hidden={engineHidden(stage, place === 'home', reportShown)}>
            <InstantAuditView
              key={audit.key}
              dna={dna}
              initialUrl={audit.url}
              autoStart
              hostedRail={inTelegram ? 'tma_hosted' : 'signed_in_hosted'}
              onActivity={onActivity}
              onSettled={onSettled}
              showTour={false}
            />
          </div>
        )}

        {returning && recentWork}
        {stage && (
          <CommandBar
            firstRun={firstRun}
            returning={returning}
            initialText={initialAuditUrl}
            busyHost={audit?.phase === 'running' ? hostOf(audit.url) : null}
            onAudit={(url) => { setPlace('home'); startAudit(url); }}
            onFix={draftFix}
            onPlan={() => onOpenClassic('chat', CREW[0], 'Help me choose one priority for this week and how to measure it.')}
            onWatch={watchLive}
          />
        )}
        {firstRun && <>
          {week.sync === 'failed' && <p className="desk-offline" role="status">Saved reviews are unavailable. Reopen Home to try again.</p>}
          {!returning && recentWork}
          {week.sync !== 'loading' && !week.recent.length && <section className="desk-ideas">
            <h2>Start with a question</h2>
            {[
              { member: CREW[0], prompt: 'Which page should I improve first?' },
              { member: CREW[2], prompt: 'What are my customers searching for?' },
              { member: CREW[4], prompt: 'Help me write a brief for a new page.' },
            ].map(({ member, prompt }) => (
              <button type="button" key={member.id} onClick={() => onOpenClassic('chat', member, prompt)}>
                <img src={'/crew/' + member.id + '.webp'} width="38" height="38" alt="" />
                {prompt}<span aria-hidden="true">↗</span>
              </button>
            ))}
          </section>}
          <AgentList open={chat} />
        </>}
      </main>

      {narrow ? (
        <WorkSheet open={workOpen} onClose={() => setWorkOpen(false)} opener={strip}>
          <WorkBody events={events} phase={phase} url={audit?.url ?? null} stage={workStage} />
        </WorkSheet>
      ) : (
        <WorkPanel events={events} phase={phase} url={audit?.url ?? null} stage={workStage} />
      )}

      <nav className="ob-tabbar" aria-label="Places">
        {placeButtons}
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

/** What Home needs for the stage. Absent: Home is exactly the classic Orbit Home. */
interface HomeStage {
  animate: boolean;
  tiles: readonly WeekTile[];
  sync: WeekSync;
}

/** Exported for tests: the shell owns the audit state, so this is the only way to draw Home mid-run. */
export const Home: React.FC<{
  audit: Audit | null;
  events: readonly AgentActivityEvent[];
  phase: AuditPhase;
  states: ReturnType<typeof crewStates>;
  inbox: ReturnType<typeof useActionRequests>;
  dnaName?: string;
  initialUrl?: string;
  inTelegram: boolean;
  reportShown: boolean;
  stage?: HomeStage;
  onShowMe: (id: string) => void;
  onStart: (url: string) => void;
  onShowReport: () => void;
  onReset: () => void;
  onInbox: () => void;
  /** Opens the Work panel: with the stage on, "See what happened" goes there. */
  onWatch: () => void;
}> = ({ audit, events, phase, states, inbox, dnaName, initialUrl, inTelegram, reportShown, stage, onShowMe, onStart, onShowReport, onReset, onInbox, onWatch }) => {
  const startForm = useStartForm(initialUrl, onStart);
  const openCount = inbox.open.length;
  const lines = useMemo(() => workLines(events), [events]);
  const last = lines[lines.length - 1];
  const say: Partial<Record<TeammateId, string>> = phase === 'running' && last ? { [last.teammate]: last.text } : {};

  const receipt: ReceiptData | null = audit?.outcome?.kind === 'report' ? audit.outcome : null;

  // The audit's result is the same on both Homes. Only the Home without the stage has its own
  // audit form: with the stage on, the command bar is the one place a website goes.
  const body = (
    <>
      {!audit && !stage && <StartForm form={startForm} />}

      {/* With the stage on, the stage's own live line and the focused heading announce the result. */}
      <div role={stage ? undefined : 'status'} className="ob-result">
      {/* With the stage on, the working teammate's line on the stage is the one status line. */}
      {phase === 'running' && audit && !stage && (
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

      {phase === 'no_report' && audit && (
        <section className="ob-card">
          <h2 className="ob-serif" tabIndex={stage ? -1 : undefined}>Auditor could not finish a report this time</h2>
          {audit.outcome?.kind === 'no_report' && audit.outcome.reason
            ? <p>{audit.outcome.reason}</p>
            : <p className="ob-muted">Not enough of the site could be measured for an honest report.</p>}
          <div className="ob-actions">
            {stage ? (
              <button type="button" className="ob-btn" onClick={onWatch}>See what happened</button>
            ) : (
              <button type="button" className="ob-btn" onClick={onShowReport} aria-expanded={reportShown}>
                {reportShown ? 'Hide the details' : 'See what happened'}
              </button>
            )}
            <button type="button" className="ob-btn ob-btn--gold" onClick={onReset}>Try another site</button>
          </div>
        </section>
      )}
      </div>
    </>
  );

  return (
    <div className="ob-home">
      {(!stage || audit) && <h1 className="ob-sr">Home</h1>}
      {stage ? (
        <OrbitStageHome
          states={states}
          events={events}
          phase={phase}
          businessName={dnaName || (audit ? hostOf(audit.url) : 'Your business')}
          inbox={inbox}
          animate={stage.animate}
          tiles={stage.tiles}
          sync={stage.sync}
          onShowMe={onShowMe}
          onInbox={onInbox}
        >
          {body}
        </OrbitStageHome>
      ) : (
        <ClassicHome states={states} say={say} openCount={openCount} onInbox={onInbox}>{body}</ClassicHome>
      )}
    </div>
  );
};

const Teammates: React.FC<{ stage: boolean; states: ReturnType<typeof crewStates>; onAudit: () => void; onChat: (member: CrewMember) => void }> = ({ stage, states, onAudit, onChat }) => (
  <div className="ob-list-page">
    <header>
      <h1 className="ob-serif">Teammates</h1>
      <p className="ob-muted">Choose a specialist to start a task or continue a conversation.</p>
    </header>
    <ul className="ob-list">
      {CREW.map(member => {
        const role = member.id === 'oracle' ? 'coach' : member.id === 'audit' ? 'auditor' : member.id === 'fixer' ? 'fixer' : null;
        return (
          <li key={member.id} className="ob-card ob-teammate">
            {role
              ? <CrewMark id={role} name={member.name} state={states[role]} stage={stage} />
              : <img src={'/crew/' + member.id + '.webp'} alt="" width="48" height="48" />}
            <div>
              <h2>{member.name} {role && <span className="ob-crew-state">· {CREW_STATE_WORDS[states[role]]}</span>}</h2>
              <p className="ob-muted">{member.task}</p>
            </div>
            {member.id === 'audit'
              ? <button type="button" className="ob-btn" onClick={onAudit}>Audit a site</button>
              : <button type="button" className="ob-btn" onClick={() => onChat(member)}>Ask in chat</button>}
          </li>
        );
      })}
    </ul>
  </div>
);

const Inbox: React.FC<{ inbox: ReturnType<typeof useActionRequests>; onReview: (id: string) => void }> = ({ inbox: { open, state }, onReview }) => (
  <div className="ob-list-page">
    <h1 className="ob-serif">Inbox</h1>
    {state === 'error' && <p className="ob-warn" role="alert">The Inbox could not load. It tries again every minute.</p>}
    {open.length === 0 && state !== 'error' && (
      <p className="ob-muted">
        {state === 'ready'
          ? 'No pending requests. Changes that need your approval will appear here.'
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
    <RulesPanel />
  </div>
);
