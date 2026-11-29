/**
 * The part of an Instant Audit the history row must keep so reopening it
 * shows the same verdict, checks, crawler rows, evidence line, and fix list.
 * The report text stays in reportExcerpt. This object is the structured card.
 */
import type { ReportFocus } from '../../types';
import { isLlmCrawlerCheckId, type LlmCrawlerCheck, type LlmCrawlerStatus } from './llmCrawlerReadiness';
import { isTeaserFailureCode, type TeaserFailureCode } from './teaserFailureCodes';

const CRAWLER_STATUS: readonly LlmCrawlerStatus[] = ['pass', 'fail', 'not_measured'];
const BADGE_STATUS = ['measured', 'estimated', 'not_measured'] as const;
type SavedBadgeStatus = (typeof BADGE_STATUS)[number];

export type SavedScoutBadge = {
  label: string;
  status: SavedBadgeStatus;
  value?: string;
};
const SEVERITY = ['critical', 'high', 'medium', 'low'] as const;
const FINDING_STATUS = ['open', 'in_progress', 'done', 'wont_fix'] as const;
const ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

export type SavedAuditFinding = {
  id: string;
  title: string;
  description: string;
  severity: (typeof SEVERITY)[number];
  status: (typeof FINDING_STATUS)[number];
};

export type SavedAuditView = {
  domain: string;
  brand?: string;
  verdict: string;
  verdictMarkdown: string;
  evidenceUsed: string;
  topFix: string;
  nextStep: string;
  badges: SavedScoutBadge[];
  crawlerChecks: LlmCrawlerCheck[];
  failed: string[];
  failureCodes: TeaserFailureCode[];
  evidenceEmpty: boolean;
  degraded: boolean;
  banner?: string;
  measurementStatus: 'measured' | 'not_measured';
  healthSite: boolean;
  sources: Array<{ uri: string; title: string }>;
  findings: SavedAuditFinding[];
  mentions: { mentioned: number; total: number } | null;
};

export type RestoredAuditReport = {
  text: string;
  sources: Array<{ uri: string; title: string }>;
  healthSite: boolean;
  empiricalSummary?: {
    targetDomain: string;
    brandName: string;
    totalQueriesTested: number;
    queriesCitedCount: number;
    citationRatePercent: number | null;
    topCitedCompetitor: string | null;
    evidenceList: [];
    entityClarityScore: null;
    lastAudited: number;
    measurementStatus: 'measured';
    webResultsMentioned: number;
    webResultsTotal: number;
  };
};

export type RestoredAudit = {
  focus: ReportFocus;
  domain: string;
  scout: {
    domain: string;
    brand?: string;
    verdict: string;
    verdictMarkdown: string;
    evidenceUsed: string;
    topFix: string;
    nextStep: string;
    badges: SavedScoutBadge[];
    crawlerChecks: LlmCrawlerCheck[];
    failed: string[];
    failureCodes: TeaserFailureCode[];
    evidenceEmpty: boolean;
    degraded: boolean;
    banner?: string;
    measured?: { shareOfVoice: number; tavilyResultCount: number };
  } | null;
  measurement: 'measured' | 'not_measured' | null;
  findings: Array<{
    id: string;
    domain: string;
    stableKey: string;
    category: 'content_quality';
    severity: SavedAuditFinding['severity'];
    title: string;
    description: string;
    status: SavedAuditFinding['status'];
  }>;
  report: RestoredAuditReport;
};

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) out[key] = inner;
  return out;
}

function clip(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  if (typeof value !== 'string') return null;
  for (const item of allowed) {
    if (item === value) return item;
  }
  return null;
}

function mentionsOf(mentioned: unknown, total: unknown): SavedAuditView['mentions'] {
  if (typeof mentioned !== 'number' || typeof total !== 'number') return null;
  if (!Number.isInteger(mentioned) || !Number.isInteger(total)) return null;
  if (total <= 0 || total > 100 || mentioned < 0 || mentioned > total) return null;
  return { mentioned, total };
}

function parseMentions(raw: unknown): SavedAuditView['mentions'] {
  const row = record(raw);
  if (!row) return null;
  return mentionsOf(row.mentioned, row.total);
}

