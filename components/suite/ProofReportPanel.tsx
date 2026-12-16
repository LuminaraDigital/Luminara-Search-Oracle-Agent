import React, { useEffect, useState } from 'react';
import {
  fetchProofReport,
  listSeoProjects,
  refreshProofSearchConsole,
  type ProofReportPayload,
} from '../../services/projects/projectClient';
import { canCreateShareLinks, createShareReport } from '../../services/share/shareReportClient';
import type { ProofReading } from '../../services/reports/proofReport';
import type { SeoProject } from '../../services/projects/types';

function day(ts: number | null): string {
  return ts === null ? 'date not stored' : new Date(ts).toISOString().slice(0, 10);
}

function signed(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return rounded > 0 ? `+${text}` : text;
}

function Reading({ label, item }: { label: string; item: ProofReading }) {
  return (
    <span>
      {label} {item.value}, measured {day(item.measuredAt)}
    </span>
  );
}

/** Monthly client report for one project. It only shows when MK_PROOF_REPORT_ENABLED is on for the Worker. */
export function ProofReportPanel({ signedIn }: { signedIn: boolean }) {
  const [projects, setProjects] = useState<SeoProject[]>([]);
  const [projectId, setProjectId] = useState('');
  const [payload, setPayload] = useState<ProofReportPayload | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [shareUrl, setShareUrl] = useState('');
  const [reload, setReload] = useState(0);
  const [readOnly, setReadOnly] = useState(false);

  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;
    listSeoProjects()
      .then((rows) => {
        if (cancelled) return;
        setProjects(rows);
        setProjectId((current) => current || rows[0]?.id || '');
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [signedIn]);

  useEffect(() => {
    if (!signedIn || !projectId) return;
    let cancelled = false;
    setError('');
    setShareUrl('');
    setReadOnly(false);
    fetchProofReport(projectId)
      .then((next) => {
        if (!cancelled) setPayload(next);
      })
      .catch(() => {
        if (!cancelled) setError('Could not load the report.');
      });
    return () => {
      cancelled = true;
    };
  }, [signedIn, projectId, reload]);

  if (!signedIn || !projectId || !payload || !payload.enabled) return null;
  const { report } = payload;
  const project = projects.find((row) => row.id === projectId);

  async function onShare() {
    if (!payload || !payload.enabled) return;
    setBusy('share');
    setError('');
    const res = await createShareReport({
      markdownText: payload.markdownText,
      projectId,
      domain: project?.domain,
    });
    setBusy('');
    if (res.ok && res.url) setShareUrl(res.url);
    else if (/403/.test(res.error || '')) setReadOnly(true);
    else setError(res.error || 'Could not create the share link.');
  }

  async function onSearchConsole() {
    setBusy('gsc');
    setError('');
    try {
      await refreshProofSearchConsole(projectId);
      setReload((n) => n + 1);
    } catch (err) {
      if ((err as { status?: number }).status === 403) setReadOnly(true);
      else setError(err instanceof Error ? err.message : 'Could not read Search Console.');
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="mb-10 mkt-chassis p-6" aria-labelledby="proof-report-heading">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 mb-4">
        <div>
          <h2 id="proof-report-heading" className="text-xs font-mono uppercase tracking-[0.14em] text-[var(--color-accent)]">
            Client progress report
          </h2>
          <p className="text-sm text-[var(--color-ink-2)] mt-1">
            What was decided, what was prepared, and what the stored readings show. Every number has the date it was measured.
            The report shows observed change only. It does not say what caused it.
          </p>
        </div>
        {projects.length > 1 && (
          <label className="text-xs text-[var(--color-ink-2)] flex flex-col gap-1">
            Project
            <select
              className="bg-black/60 border border-[var(--color-rule)] text-[var(--color-ink)] text-sm px-2 py-2 min-h-11"
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
            >
              {projects.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name} ({row.domain})
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {error && (
        <p className="text-sm text-warning-300" role="alert">
          {error}
        </p>
      )}

      <h3 className="text-xs font-mono uppercase tracking-[0.14em] text-[var(--gold-light)]">Decision taken</h3>
      {report.decisions.length === 0 ? (
        <p className="text-sm text-[var(--color-ink)] mt-1">No decision was recorded in this period.</p>
      ) : (
        <ul className="mt-1 space-y-1">
          {report.decisions.map((row) => (
            <li key={row.id} className="text-sm text-[var(--color-ink)]">
              {row.title} <span className="text-[var(--color-ink-2)]">(week {row.weekKey}, {row.status})</span>
            </li>
          ))}
        </ul>
      )}

      <h3 className="mt-4 text-xs font-mono uppercase tracking-[0.14em] text-[var(--gold-light)]">Prepared assets</h3>
      {report.assets.length === 0 ? (
        <p className="text-sm text-[var(--color-ink)] mt-1">No prepared asset was recorded in this period.</p>
      ) : (
        <ul className="mt-1 space-y-1">
          {report.assets.map((row) => (
            <li key={row.id} className="text-sm text-[var(--color-ink)]">
              {row.title} <span className="text-[var(--color-ink-2)]">({row.kind}, {row.status})</span>
            </li>
          ))}
        </ul>
      )}

      <h3 className="mt-4 text-xs font-mono uppercase tracking-[0.14em] text-[var(--gold-light)]">Readings before and after</h3>
      {report.outcomes.length === 0 ? (
        <p className="text-sm text-[var(--color-ink)] mt-1">No action was tracked in this period.</p>
      ) : (
        <ul className="mt-1 space-y-3">
          {report.outcomes.map((row) => (
            <li key={row.id} className="border border-[var(--color-rule)] p-4">
              <p className="text-sm text-[var(--color-ink)]">{row.title}</p>
              {row.label === 'measured' && row.before && row.after && row.observedChange !== null ? (
                <p className="text-xs text-[var(--color-ink-2)] mt-1">
                  <Reading label="Before" item={row.before} />. <Reading label="After" item={row.after} />. Observed change {signed(row.observedChange)}.
                </p>
              ) : (
                <p className="text-xs text-[var(--color-ink-2)] mt-1">Not measured.</p>
              )}
              {row.followUps.map((followUp) => (
                <p key={followUp.id} className="text-xs text-[var(--color-ink-2)] mt-1">
                  {followUp.horizonDays} days:{' '}
                  {followUp.status === 'measured' && followUp.before && followUp.after && followUp.observedChange !== null
                    ? `${followUp.before.value} to ${followUp.after.value}, observed change ${signed(followUp.observedChange)} (baseline ${day(followUp.before.measuredAt)}, follow-up ${day(followUp.after.measuredAt)}).`
                    : followUp.status === 'pending'
                      ? `pending, due ${day(followUp.dueAt)}.`
                      : 'not measured.'}
                </p>
              ))}
            </li>
          ))}
        </ul>
      )}

      {report.gsc.state !== 'off' && (
        <>
          <h3 className="mt-4 text-xs font-mono uppercase tracking-[0.14em] text-[var(--gold-light)]">Google Search Console</h3>
          {report.gsc.state === 'not_measured' ? (
            <p className="text-sm text-[var(--color-ink)] mt-1">Not measured. {report.gsc.reason}</p>
          ) : (
            <p className="text-sm text-[var(--color-ink)] mt-1">
              {report.gsc.latest.clicks} clicks and {report.gsc.latest.impressions} impressions, {report.gsc.latest.startDate} to{' '}
              {report.gsc.latest.endDate}, fetched {day(report.gsc.latest.measuredAt)}. Google reports this 2 to 3 days late.
              {report.gsc.clicksChange !== null && report.gsc.impressionsChange !== null
                ? ` Observed change from the earlier reading: clicks ${signed(report.gsc.clicksChange)}, impressions ${signed(report.gsc.impressionsChange)}.`
                : ' No earlier reading to compare.'}
            </p>
          )}
          {readOnly ? (
            <p className="text-xs text-[var(--color-ink-2)] mt-2">Only the account owner or staff can refresh or share this report.</p>
          ) : (
            <>
              <p className="text-xs text-[var(--color-ink-2)] mt-2">
                We read the domain property for your site's main domain. If your Search Console property is a different address, ask the account owner to pick it.
              </p>
              <button
                type="button"
                className="mkt-cta-secondary !min-h-11 !py-2 !px-4 !text-xs mt-2"
                disabled={busy !== ''}
                onClick={() => void onSearchConsole()}
              >
                {busy === 'gsc' ? 'Reading' : 'Read Search Console now'}
              </button>
            </>
          )}
        </>
      )}

      <div className="mt-6 flex flex-col sm:flex-row sm:items-center gap-3">
        {readOnly ? null : canCreateShareLinks() ? (
          <button
            type="button"
            className="mkt-cta-secondary !min-h-11 !py-2 !px-4 !text-xs"
            disabled={busy !== ''}
            onClick={() => void onShare()}
          >
            {busy === 'share' ? 'Creating link' : 'Share this report'}
          </button>
        ) : (
          <p className="text-xs text-[var(--color-ink-2)]">Share links need a Growth or Agency plan.</p>
        )}
        {shareUrl && (
          <a className="text-sm text-[var(--color-accent)] break-all" href={shareUrl} target="_blank" rel="noreferrer">
            {shareUrl}
          </a>
        )}
      </div>
    </section>
  );
}
