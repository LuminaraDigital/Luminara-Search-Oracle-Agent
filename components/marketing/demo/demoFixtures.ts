/**
 * Sample Instant Audit playback for the landing Visibility Probe.
 * Fixtures only. Never invent live SEO metrics. Never mark engines Measured.
 */
import { EMPTY_SITE_INPUT_MESSAGE } from '../../../services/audit/auditTargetUrl';
import type { AiAnswerSample } from '../../../services/audit/aiAnswerSample';
import type { HomepageHead, HomepageReadFailure } from '../../../services/marketing/homepageSnippet';
export type DemoPhase =
  | 'empty'
  | 'typing'
  | 'analyzing'
  | 'results_sample'
  | 'error';

export type DemoEngineId = 'crawl_readiness' | 'web_serp' | 'google_aio' | 'chatgpt' | 'perplexity';

export type DemoEngineStatus = 'idle' | 'pending' | 'measured' | 'estimated' | 'not_measured';

export type DemoFocus = 'SEO' | 'AEO' | 'GEO';

export interface DemoEngineRow {
  id: DemoEngineId;
  label: string;
  status: DemoEngineStatus;
  note: string;
}

export interface DemoFixture {
  domain: string;
  focus: DemoFocus;
  verdict: string;
  shipAction: string;
  engines: DemoEngineRow[];
  /** Live homepage read. Undefined for a sample, null with a reason when it could not be read. */
  page?: HomepageHead | null;
  pageReason?: HomepageReadFailure | null;
  /** ISO time of the read. A cached result keeps its original time. */
  checkedAt?: string;
  /** Capped Tavily sample from the free check. Absent on an older Worker. */
  aiSample?: AiAnswerSample;
  /** Which crawl files the live check found. Absent for a sample. */
  crawlFiles?: { robotsPresent: boolean; llmsPresent: boolean };
}

export const DEMO_PRESETS = ['luminarasuite.com', 'example.com', 'yourbrand.com'] as const;

/** Sample-only fixture: every engine is not_measured. Measured requires a Live collection. */
export const SAMPLE_FIXTURE: DemoFixture = {
  domain: 'luminarasuite.com',
  focus: 'AEO',
  verdict:
    'Sample scout only: this is the shape of a report, not Live evidence for the domain you typed.',
  shipAction: 'Create a free account and run Instant Audit for a site and web-search check. Live answers from specific AI products stay Not measured unless you are on Agency or you connect your own search login.',
  engines: [
    {
      id: 'web_serp',
      label: 'Search results',
      status: 'not_measured',
      note: 'Sample · Not measured. A signed-in audit can check live web search.',
    },
    {
      id: 'google_aio',
      label: 'AI answers',
      status: 'not_measured',
      note: 'Sample · Not measured. Agency measures this.',
    },
    {
      id: 'chatgpt',
      label: 'AI answers',
      status: 'not_measured',
      note: 'Sample · Not measured. Agency measures this.',
    },
    {
      id: 'perplexity',
      label: 'AI answers',
      status: 'not_measured',
      note: 'Sample · Not measured. Agency measures this.',
    },
  ],
};

/** What the anonymous check really does: it reads crawl files. It never asks an answer engine. */
/** The homepage read is the slowest, so it is the last stage shown. */
export const ANALYZE_STAGES = ['Reading robots.txt…', 'Reading llms.txt and ai.txt…', 'Reading your homepage…'] as const;

/** Drop a repeated scheme so the probe prefix is not shown twice. */
export function visibleProbeHost(raw: string): string {
  let value = raw.trim();
  while (/^https?:\/\/\s*/i.test(value)) {
    value = value.replace(/^https?:\/\/\s*/i, '');
  }
  return value;
}

export function normalizeDemoUrl(raw: string): { ok: true; host: string } | { ok: false; error: string } {
  const trimmed = visibleProbeHost(raw).toLowerCase();
  if (!trimmed) return { ok: false, error: EMPTY_SITE_INPUT_MESSAGE };
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withProto);
    const host = u.hostname.replace(/^www\./, '');
    if (!host || !host.includes('.')) return { ok: false, error: 'Use a full domain like yourbrand.com.' };
    return { ok: true, host };
  } catch {
    return { ok: false, error: 'That does not look like a valid URL.' };
  }
}

export function idleEngines(): DemoEngineRow[] {
  return [
    {
      id: 'crawl_readiness',
      label: 'Crawl readiness',
      status: 'idle',
      note: 'Not measured until run',
    },
    { id: 'web_serp', label: 'Search results', status: 'idle', note: 'Not measured until run' },
    { id: 'google_aio', label: 'AI answers', status: 'idle', note: 'Not measured on Free, Starter and Growth. Agency measures this.' },
    { id: 'chatgpt', label: 'AI answers', status: 'idle', note: 'Not measured on Free, Starter and Growth. Agency measures this.' },
    { id: 'perplexity', label: 'AI answers', status: 'idle', note: 'Not measured on Free, Starter and Growth. Agency measures this.' },
  ];
}

/** Sample fixture engines (no crawl row). Engines stay not_measured. */
export function sampleEngineRowsForHost(host: string): DemoEngineRow[] {
  return SAMPLE_FIXTURE.engines.map((row) => ({
    ...row,
    note: row.note.replace('the domain you typed', host),
  }));
}

/**
 * Named AI products stay not measured on the free check.
 * The Search results row uses the Tavily sample label when that sample was measured.
 */
export function engineRowsForProbe(
  host: string,
  sample?: { status: string; label: string } | null,
): DemoEngineRow[] {
  const rows = sampleEngineRowsForHost(host);
  if (!sample || sample.status !== 'measured' || !sample.label.trim()) return rows;
  return rows.map((row) => (
    row.id === 'web_serp' ? { ...row, status: 'measured', note: sample.label } : row
  ));
}
