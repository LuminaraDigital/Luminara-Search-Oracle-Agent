/* Landing domain check: one input, one button, an honest inline result.
 * Runs the live check (homepage head, robots.txt, llms.txt, and a capped Tavily sample)
 * on this page. Named AI product rows stay Not measured, then hands off to the full audit.
 */
import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useDemoPlayback } from './demo/useDemoPlayback';
import { normalizeDemoUrl, visibleProbeHost } from './demo/demoFixtures';
import { EngineStatusChip } from './EvidenceGlyph';
import { AiAnswerSamplePanel } from './AiAnswerSamplePanel';
import { HomepageSnippetResult } from './HomepageSnippetResult';
import { productTelemetry } from '../../services/analytics/productTelemetry';
import type { AuditHandoff } from '../../services/activation/auditHandoff';
import { GUEST_FULL_AUDIT_CTA } from '../../services/audit/hostedScoutRail';
import { checkPathForHost, firstFix } from '../../services/marketing/homepageSnippet';
import { LIVE_ANSWER_CHECKS } from '../../services/marketing/engineCoverage';
import { copyToClipboard } from '../../utils/clipboard';
import { prefersReducedMotion } from './deviceCapability';

interface DomainCheckProps {
  inputId: string;
  isAuthenticated?: boolean;
  /** Guests go to sign-up with the handoff; signed-in users go straight to the audit. */
  onFullAudit: (handoff?: AuditHandoff) => void;
  /** Where the check ran, for `probe_completed`. A check started from a shared link reports `check_link`. */
  surface?: string;
  /** From a /check/<host> link: run the check on this host on first render. */
  autoRunHost?: string;
}

