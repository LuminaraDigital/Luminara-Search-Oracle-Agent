import React, { useState } from 'react';
import { createShareReport } from '../../services/share/shareReportClient';
import { productTelemetry } from '../../services/analytics/productTelemetry';
import { openExternalLink } from '../../services/telegram/tma';
import { hostOf } from './orbitActivity';
import { dayLabel as day, sealFields } from './orbitStage';
import { citedSources } from './orbitReport';

/**
 * The end of an audit in Orbit: a receipt of what was checked, which becomes a public link
 * anyone can open without an account (the existing /share/<token> report). Counts shown are
 * only the ones the run measured.
 */
export interface ReceiptData {
  url: string;
  markdownText: string;
  sources: Array<{ uri: string; title: string }>;
  pagesRead: number;
  checkedAt: string;
}

/** The receipt button that opens the report: focus comes back to it when the Orbit report closes. */
export const READ_REPORT_ID = 'ob-read-report';

type LinkState =
  | { kind: 'none' }
  | { kind: 'making' }
  | { kind: 'made'; url: string; expiresAt?: number; copied: boolean }
  | { kind: 'failed'; message: string };

/**
 * With `stage` (TM1.5) the seal draws once and states its date and checks, and the heading can take
 * focus when the audit settles (orbitLayout.ts, showResult). With `inTelegram` (TM2) the public
 * report link opens through the Mini App SDK's link API instead of a plain anchor.
 */
export const ReceiptCard: React.FC<{ receipt: ReceiptData; dnaName?: string; onShowReport: () => void; reportShown: boolean; stage?: boolean; inTelegram?: boolean }> = ({
  receipt, dnaName, onShowReport, reportShown, stage = false, inTelegram = false,
}) => {
  const [link, setLink] = useState<LinkState>({ kind: 'none' });
  const host = hostOf(receipt.url);
  // Counted by the report's own rule, so the receipt never states more sources than the report lists.
  const cited = citedSources(receipt.sources, host, dnaName);
  const seal = sealFields({ ...receipt, sources: cited });

  const makeLink = async () => {
    setLink({ kind: 'making' });
    const res = await createShareReport({
      markdownText: receipt.markdownText,
      domain: host,
      dnaName,
      sources: receipt.sources,
    });
    if (!res.ok || !res.url) {
      setLink({ kind: 'failed', message: res.error || 'The link could not be made. Try again.' });
      return;
    }
    productTelemetry.track('share_link_created', { domain: host, surface: 'orbit_receipt' });
    let copied = false;
    try {
      await navigator.clipboard.writeText(res.url);
      copied = true;
    } catch {
      /* the link is shown to copy by hand */
    }
    setLink({ kind: 'made', url: res.url, expiresAt: res.expiresAt, copied });
  };

  return (
    <section className="ob-card ob-receipt" aria-labelledby="ob-receipt-title">
      {stage ? (
        <figure className="ob-seal-wrap">
          <svg className="ob-seal ob-seal--draw" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
            <circle cx="32" cy="32" r="28" pathLength="1" />
            <circle cx="32" cy="32" r="21" pathLength="1" />
            <path d="M22 33 L29 40 L43 25" pathLength="1" />
          </svg>
          <figcaption className="ob-seal-cap">
            <span>Sealed {seal.date}</span>
            {seal.checks !== null && <span>{seal.checks} {seal.checks === 1 ? 'check' : 'checks'}</span>}
          </figcaption>
        </figure>
      ) : (
        <svg className="ob-seal" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
          <circle cx="32" cy="32" r="28" />
          <circle cx="32" cy="32" r="21" />
          <path d="M22 33 L29 40 L43 25" />
        </svg>
      )}
      <p className="ob-eyebrow">Receipt</p>
      <h2 id="ob-receipt-title" className="ob-serif" tabIndex={stage ? -1 : undefined}>Auditor checked {host}</h2>
      <dl className="ob-facts">
        <div><dt>Checked</dt><dd>{day(receipt.checkedAt)}</dd></div>
        {receipt.pagesRead > 0 && <div><dt>Pages read</dt><dd>{receipt.pagesRead}</dd></div>}
        {cited.length > 0 && <div><dt>Sources cited</dt><dd>{cited.length}</dd></div>}
      </dl>
      {/* The stage's report screen shows what was measured and found, not the written report: the words say so. */}
      <p className="ob-muted">{stage ? 'What Auditor measured and found is ready.' : 'The full report is ready.'}</p>
      <div className="ob-actions">
        <button type="button" className="ob-btn ob-btn--gold" onClick={() => void makeLink()} disabled={link.kind === 'making'}>
          {link.kind === 'making' ? 'Making the link…' : link.kind === 'made' ? 'Make a new link' : 'Share the receipt'}
        </button>
        {/* With the stage the report is its own screen, so there is nothing to expand here. */}
        <button type="button" id={READ_REPORT_ID} className="ob-btn" onClick={onShowReport} aria-expanded={stage ? undefined : reportShown}>
          {stage ? 'See what Auditor found' : reportShown ? 'Hide the full report' : 'Read the full report'}
        </button>
      </div>
      <div aria-live="polite">
        {link.kind === 'made' && (
          <p className="ob-link-line">
            {link.copied ? 'Copied. ' : ''}Anyone with this link can read the report, no account needed:{' '}
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              {...(inTelegram ? { onClick: (e: React.MouseEvent) => { e.preventDefault(); openExternalLink(link.url); } } : {})}
            >{link.url}</a>
            {link.expiresAt ? ` (until ${day(link.expiresAt)})` : ''}
          </p>
        )}
        {link.kind === 'failed' && <p className="ob-link-line ob-warn">{link.message}</p>}
      </div>
    </section>
  );
};