function parseBadges(raw: unknown): SavedScoutBadge[] {
  if (!Array.isArray(raw)) return [];
  const badges: SavedScoutBadge[] = [];
  for (const item of raw) {
    const row = record(item);
    if (!row) continue;
    const status = oneOf(row.status, BADGE_STATUS);
    const label = clip(row.label, 80);
    if (!status || !label) continue;
    const value = clip(row.value, 160);
    badges.push(value ? { label, status, value } : { label, status });
    if (badges.length === 8) break;
  }
  return badges;
}

function parseCrawlers(raw: unknown): LlmCrawlerCheck[] {
  if (!Array.isArray(raw)) return [];
  const checks: LlmCrawlerCheck[] = [];
  for (const item of raw) {
    const row = record(item);
    if (!row) continue;
    const id = typeof row.id === 'string' && isLlmCrawlerCheckId(row.id) ? row.id : null;
    const status = oneOf(row.status, CRAWLER_STATUS);
    if (!id || !status) continue;
    checks.push({
      id,
      label: clip(row.label, 80) || id,
      status,
      detail: clip(row.detail, 300),
    });
    if (checks.length === 8) break;
  }
  return checks;
}

function parseFindings(raw: unknown): SavedAuditFinding[] {
  if (!Array.isArray(raw)) return [];
  const findings: SavedAuditFinding[] = [];
  for (const item of raw) {
    const row = record(item);
    if (!row || typeof row.id !== 'string' || !ID_RE.test(row.id)) continue;
    const title = clip(row.title, 200);
    if (!title) continue;
    findings.push({
      id: row.id,
      title,
      description: clip(row.description, 500),
      severity: oneOf(row.severity, SEVERITY) || 'medium',
      status: oneOf(row.status, FINDING_STATUS) || 'open',
    });
    if (findings.length === 20) break;
  }
  return findings;
}

function parseSources(raw: unknown): SavedAuditView['sources'] {
  if (!Array.isArray(raw)) return [];
  const sources: SavedAuditView['sources'] = [];
  for (const item of raw) {
    const row = record(item);
    if (!row || typeof row.uri !== 'string' || !/^https?:\/\//i.test(row.uri)) continue;
    sources.push({ uri: row.uri.slice(0, 500), title: clip(row.title, 200) });
    if (sources.length === 12) break;
  }
  return sources;
}

function parseCodes(raw: unknown): TeaserFailureCode[] {
  if (!Array.isArray(raw)) return [];
  const codes: TeaserFailureCode[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && isTeaserFailureCode(item)) codes.push(item);
  }
  return codes.slice(0, 8);
}

