import React, { useEffect, useRef, useState } from 'react';
import { actionQuestion, type ActionRequestRow } from './useActionRequests';
import { DECISION_MESSAGES, decisionTarget, loadDetail, needsConfirm, sendDecision, type DecisionResult, type DetailLoad } from './orbitDecisions';

type Step = 'ask' | 'confirm' | 'sending' | 'done';

/**
 * One pending approval on Home (plan section 5). It shows what approving does (the Worker's own
 * wording, loaded before any button can approve), then "Ship it", "Show me first" and "Not this
 * one". A tool that publishes, spends, sends, deletes or acts on a site gets a button naming the
 * target and a confirm step. There is no swipe: only a button ever approves.
 */
export const DecisionCard: React.FC<{
  row: ActionRequestRow;
  /** The one card that needs the owner now carries the gold border. */
  first: boolean;
  onShowMe: (id: string) => void;
  onDecided: () => void;
}> = ({ row, first, onShowMe, onDecided }) => {
  const [load, setLoad] = useState<DetailLoad | null>(null);
  const [step, setStep] = useState<Step>('ask');
  const [result, setResult] = useState<DecisionResult | null>(null);
  const [attempt, setAttempt] = useState(0);
  const inFlight = useRef(false);

  useEffect(() => {
    let live = true;
    setLoad(null);
    void loadDetail(row.id).then((l) => { if (live) setLoad(l); });
    return () => { live = false; };
  }, [row.id, attempt]);

  const detail = load?.kind === 'ready' ? load.detail : null;
  const target = decisionTarget(detail, row.tool_name);
  const confirm = needsConfirm(row.tool_name);
  const canShip = Boolean(detail && !detail.argsTruncated && detail.status === 'pending' && detail.expiresAt > Date.now());

  const decide = async (decision: 'approve' | 'deny') => {
    if (inFlight.current) return;
    inFlight.current = true;
    setStep('sending');
    const outcome = await sendDecision(row.id, decision);
    inFlight.current = false;
    setResult(outcome);
    // A failed send leaves the request open, so the buttons come back with the error above them.
    setStep(outcome === 'error' ? 'ask' : 'done');
  };

  const ship = () => (confirm && step === 'ask' ? setStep('confirm') : void decide('approve'));

  const busy = step === 'sending';
  const loadProblem = load && load.kind !== 'ready'
    ? load.kind === 'signedOut' ? DECISION_MESSAGES.signedOut
      : load.kind === 'notFound' ? DECISION_MESSAGES.conflict
      : 'I could not load the details of this one. Use Show me first, or try again.'
    : null;
  const titleId = `ob-decision-${row.id}`;

  return (
    <section className={`ob-card ob-decision${first ? ' ob-card--needs' : ''}`} aria-labelledby={titleId}>
      <div className="ob-decision-body">
        <h2 id={titleId} className="ob-serif">{actionQuestion(row)}</h2>
        {!load && <p className="ob-muted">Loading what this does.</p>}
        {detail && (
          <p className="ob-muted">
            {detail.consequence} <span className="ob-decision-target">{detail.domain ? `Site: ${detail.domain}.` : 'Not tied to one site.'}</span>
          </p>
        )}
        {loadProblem && <p className="ob-warn" role="alert">{loadProblem}</p>}
        {detail?.argsTruncated && <p className="ob-warn">This one is too long to read in full here. You can look at it or say no.</p>}
        {step === 'confirm' && (
          <p className="ob-decision-confirm" role="alert">
            Last check: this runs once, on {target}, and I cannot take it back. Ship it?
          </p>
        )}
        <div aria-live="polite">
          {result && <p className={result === 'approved' || result === 'denied' ? 'ob-muted' : 'ob-warn'}>{DECISION_MESSAGES[result]}</p>}
        </div>
      </div>

      {step === 'done' ? (
        <div className="ob-actions">
          <button type="button" className="ob-btn ob-btn--gold" onClick={onDecided}>Got it</button>
        </div>
      ) : (
        <div className="ob-actions">
          {step === 'confirm' ? (
            <>
              <button type="button" className="ob-btn ob-btn--gold" onClick={() => void decide('approve')} disabled={busy}>Yes, ship it to {target}</button>
              <button type="button" className="ob-btn" onClick={() => setStep('ask')} disabled={busy}>Not yet</button>
            </>
          ) : (
            <>
              <button type="button" className="ob-btn ob-btn--gold" onClick={ship} disabled={busy || !canShip}>
                {confirm ? `Ship it to ${target}` : 'Ship it'}
              </button>
              <button type="button" className="ob-btn" onClick={() => onShowMe(row.id)} disabled={busy}>Show me first</button>
              <button type="button" className="ob-btn" onClick={() => void decide('deny')} disabled={busy}>Not this one</button>
              {load && load.kind !== 'ready' && load.kind !== 'signedOut' && (
                <button type="button" className="ob-link" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
};
