/**
 * What the Orbit report screen says (ReportView.tsx), built only from what the audit handed over
 * when it settled: its measured badges, the findings this run itself reported, its AI crawler file
 * checks, and its sources. The wording helpers are the classic report's own, so a finding reads
 * the same in both places. A value the run did not measure reads "not measured"; nothing here is
 * worked out or written for effect.
 */
import type { InstantAuditOutcome } from '../audit/InstantAuditView';
import { checkFixTitle, findingFix, findingWhy, isDowngradedFinding, pickPrimaryFinding, unmeasuredNote } from '../../services/audit/reportBlocks';
import { crawlerFixes } from '../../services/audit/crawlerFixes';
import { visibleGroundingSources } from '../../services/audit/unmeasuredClaimGuard';
import { hostOf } from './orbitActivity';
import { dayLabel } from './orbitStage';

export type ReportOutcome = Extract<InstantAuditOutcome, { kind: 'report' }>;

export const NOT_MEASURED = 'not measured';

/** Findings shown before the "more" control. */
export const TOP_FINDINGS = 5;

export interface ReportFact {
  label: string;
  /** The run's own words for the value, or "not measured". */
  value: string;
  measured: boolean;
}

/** A fix for an AI crawler file whose check failed (robots.txt, llms.txt, ai.txt), in the classic report's words. */
export interface ReportCrawlerFix {
  kind: 'crawler';
  id: string;
  title: string;
  detail: string;
  optional: boolean;
}

export interface ReportFinding {
  kind: 'finding';
  id: string;
  title: string;
  severity: string;
  /** This run found it although it was marked done before: it is open again here, and says so. */
  foundAgain: boolean;
  /** The owner chose not to fix it. It is listed last and never reads as a priority. */
  setAside: boolean;
  /** The first open fix by severity: the classic report's "Your next fix". */
  next: boolean;
  /** How the run knows: the finding's own evidence sentence. */
  why: string;
  fix: string;
  /** Where the evidence came from, in the run's words. Null when the finding carries none. */
  evidenceSource: string | null;
}

export interface ReportModel {
  host: string;
  checked: string;
  facts: ReportFact[];
  /** This run's findings (the next open fix first), then the crawler file fixes. */
  findings: Array<ReportFinding | ReportCrawlerFix>;
  /** False when the run's findings could not be read: the screen says "not measured", never "none". */
  findingsRead: boolean;
  /** Checks the evidence review could not support, named and marked not measured. Null when there are none. */
  unmeasured: string | null;
  sources: Array<{ uri: string; title: string }>;
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

function evidenceSourceOf(evidence: unknown): string | null {
  if (!evidence || typeof evidence !== 'object' || !('evidenceSource' in evidence)) return null;
  const source = evidence.evidenceSource;
  // The screen ends the sentence itself.
  const text = typeof source === 'string' ? source.trim().replace(/\.+$/, '') : '';
  return text || null;
}

/**
 * The sources of a run that the report lists: web links that name the audited site or brand.
 * The receipt counts these too, so its number is the number of links on the report.
 */
export function citedSources(sources: ReadonlyArray<{ uri: string; title: string }>, host: string, brand?: string): Array<{ uri: string; title: string }> {
  return visibleGroundingSources(sources, { domain: host, brand });
}

export function reportModel(report: ReportOutcome, brand?: string): ReportModel {
  const host = hostOf(report.url);
  const facts: ReportFact[] = report.measured.map((badge) => {
    const measured = badge.status !== 'not_measured' && Boolean(badge.value?.trim());
    const value = measured ? `${badge.value!.trim()}${badge.status === 'estimated' ? ' (estimated)' : ''}` : NOT_MEASURED;
    return { label: badge.label, value, measured };
  });
  facts.push({
    label: 'Pages read',
    value: report.pagesRead > 0 ? String(report.pagesRead) : NOT_MEASURED,
    measured: report.pagesRead > 0,
  });

  const handed = report.findings ?? [];
  // Every row is one this run reported. A row the board still has as done was found again, so it is open here.
  const foundAgain = new Set(handed.filter((finding) => finding.status === 'done').map((finding) => finding.id));
  const fixes = handed
    .filter((finding) => !isDowngradedFinding(finding))
    .map((finding) => (foundAgain.has(finding.id) ? { ...finding, status: 'open' as const } : finding));
  // "Your next fix" is the first open fix. Nothing else is moved to the front.
  const next = pickPrimaryFinding(fixes.filter((finding) => finding.status !== 'wont_fix')) ?? null;
  const order = (f: (typeof fixes)[number]) => (f.status === 'wont_fix' ? 10 : 0) + (SEVERITY_RANK[f.severity] ?? 9);
  const boardFindings = [...fixes]
    .sort((a, b) => Number(b.id === next?.id) - Number(a.id === next?.id) || order(a) - order(b))
    .map((finding): ReportFinding => {
      const why = findingWhy(finding);
      return {
        kind: 'finding',
        id: finding.id,
        title: checkFixTitle(finding.id, finding.title),
        severity: finding.severity,
        foundAgain: foundAgain.has(finding.id),
        setAside: finding.status === 'wont_fix',
        next: finding.id === next?.id,
        why,
        fix: findingFix(finding, why),
        evidenceSource: evidenceSourceOf(finding.evidence),
      };
    });

  const crawler = crawlerFixes(report.crawlerChecks).map((fix): ReportCrawlerFix => (
    { kind: 'crawler', id: fix.id, title: fix.title, detail: fix.detail, optional: fix.optional }
  ));

  return {
    host,
    checked: dayLabel(report.checkedAt),
    facts,
    findings: [...boardFindings, ...crawler],
    findingsRead: report.findings !== null,
    unmeasured: unmeasuredNote(handed),
    sources: citedSources(report.sources, host, brand),
  };
}
