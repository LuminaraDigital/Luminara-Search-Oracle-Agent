/**
 * Free read-only site check for MCP. Reuses the Instant Audit crawler file
 * fetch, the readiness checks, the crawler fix list, and the homepage read.
 * It does not save a report and it does not write to the caller's site.
 */
import type { McpToolContext, McpToolDef, McpToolResult } from './mcpServer';
import { loadCrawlerSnapshot } from './llmCrawlerRoute';
import { readHomepage } from './probeCrawlRoute';
import { safePublicUrl } from './security';
import { crawlerFixes } from '../services/audit/crawlerFixes';
import {
  LLM_CRAWLER_BOTS,
  evaluateLlmCrawlerReadiness,
  type LlmCrawlerCheck,
  type LlmCrawlerSnapshot,
} from '../services/audit/llmCrawlerReadiness';
import { isOrganizationEntityType } from '../services/audit/brandName';
import { joinList } from '../services/audit/reportSentence';
import { HOMEPAGE_FAILURE_TEXT } from '../services/marketing/homepageSnippet';
import type { McpDailyUsage } from './mcpLimits';

type CheckStatus = 'pass' | 'fail' | 'not_measured';
type EvidenceLabel = 'Measured' | 'Not measured';

export type SiteCheckRow = {
  id: string;
  label: string;
  status: CheckStatus;
  evidence: EvidenceLabel;
  detail: string;
  evidenceUrl: string;
};

export type SiteSignal = {
  id: 'business_name' | 'business_suburb';
  label: string;
  evidence: EvidenceLabel;
  value: string | null;
  detail: string;
};

export type SiteFix = {
  id: string;
  title: string;
  detail: string;
  optional: boolean;
};

export type SiteCheckReport = {
  host: string;
  readOnly: true;
  crawlersChecked: readonly string[];
  checks: SiteCheckRow[];
  schemaTypes: string[] | null;
  signals: SiteSignal[];
  fixes: SiteFix[];
  callsRemainingToday: number | null;
};

const IDENTITY_FIX: SiteFix = {
  id: 'fix-business-identity',
  title: 'Add a business identity tag',
  detail: 'Add a business identity tag in the page header so the page names the business and its URL.',
  optional: false,
};

function textResult(text: string, structured?: Record<string, unknown>, isError = false): McpToolResult {
  return { text, structuredContent: structured, isError };
}

function targetOf(args: Record<string, unknown>): string {
  const url = typeof args.url === 'string' ? args.url.trim() : '';
  const domain = typeof args.domain === 'string' ? args.domain.trim() : '';
  return url || domain;
}

function row(check: LlmCrawlerCheck, evidenceUrl: string): SiteCheckRow {
  return {
    id: check.id,
    label: check.label,
    status: check.status,
    evidence: check.status === 'not_measured' ? 'Not measured' : 'Measured',
    detail: check.detail,
    evidenceUrl,
  };
}

function signal(
  id: SiteSignal['id'],
  label: string,
  value: string,
  unread: string,
  empty: string,
  pageRead: boolean,
): SiteSignal {
  if (!pageRead) return { id, label, evidence: 'Not measured', value: null, detail: unread };
  if (!value) return { id, label, evidence: 'Not measured', value: null, detail: empty };
  return { id, label, evidence: 'Measured', value, detail: 'Stated on the homepage.' };
}

type HomepageRead = Awaited<ReturnType<typeof readHomepage>>;

function identityRow(hostOrigin: string, homepage: HomepageRead): { row: SiteCheckRow; types: string[] | null } {
  const evidenceUrl = homepage.page?.finalUrl || `${hostOrigin}/`;
  if (!homepage.page) {
    return {
      types: null,
      row: {
        id: 'business_identity',
        label: 'Business identity tag',
        status: 'not_measured',
        evidence: 'Not measured',
        detail: HOMEPAGE_FAILURE_TEXT[homepage.pageReason],
        evidenceUrl,
      },
    };
  }
  const types = homepage.page.jsonLdTypes;
  const identity = types.filter((type) => isOrganizationEntityType(type));
  if (identity.length > 0) {
    return {
      types,
      row: {
        id: 'business_identity',
        label: 'Business identity tag',
        status: 'pass',
        evidence: 'Measured',
        detail: `A business identity tag is on the homepage: ${joinList(identity)}.`,
        evidenceUrl,
      },
    };
  }
  const seen = types.length ? joinList(types.slice(0, 6)) : 'none';
  return {
    types,
    row: {
      id: 'business_identity',
      label: 'Business identity tag',
      status: 'fail',
      evidence: 'Measured',
      detail: `Tags on the page: ${seen}. A business identity tag was not among them.`,
      evidenceUrl,
    },
  };
}