/** Drops a view that cannot name a domain or a measurement. Strings are clipped, not rejected. */
export function parseSavedView(raw: unknown): SavedAuditView | null {
  const row = typeof raw === 'string' ? record(safeJson(raw)) : record(raw);
  if (!row) return null;
  const domain = clip(row.domain, 253);
  const measurementStatus = oneOf(row.measurementStatus, ['measured', 'not_measured'] as const);
  if (!domain || !measurementStatus) return null;
  if (typeof row.evidenceEmpty !== 'boolean' || typeof row.degraded !== 'boolean') return null;
  const brand = clip(row.brand, 120);
  const banner = clip(row.banner, 400);
  return {
    domain,
    ...(brand ? { brand } : {}),
    verdict: clip(row.verdict, 4000),
    verdictMarkdown: clip(row.verdictMarkdown, 8000),
    evidenceUsed: clip(row.evidenceUsed, 500),
    topFix: clip(row.topFix, 500),
    nextStep: clip(row.nextStep, 500),
    badges: parseBadges(row.badges),
    crawlerChecks: parseCrawlers(row.crawlerChecks),
    failed: Array.isArray(row.failed) ? row.failed.filter((item): item is string => typeof item === 'string').slice(0, 8).map((item) => item.slice(0, 300)) : [],
    failureCodes: parseCodes(row.failureCodes),
    evidenceEmpty: row.evidenceEmpty,
    degraded: row.degraded,
    ...(banner ? { banner } : {}),
    measurementStatus,
    healthSite: row.healthSite === true,
    sources: parseSources(row.sources),
    findings: parseFindings(row.findings),
    mentions: parseMentions(row.mentions),
  };
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function buildSavedAuditView(input: {
  summary: {
    domain: string;
    brand?: string;
    verdict: string;
    verdictMarkdown: string;
    evidenceUsed: string;
    topFix: string;
    nextStep: string;
    badges: ReadonlyArray<{ label: string; status: string; value?: string }>;
    crawlerChecks: readonly LlmCrawlerCheck[];
    failed: readonly string[];
    failureCodes: readonly string[];
    evidenceEmpty: boolean;
    degraded: boolean;
    banner?: string;
    measured?: { shareOfVoice?: number | null; tavilyResultCount?: number | null };
  };
  measurementStatus: 'measured' | 'not_measured';
  healthSite: boolean;
  sources?: Array<{ uri: string; title: string }>;
  findings?: ReadonlyArray<{ id?: string; title?: string; description?: string; severity?: string; status?: string }>;
}): SavedAuditView | null {
  return parseSavedView({
    domain: input.summary.domain,
    brand: input.summary.brand,
    verdict: input.summary.verdict,
    verdictMarkdown: input.summary.verdictMarkdown,
    evidenceUsed: input.summary.evidenceUsed,
    topFix: input.summary.topFix,
    nextStep: input.summary.nextStep,
    badges: input.summary.badges,
    crawlerChecks: input.summary.crawlerChecks,
    failed: input.summary.failed,
    failureCodes: input.summary.failureCodes,
    evidenceEmpty: input.summary.evidenceEmpty,
    degraded: input.summary.degraded,
    banner: input.summary.banner,
    measurementStatus: input.measurementStatus,
    healthSite: input.healthSite,
    sources: input.sources || [],
    findings: input.findings || [],
    mentions: mentionsOf(input.summary.measured?.shareOfVoice, input.summary.measured?.tavilyResultCount),
  });
}

function focusOf(value: string): ReportFocus {
  if (value === 'SEO' || value === 'GEO') return value;
  return 'AEO';
}

function percentOrNull(value: number | null): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) return null;
  return value;
}

export function restoreSavedAudit(entry: {
  focus: string;
  domain: string;
  measuredAt: number;
  reportExcerpt: string;
  citationRatePercent: number | null;
  topCompetitor: string | null;
  savedView?: unknown;
}): RestoredAudit {
  const view = parseSavedView(entry.savedView);
  const domain = view?.domain || entry.domain;
  const report: RestoredAuditReport = {
    text: entry.reportExcerpt,
    sources: view?.sources || [],
    healthSite: view?.healthSite === true,
  };
  if (!view) {
    return { focus: focusOf(entry.focus), domain: entry.domain, scout: null, measurement: null, findings: [], report };
  }
  if (view.mentions && view.measurementStatus === 'measured') {
    report.empiricalSummary = {
      targetDomain: view.domain,
      brandName: view.brand || view.domain,
      totalQueriesTested: 0,
      queriesCitedCount: 0,
      citationRatePercent: percentOrNull(entry.citationRatePercent),
      topCitedCompetitor: entry.topCompetitor,
      evidenceList: [],
      entityClarityScore: null,
      lastAudited: entry.measuredAt,
      measurementStatus: 'measured',
      webResultsMentioned: view.mentions.mentioned,
      webResultsTotal: view.mentions.total,
    };
  }
  const scout = {
    domain: view.domain,
    ...(view.brand ? { brand: view.brand } : {}),
    verdict: view.verdict,
    verdictMarkdown: view.verdictMarkdown,
    evidenceUsed: view.evidenceUsed,
    topFix: view.topFix,
    nextStep: view.nextStep,
    badges: view.badges,
    crawlerChecks: view.crawlerChecks,
    failed: view.failed,
    failureCodes: view.failureCodes,
    evidenceEmpty: view.evidenceEmpty,
    degraded: view.degraded,
    ...(view.banner ? { banner: view.banner } : {}),
    ...(view.mentions
      ? { measured: { shareOfVoice: view.mentions.mentioned, tavilyResultCount: view.mentions.total } }
      : {}),
  };
  return {
    focus: focusOf(entry.focus),
    domain,
    scout,
    measurement: view.measurementStatus,
    findings: view.findings.map((finding) => ({
      id: finding.id,
      domain: view.domain,
      stableKey: finding.id,
      category: 'content_quality',
      severity: finding.severity,
      title: finding.title,
      description: finding.description,
      status: finding.status,
    })),
    report,
  };
}
