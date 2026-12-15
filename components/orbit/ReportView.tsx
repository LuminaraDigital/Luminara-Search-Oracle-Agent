import React, { useEffect, useRef } from 'react';
import './orbitReport.css';
import { openExternalLink } from '../../services/telegram/tma';
import { NOT_MEASURED, TOP_FINDINGS, reportModel, type ReportModel, type ReportOutcome } from './orbitReport';

/** One fix in the list: a board finding with its evidence, or an AI crawler file fix. */
const Finding: React.FC<{ finding: ReportModel['findings'][number] }> = ({ finding }) => (finding.kind === 'crawler' ? (
  <li className="ob-finding">
    <h3>
      {finding.title}
      <span className="ob-finding-tag">{finding.optional ? 'optional' : 'AI crawler file'}</span>
    </h3>
    <p className="ob-finding-detail">{finding.detail}</p>
  </li>
) : (
  <li className={`ob-finding${finding.next ? ' ob-finding--next' : ''}`}>
    {finding.next && <p className="ob-eyebrow">Your next fix</p>}
    <h3>
      {finding.title}
      <span className="ob-finding-tag">{finding.setAside ? 'set aside, not being fixed' : `${finding.severity} priority`}</span>
      {finding.foundAgain && <span className="ob-finding-tag">marked done before, found again</span>}
    </h3>
    <dl className="ob-finding-facts">
      <div>
        <dt>How Auditor knows</dt>
        <dd>
          {finding.why}
          {finding.evidenceSource && <span className="ob-finding-source"> Evidence: {finding.evidenceSource}.</span>}
        </dd>
      </div>
      <div>
        <dt>How to fix it</dt>
        <dd>{finding.fix}</dd>
      </div>
    </dl>
  </li>
));

/**
 * The finished audit as an Orbit screen (stage only). It takes Home's place while it is open, so
 * the classic report is never drawn inside Orbit: the classic engine stays mounted and hidden.
 * Order: what was measured, then the findings with their evidence and the AI crawler file fixes,
 * then the sources. Everything comes from orbitReport.ts, which reads only what the audit handed over.
 */
export const ReportView: React.FC<{
  report: ReportOutcome;
  dnaName?: string;
  inTelegram?: boolean;
  onBack: () => void;
  /** Leaves Orbit for the classic workspace, where fixes are drafted. */
  onDraftFix: () => void;
}> = ({ report, dnaName, inTelegram = false, onBack, onDraftFix }) => {
  const root = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const model = reportModel(report, dnaName);
  const top = model.findings.slice(0, TOP_FINDINGS);
  const rest = model.findings.slice(TOP_FINDINGS);

  // Opening the report starts at its top, with focus on its heading.
  useEffect(() => {
    root.current?.scrollIntoView({ block: 'start' });
    title.current?.focus({ preventScroll: true });
  }, []);

  return (
    <article ref={root} className="ob-report" aria-labelledby="ob-report-title">
      <button type="button" className="ob-link ob-report-back" onClick={onBack}>Back to Home</button>
      <header className="ob-report-head">
        <p className="ob-eyebrow">Report</p>
        <h1 id="ob-report-title" ref={title} className="ob-serif" tabIndex={-1}>What Auditor found on {model.host}</h1>
        <p className="ob-muted">Checked {model.checked}</p>
      </header>

      <section className="ob-report-part" aria-labelledby="ob-report-measured">
        <h2 id="ob-report-measured" className="ob-serif">What was measured</h2>
        <dl className="ob-measured">
          {model.facts.map((fact) => (
            <div key={fact.label} className={fact.measured ? 'ob-measure' : 'ob-measure ob-measure--none'}>
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="ob-report-part" aria-labelledby="ob-report-findings">
        <h2 id="ob-report-findings" className="ob-serif">Top findings</h2>
        {!model.findingsRead && <p className="ob-muted">Findings: {NOT_MEASURED}. This audit's findings could not be read.</p>}
        {model.findings.length === 0 ? (
          model.findingsRead && <p className="ob-muted">No fixes were recorded for this audit.</p>
        ) : (
          <>
            <ol className="ob-findings" role="list">{top.map((f) => <Finding key={f.id} finding={f} />)}</ol>
            {rest.length > 0 && (
              <details className="ob-report-more">
                <summary>Show {rest.length} more {rest.length === 1 ? 'finding' : 'findings'}</summary>
                <ol className="ob-findings" role="list" start={TOP_FINDINGS + 1}>{rest.map((f) => <Finding key={f.id} finding={f} />)}</ol>
              </details>
            )}
          </>
        )}
        {model.unmeasured && <p className="ob-muted ob-report-note">{model.unmeasured}</p>}
      </section>

      <section className="ob-report-part" aria-labelledby="ob-report-sources">
        <h2 id="ob-report-sources" className="ob-serif">Sources</h2>
        {model.sources.length === 0 ? (
          <p className="ob-muted">Sources: {NOT_MEASURED}. No source naming this site was listed.</p>
        ) : (
          <ul className="ob-sources" role="list">
            {model.sources.map((source, index) => (
              // The same address can be listed twice.
              <li key={`${index}-${source.uri}`}>
                <a
                  href={source.uri}
                  target="_blank"
                  rel="noopener noreferrer"
                  {...(inTelegram ? { onClick: (e: React.MouseEvent) => { e.preventDefault(); openExternalLink(source.uri); } } : {})}
                >{source.title}</a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <footer className="ob-report-foot">
        <div className="ob-actions">
          <button type="button" className="ob-btn ob-btn--gold" onClick={onDraftFix}>Draft a fix in the classic workspace</button>
          <button type="button" className="ob-btn" onClick={onBack}>Back to Home</button>
        </div>
        <p className="ob-muted ob-report-note">Drafting a fix leaves Orbit and opens the classic workspace. Orbit is back when you reload the page.</p>
      </footer>
    </article>
  );
};