export function buildSiteCheckReport(input: {
  host: string;
  origin: string;
  snapshot: LlmCrawlerSnapshot;
  homepage: HomepageRead;
  usage: McpDailyUsage | null;
}): SiteCheckReport {
  const readiness = evaluateLlmCrawlerReadiness(input.snapshot);
  const fileUrl: Record<string, string> = {
    llms_txt: `${input.origin}/llms.txt`,
    llms_structure: `${input.origin}/llms.txt`,
    ai_bot_directives: `${input.origin}/robots.txt`,
    cite_paths: `${input.origin}/robots.txt`,
    ai_txt: `${input.origin}/ai.txt`,
  };
  const checks = readiness.checks.map((check) => row(check, fileUrl[check.id] || input.origin));
  const identity = identityRow(input.origin, input.homepage);
  checks.push(identity.row);
  const name = input.homepage.page ? input.homepage.signals.agencyName : '';
  const suburb = input.homepage.page ? input.homepage.signals.suburb : '';
  const crawler = crawlerFixes(readiness.checks);
  const fixes = [
    ...crawler.filter((fix) => !fix.optional),
    ...(identity.row.status === 'fail' ? [IDENTITY_FIX] : []),
    ...crawler.filter((fix) => fix.optional),
  ];
  return {
    host: input.host,
    readOnly: true,
    crawlersChecked: LLM_CRAWLER_BOTS,
    checks,
    schemaTypes: identity.types,
    signals: [
      signal('business_name', 'Business name', name, 'The homepage was not read.', 'The homepage did not state a business name.', input.homepage.page !== null),
      signal('business_suburb', 'Suburb or locality', suburb, 'The homepage was not read.', 'The homepage did not state a suburb or locality.', input.homepage.page !== null),
    ],
    fixes,
    callsRemainingToday: input.usage ? input.usage.remaining : null,
  };
}

function statusHead(check: SiteCheckRow): string {
  if (check.status === 'not_measured') return 'Not measured';
  return `${check.status === 'pass' ? 'Pass' : 'Fail'} (Measured)`;
}

export function formatSiteCheck(report: SiteCheckReport): string {
  const needed = report.fixes.filter((fix) => !fix.optional);
  const optional = report.fixes.filter((fix) => fix.optional);
  const remaining = report.callsRemainingToday === null
    ? 'no daily cap'
    : String(report.callsRemainingToday);
  const lines = [
    `Site check: ${report.host}`,
    'Read-only. Nothing on the site was changed.',
    'Evidence is Measured or Not measured. This check does not estimate.',
    `AI crawlers checked: ${joinList(report.crawlersChecked)}.`,
    `MCP calls remaining today: ${remaining}`,
    '',
    ...report.checks.map((check) => `${check.label}: ${statusHead(check)}. ${check.detail} Evidence: ${check.evidenceUrl}`),
    '',
    ...report.signals.map((item) => (
      item.value
        ? `${item.label}: Measured. ${item.value}`
        : `${item.label}: Not measured. ${item.detail}`
    )),
    '',
    needed.length
      ? 'What to fix next:'
      : 'What to fix next: none of these checks need a fix.',
    ...needed.map((fix, index) => `${index + 1}. ${fix.title}. ${fix.detail}`),
    ...optional.map((fix) => `${fix.title}. ${fix.detail}`),
  ];
  return lines.join('\n');
}

export async function runSiteCheck(
  args: Record<string, unknown>,
  ctx: Pick<McpToolContext, 'dailyUsage'>,
  fetcher: typeof fetch = globalThis.fetch,
): Promise<McpToolResult> {
  const raw = targetOf(args);
  if (!raw) {
    return textResult('Pass a public domain or URL as url or domain.', { code: 'MISSING_URL' }, true);
  }
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  const page = safePublicUrl(withScheme);
  if (!page) {
    return textResult(
      'URL is not a public http(s) host. Localhost, private addresses and internal names are refused.',
      { code: 'UNSAFE_URL' },
      true,
    );
  }
  if (page.port) {
    return textResult("Use the site's normal address, without a port number.", { code: 'UNSAFE_URL' }, true);
  }
  const host = page.hostname.replace(/\.$/, '');
  const origin = `${page.protocol}//${host}`;
  const [loaded, homepage] = await Promise.all([
    loadCrawlerSnapshot(origin, fetcher),
    readHomepage(`${origin}/`, fetcher),
  ]);
  if (!loaded.ok) return textResult(loaded.error, { code: loaded.code }, true);
  const report = buildSiteCheckReport({
    host,
    origin,
    snapshot: loaded.snapshot,
    homepage,
    usage: ctx.dailyUsage,
  });
  return textResult(formatSiteCheck(report), { ...report });
}

export const SITE_CHECK_MCP_TOOLS: McpToolDef[] = [
  {
    name: 'run_site_check',
    title: 'Site check',
    description:
      'Uses no credits and counts toward the daily MCP call limit. Reads one public site: AI crawler access in robots.txt, llms.txt, optional ai.txt, and the homepage business identity tag. Returns Measured or Not measured with evidence URLs and what to fix next. Does not change the site and does not save a report. Refuses localhost, private addresses and internal names.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public domain or http(s) URL. Pass this or domain.' },
        domain: { type: 'string', description: 'Public domain or http(s) URL. Pass this or url.' },
      },
      additionalProperties: false,
    },
    handler: (args, ctx) => runSiteCheck(args, ctx),
  },
];
