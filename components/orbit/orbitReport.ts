/**
 * What the Orbit report screen says (ReportView.tsx), built only from what the audit handed over
 * when it settled: its measured badges, the findings it put on the board, its AI crawler file
 * checks, and its sources. The
 * wording helpers are the classic report's own, so a finding reads the same in both places. A
 * value the run did not measure reads "not measured"; nothing here is worked out or written for effect.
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
  done: boolean;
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
  /** The board's findings (the next open fix first), then the crawler file fixes. */
  findings: Array<ReportFinding | ReportCrawlerFix>;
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

  const fixes = report.findings.filter((finding) => !isDowngradedFinding(finding));
  const primary = pickPrimaryFinding(fixes);
  // "Your next fix" is an open fix. With every fix done there is none, and nothing is moved to the front.
  const next = primary && primary.status !== 'done' ? primary : null;
  const order = (f: (typeof fixes)[number]) => (f.status === 'done' || f.status === 'wont_fix' ? 10 : 0) + (SEVERITY_RANK[f.severity] ?? 9);
  const boardFindings = [...fixes]
    .sort((a, b) => Number(b.id === next?.id) - Number(a.id === next?.id) || order(a) - order(b))
    .map((finding): ReportFinding => {
      const why = findingWhy(finding);
      return {
        kind: 'finding',
        id: finding.id,
        title: checkFixTitle(finding.id, finding.title),
        severity: finding.severity,
        done: finding.status === 'done',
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
    unmeasured: unmeasuredNote(report.findings),
    sources: visibleGroundingSources(report.sources, { domain: host, brand }),
  };
}