export const DomainCheck: React.FC<DomainCheckProps> = ({
  inputId,
  isAuthenticated,
  onFullAudit,
  surface = 'landing_inline',
  autoRunHost,
}) => {
  const demo = useDemoPlayback();
  const [error, setError] = useState<string | null>(null);
  // Tied to the host it was copied for, so a new check shows the plain button again.
  // 'manual': the copy failed (some in-app browsers), so the link is shown to copy by hand.
  const [share, setShare] = useState<{ host: string; state: 'copied' | 'manual' } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const running = demo.phase === 'analyzing';
  const resultHost = demo.fixture?.domain ?? '';
  const shareState = !running && share && share.host === resultHost ? share.state : 'idle';
  // Only the run the shared link started counts as a check_link check; later typed checks do not.
  const sharedHost = autoRunHost ? normalizeDemoUrl(autoRunHost) : null;
  const runSurface = sharedHost?.ok && resultHost === sharedHost.host ? 'check_link' : surface;

  // A remount (React StrictMode in development) cancels the first run in useDemoPlayback's
  // cleanup, so this starts it again on every mount rather than once per component.
  const runShared = useEffectEvent((host: string) => demo.runSample(host));
  useEffect(() => {
    if (autoRunHost) runShared(autoRunHost);
  }, [autoRunHost]);

  const checkLink = (domain: string) => `${window.location.origin}${checkPathForHost(domain)}`;

  const copyCheckLink = (domain: string) => {
    productTelemetry.track('share_clicked', { channel: 'check_link', surface: runSurface });
    void copyToClipboard(checkLink(domain)).then((ok) => setShare({ host: domain, state: ok ? 'copied' : 'manual' }));
  };

  // Count a check only once it has finished, with how it ended.
  useEffect(() => {
    if (demo.phase !== 'results_sample' || !demo.fixture) return;
    productTelemetry.track('probe_completed', {
      domain: demo.fixture.domain,
      focus: 'AEO',
      surface: runSurface,
      resultKind: demo.resultKind,
    });
  }, [demo.phase, demo.fixture, demo.resultKind, runSurface]);

  const handoffFor = (raw: string): AuditHandoff | undefined => {
    const parsed = normalizeDemoUrl(raw);
    return parsed.ok ? { url: parsed.host, focus: 'AEO', sampleSource: false } : undefined;
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (running) return;
    const parsed = normalizeDemoUrl(demo.url);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setError(null);
    demo.runSample();
  };

  const showResult = running || demo.phase === 'results_sample';

  // Someone opening a shared link came for the result, so bring it into view once it is ready.
  // Not earlier: the check starts during page load, when the browser's own scroll restoration
  // would undo the scroll.
  const resultRef = useRef<HTMLDivElement>(null);
  const scrolledToShared = useRef(false);
  const sharedResultReady = runSurface === 'check_link' && demo.phase === 'results_sample';
  useEffect(() => {
    if (!sharedResultReady || scrolledToShared.current) return;
    scrolledToShared.current = true;
    resultRef.current?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  }, [sharedResultReady]);
  const crawl = demo.engines.find((r) => r.id === 'crawl_readiness');
  // One chip per label: several engines share "AI answers", and repeated chips read as a bug.
  const engines = demo.engines
    .filter((r) => r.id !== 'crawl_readiness')
    .filter((row, i, rows) => rows.findIndex((other) => other.label === row.label) === i);
  const host = demo.fixture?.domain ?? demo.url;
  const live = demo.resultKind === 'live_crawl';
  // The free result carries its one fix, so the promise is kept before any account gate.
  const fix = live && demo.fixture ? firstFix(demo.fixture.page, demo.fixture.crawlFiles) : null;
  const message = error || demo.error;

  return (
    <div className="mx-auto w-full max-w-2xl">
      <form onSubmit={submit} noValidate className="lx-domain">
        <label htmlFor={inputId} className="sr-only">
          Your website
        </label>
        <span aria-hidden className="hidden sm:inline pl-4 pr-1 text-sm text-[var(--color-ink-2)] select-none">
          https://
        </span>
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          inputMode="url"
          autoComplete="url"
          spellCheck={false}
          value={visibleProbeHost(demo.url)}
          readOnly={running}
          onChange={(e) => {
            demo.setUrl(visibleProbeHost(e.target.value));
            if (error) setError(null);
          }}
          placeholder="yoursite.com"
          aria-invalid={Boolean(message)}
          aria-describedby={message ? `${inputId}-error` : undefined}
          className="min-w-0 flex-1 bg-transparent pl-4 sm:pl-0 pr-2 py-3 text-base text-[var(--color-ink)] placeholder:text-ink/45 focus:outline-none"
        />
        <button
          type="submit"
          aria-disabled={running}
          className={`lx-btn lx-btn-gold shrink-0 ${running ? 'cursor-progress opacity-70' : ''}`}
        >
          {running ? 'Checking...' : 'Check my site'}
        </button>
      </form>

      {message && (
        <p id={`${inputId}-error`} role="alert" className="mt-3 text-sm text-[var(--gold-light)]">
          {message}
        </p>
      )}

      {showResult && (
        <div ref={resultRef} aria-live="polite" className="lx-glass mt-4 scroll-mt-28 rounded-2xl p-5 text-left">
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 truncate text-sm text-[var(--color-ink)]">
              <span className="text-[var(--color-ink-2)]">{running ? 'Checking ' : 'Results for '}</span>
              <span className="font-medium">{host}</span>
            </p>
            <button
              type="button"
              onClick={() => {
                demo.reset();
                inputRef.current?.focus();
              }}
              className="shrink-0 rounded-full px-2.5 py-1 text-xs text-[var(--color-ink-2)] hover:text-[var(--color-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus)]"
            >
              Close
            </button>
          </div>

          {demo.fixture?.aiSample && (
            <div className="mt-4">
              <AiAnswerSamplePanel sample={demo.fixture.aiSample} />
            </div>
          )}

          {/* The homepage read follows the live sample; the engine chips stay Not measured. */}
          {demo.fixture && live && demo.fixture.page !== undefined && (
            <div className="mt-4">
              <HomepageSnippetResult
                page={demo.fixture.page}
                pageReason={demo.fixture.pageReason ?? null}
                checkedAt={demo.fixture.checkedAt}
              />
            </div>
          )}

          <ul className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4 list-none m-0 p-0">
            {crawl && (
              <li className="col-span-2 sm:col-span-1 min-w-0">
                <p className="text-[13px] text-[var(--color-ink)]">Crawl access</p>
                <EngineStatusChip status={crawl.status} />
              </li>
            )}
            {engines.map((row) => (
              <li key={row.id} className="min-w-0">
                <p className="truncate text-[13px] text-[var(--color-ink)]">{row.label}</p>
                <EngineStatusChip status={row.status} />
              </li>
            ))}
          </ul>
          {!running && engines.some((row) => row.status === 'not_measured') && (
            <p className="mt-3 text-xs text-[var(--color-ink-2)]">
              AI answers were not checked in this free check. {LIVE_ANSWER_CHECKS}
            </p>
          )}

          {running && demo.stageLabel && (
            <p className="mt-4 text-sm text-[var(--color-ink-2)]">{demo.stageLabel}</p>
          )}

          {demo.fixture && (
            <div className="mt-5 border-t border-[var(--color-rule)] pt-4">
              {live && (
                <div className="mb-4">
                  <p className="lx-eyebrow">Your first fix</p>
                  {fix ? (
                    <>
                      <p className="mt-2 text-sm font-medium text-[var(--color-ink)]">{fix.title}</p>
                      <p className="mt-1 text-sm leading-relaxed text-[var(--color-ink-2)]">
                        {fix.action}{' '}
                        {fix.fixPath && (
                          <a href={fix.fixPath} className="lx-link whitespace-nowrap">
                            Write the fix (free)
                          </a>
                        )}
                      </p>
                    </>
                  ) : (
                    <p className="mt-2 text-sm leading-relaxed text-[var(--color-ink-2)]">
                      Nothing to fix in what this check read. The full audit reads more pages and live web search.
                    </p>
                  )}
                </div>
              )}
              <p className="text-sm leading-relaxed text-[var(--color-ink-2)]">
                {live
                  ? crawl?.note
                  : 'We could not reach the site for a live crawl just now. Try again, or run the full audit.'}
              </p>
              {live && (
                <p className="mt-2 text-xs text-[var(--color-ink-2)]">
                  Free generators:{' '}
                  <a href="/free-tools/robots-txt-generator" className="lx-link">robots.txt</a>
                  {' · '}
                  <a href="/free-tools/llms-txt-generator" className="lx-link">llms.txt</a>
                </p>
              )}
              <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
                <button
                  type="button"
                  onClick={() => onFullAudit(handoffFor(demo.fixture?.domain || demo.url))}
                  className="lx-btn lx-btn-gold"
                >
                  {isAuthenticated ? 'Run the full audit' : GUEST_FULL_AUDIT_CTA}
                </button>
                {live && (
                  <button
                    type="button"
                    onClick={() => copyCheckLink(demo.fixture?.domain || '')}
                    className="lx-link text-sm"
                  >
                    {shareState === 'copied' ? 'Link copied. Opening it runs the check again.' : 'Copy link to this check'}
                  </button>
                )}
                {shareState === 'manual' && demo.fixture && (
                  <label className="block w-full text-xs text-[var(--color-ink-2)]">
                    Copy this link. Opening it runs the check again.
                    <input
                      readOnly
                      value={checkLink(demo.fixture.domain)}
                      onFocus={(e) => e.currentTarget.select()}
                      className="lx-field mt-1"
                    />
                  </label>
                )}
                {!isAuthenticated && (
                  <span className="text-xs text-[var(--color-ink-2)]">Full audits need a free account.</span>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
