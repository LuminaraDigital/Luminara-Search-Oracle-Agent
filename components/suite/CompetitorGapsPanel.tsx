import React, { useEffect, useState } from 'react';
import {
  fetchCompetitorGaps,
  listSeoProjects,
  refreshCompetitorGaps,
  type CompetitorGapPayload,
} from '../../services/projects/projectClient';
import type { SeoProject } from '../../services/projects/types';

/** Findings where AI answers cited a rival and not the business. Hidden until the server flag is on. */
export function CompetitorGapsPanel({ signedIn }: { signedIn: boolean }) {
  const [projects, setProjects] = useState<SeoProject[]>([]);
  const [projectId, setProjectId] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [gaps, setGaps] = useState<CompetitorGapPayload[]>([]);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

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
    setNote('');
    setError('');
    fetchCompetitorGaps(projectId)
      .then((result) => {
        if (cancelled) return;
        setEnabled(result.enabled);
        setGaps(result.gaps);
      })
      .catch(() => {
        if (!cancelled) setEnabled(false);
      });
    return () => {
      cancelled = true;
    };
  }, [signedIn, projectId]);

  if (!signedIn || !enabled) return null;

  async function onRefresh() {
    setBusy(true);
    setError('');
    try {
      const result = await refreshCompetitorGaps(projectId);
      setGaps(result.gaps);
      setNote(
        result.gaps.length === 0
          ? `No gaps found in ${result.samples} saved AI answer ${result.samples === 1 ? 'sample' : 'samples'}.`
          : '',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not check competitor gaps.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mb-10 mkt-chassis p-6" aria-labelledby="competitor-gaps-heading">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 mb-4">
        <div>
          <h2 id="competitor-gaps-heading" className="text-xs font-mono uppercase tracking-[0.14em] text-[var(--color-accent)]">
            Competitor content gaps
          </h2>
          <p className="text-sm text-[var(--color-ink-2)] mt-1">
            Questions where a saved AI answer cited a rival and not your site. Built from stored samples only.
          </p>
        </div>
        <div className="flex flex-col sm:flex-row gap-3">
          {projects.length > 1 && (
            <label className="text-xs text-[var(--color-ink-2)] flex flex-col gap-1">
              Project
              <select
                className="bg-black/60 border border-[var(--color-rule)] text-[var(--color-ink)] text-sm px-2 py-2 min-h-11"
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
              >
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name} ({project.domain})
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={busy}
            className="min-h-11 px-4 text-sm border border-[var(--color-rule-strong)] text-[var(--gold-light)] disabled:opacity-60"
          >
            {busy ? 'Checking' : 'Check saved answers'}
          </button>
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-red-300 mb-3">{error}</p>}
      {note && <p className="text-sm text-[var(--color-ink-2)] mb-3">{note}</p>}
      {gaps.length === 0 && !note && !error && (
        <p className="text-sm text-[var(--color-ink-2)]">No gaps saved yet. Run the free check while signed in to save AI answer samples.</p>
      )}
      <ul className="space-y-3">
        {gaps.map((gap) => (
          <li key={gap.id} className="border border-[var(--color-rule)] p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-[var(--color-ink)]">{gap.title}</h3>
              <span className="text-[11px] font-mono px-2 py-0.5 border border-[var(--color-rule-strong)] text-[var(--gold-light)]">
                {gap.severity}
              </span>
            </div>
            <p className="text-sm text-[var(--color-ink-2)] mt-2">{gap.evidence?.summary || gap.description}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
