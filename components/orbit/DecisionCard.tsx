import React, { useEffect, useRef, useState } from 'react';
import { prettyArgs } from '../settings/McpApprovalDialog';
import { actionWording } from '../../services/orbit/actionWording';
import type { ActionRequestRow } from './useActionRequests';
import {
  DECISION_MESSAGES, INITIAL_DECISION, decisionStep, describeTarget, loadDetail, needsConfirm, sendDecision, shipLabel,
  type DecisionEvent, type DecisionState, type DetailLoad,
} from './orbitDecisions';

/** The Worker's own failure wording for a card whose details did not load. */
function loadProblem(load: DetailLoad | null): string | null {
  if (!load || load.kind === 'ready') return null;
  if (load.kind === 'signedOut') return DECISION_MESSAGES.signedOut;
  if (load.kind === 'notFound') return DECISION_MESSAGES.conflict;
  return 'I could not load the details of this one. Use Show me first, or try again.';
}

/**
 * What the card looks like for a state. Pure of side effects except moving focus after each step
 * (confirm opens, sent, error, done) so keyboard and screen reader users land on the next thing.
 */
export const DecisionCardView: React.FC<{
  row: ActionRequestRow;
  first: boolean;
  load: DetailLoad | null;
  state: DecisionState;
  onDispatch: (event: DecisionEvent) => void;
  onShowMe: (id: string) => void;
  onRetry: () => void;
  onGotIt: () => void;
}> = ({ row, first, load, state, onDispatch, onShowMe, onRetry, onGotIt }) => {
  const confirmNote = useRef<HTMLParagraphElement>(null);
  const message = useRef<HTMLParagraphElement>(null);
  const { step, result } = state;
  const detail = load?.kind === 'ready' ? load.detail : null;
  const target = describeTarget(detail?.domain, row.tool_name);
  const confirm = needsConfirm(detail?.actionType);
  // Approving needs the details on screen, in full, and a request that is still open.
  const canShip = Boolean(detail && !detail.argsTruncated && detail.status === 'pending' && detail.expiresAt > Date.now());
  const problem = loadProblem(load);
  const busy = step === 'sending';
  const titleId = `ob-decision-${row.id}`;

  useEffect(() => {
    if (step === 'confirm') confirmNote.current?.focus();
    else if (result) message.current?.focus();
  }, [step, result]);

  const failed = result !== null && result !== 'approved' && result !== 'denied';
  const resultLine = result && (
    <p ref={message} tabIndex={-1} className={failed ? 'ob-warn' : 'ob-muted'} role={failed ? 'alert' : undefined}>{DECISION_MESSAGES[result]}</p>
  );

  return (
    <section className={`ob-card ob-decision${first ? ' ob-card--needs' : ''}`} aria-labelledby={titleId}>
      <div className="ob-decision-body">
        <h2 id={titleId} className="ob-serif">{actionWording(row.tool_name).question}</h2>
        {!load && <p className="ob-muted">Loading what this does.</p>}
        {detail && (
          <>
            <p className="ob-muted">
              {detail.consequence} <span className="ob-decision-target">{detail.domain ? `Site: ${detail.domain}.` : 'Not tied to one site.'}</span>
            </p>
            <p className="ob-decision-args-label" id={`${titleId}-args`}>Details the agent sent</p>
            <pre className="ob-decision-args" tabIndex={0} aria-labelledby={`${titleId}-args`}>{prettyArgs(detail.args)}</pre>
          </>
        )}
        {problem && <p className="ob-warn" role="alert">{problem}</p>}
        {detail?.argsTruncated && <p className="ob-warn">This one is too long to read in full here. You can open it with Show me first, or say no.</p>}
        {step !== 'confirm' && (failed ? resultLine : <div aria-live="polite">{resultLine}</div>)}
      </div>

      {step === 'done' && (
        <div className="ob-actions">
          <button type="button" className="ob-btn ob-btn--gold" onClick={onGotIt}>Got it</button>
        </div>
      )}

      {step === 'confirm' && (
        <div key="confirm" className="ob-decision-confirmbox">
          <p ref={confirmNote} tabIndex={-1} className="ob-decision-confirm" role="alert">
            Last check: {target.isSite ? `this runs once on ${target.text}` : `this runs once (${target.text})`}, and I cannot take it back. Ship it?
          </p>
          <div className="ob-actions">
            <button type="button" className="ob-btn ob-btn--gold" onClick={() => onDispatch({ type: 'confirm', now: Date.now() })}>
              {target.isSite ? `Yes, ship it to ${target.text}` : 'Yes, ship it'}
            </button>
            <button type="button" className="ob-btn" onClick={() => onDispatch({ type: 'back' })}>Not yet</button>
          </div>
        </div>
      )}

      {(step === 'ask' || step === 'sending') && (
        <div key="ask" className="ob-actions">
          <button
            type="button"
            className="ob-btn ob-btn--gold"
            onClick={() => onDispatch({ type: 'ship', now: Date.now(), canShip, confirm })}
            disabled={busy || !canShip}
          >
            {detail ? shipLabel(target, confirm) : !load ? 'Loading what this does' : 'Ship it'}
          </button>
          <button type="button" className="ob-btn" onClick={() => onShowMe(row.id)} disabled={busy}>Show me first</button>
          <button type="button" className="ob-btn" onClick={() => onDispatch({ type: 'deny' })} disabled={busy}>Not this one</button>
          {load?.kind === 'error' && <button type="button" className="ob-link" onClick={onRetry}>Try again</button>}
        </div>
      )}
    </section>
  );
};

/**
 * One pending approval on Home (plan section 5). It loads what approving does (the Worker's own
 * wording and the details the agent sent) before any button can approve, then offers "Ship it",
 * "Show me first" and "Not this one". A tool that publishes, spends, sends, deletes or acts on a
 * site gets a button naming the target and a confirm step. There is no swipe: only a button approves.
 */
export const DecisionCard: React.FC<{
  row: ActionRequestRow;
  /** The one card that needs the owner now carries the gold border. */
  first: boolean;
  onShowMe: (id: string) => void;
  /** "Got it": the owner has read the outcome, so the card may go. */
  onDecided: () => void;
  /** The decision went through: the card stays on screen until "Got it", even after the inbox drops the row. */
  onSettled?: (row: ActionRequestRow) => void;
}> = ({ row, first, onShowMe, onDecided, onSettled }) => {
  const [load, setLoad] = useState<DetailLoad | null>(null);
  const [state, setState] = useState<DecisionState>(INITIAL_DECISION);
  const [attempt, setAttempt] = useState(0);
  // The reducer reads this ref, so two taps in one frame cannot both see the old step.
  const live = useRef<DecisionState>(INITIAL_DECISION);

  useEffect(() => {
    let current = true;
    setLoad(null);
    void loadDetail(row.id).then((l) => { if (current) setLoad(l); });
    return () => { current = false; };
  }, [row.id, attempt]);

  const dispatch = (event: DecisionEvent) => {
    const next = decisionStep(live.current, event);
    live.current = next.state;
    setState(next.state);
    if (next.send) void sendDecision(row.id, next.send).then((result) => dispatch({ type: 'sent', result }));
    if (event.type === 'sent' && next.state.step === 'done') onSettled?.(row);
  };

  return (
    <DecisionCardView
      row={row}
      first={first}
      load={load}
      state={state}
      onDispatch={dispatch}
      onShowMe={onShowMe}
      onRetry={() => setAttempt((n) => n + 1)}
      onGotIt={onDecided}
    />
  );
};
