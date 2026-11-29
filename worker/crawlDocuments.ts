/**
 * Crawl surfaces served by the Worker (and mirrored under public/ for Vite).
 * Keep copy factual; no invented metrics.
 */
import { CHECKOUT_TERM_LINE, listPriceSummary } from '../components/paywall/planCopy';
import { PAID_PLAN_PRICES, type PaidPlanId } from '../components/paywall/planPrices';
import { LIVE_ANSWER_CHECKS } from '../services/marketing/engineCoverage';
import { REAL_ESTATE_AUDIENCE } from '../services/marketing/marketingHeroCopy';
import { PLAY_STORE_URL, TELEGRAM_BOT_URL, TELEGRAM_MINI_APP_PUBLIC_URL } from '../services/marketing/platformSurfaces';
import { HUB_PAGES, HUB_REVIEWED } from '../services/marketing/seoHubPages';
import { FREE_TOOLS, FREE_TOOLS_PATH } from '../services/marketing/freeTools';
import { LEARN_ARTICLES, LEARN_INDEX, LEARN_PATH } from '../services/marketing/learnPages';
import { COMPANY_SERVICES_URL, COMPANY_SITE_URL } from '../services/legal/consumerTerms';
import { PLAN_ENTITLEMENTS } from '../services/plans/planEntitlements';
import { MCP_PUBLIC_URL } from '../services/mcp/publicServer';

export const ROBOTS_TXT = `# Luminara Suite crawl policy
# Public marketing pages, /llms.txt, /llm.txt, /ai.txt, and redacted /share/teaser/ cards are meant to be cited.
# Share URLs under /share/ are unlisted (not in the sitemap) and served noindex. They are
# allowed here only so link unfurls can fetch the preview HTML.
# Attestation verify, API, and OAuth stay disallowed.
# Named AI crawlers repeat the same Allow and Disallow rules as User-agent: * so the allow is explicit.
# Content-Signal on User-agent: * prefers search and reference use, and asks not to train. Named AI crawlers stay allowed.
# User-triggered fetchers may ignore robots.txt. This file does not grant access to /api/ or account data.

User-agent: GPTBot
User-agent: OAI-SearchBot
User-agent: ChatGPT-User
User-agent: ClaudeBot
User-agent: Claude-SearchBot
User-agent: PerplexityBot
User-agent: Perplexity-User
User-agent: Google-Extended
User-agent: Applebot-Extended
Allow: /
Allow: /how-it-works
Allow: /ai
Allow: /why
Allow: /pricing
Allow: /methodology
Allow: /white-paper
Allow: /sample-report
Allow: /privacy
Allow: /terms
Allow: /faq
Allow: /contact
Allow: /desktop
Allow: /compare/
Allow: /best/
Allow: /learn/
Allow: /docs/
Allow: /docs/what-is-aeo.html
Allow: /llms.txt
Allow: /llm.txt
Allow: /ai.txt
Allow: /sitemap.xml
Allow: /share/
Allow: /share/teaser/
Disallow: /api/
Disallow: /verify/
Disallow: /reports/
Disallow: /oauth/

User-agent: *
Content-Signal: search=yes,ai-train=no,use=reference
Allow: /
Allow: /how-it-works
Allow: /ai
Allow: /why
Allow: /pricing
Allow: /methodology
Allow: /white-paper
Allow: /sample-report
Allow: /privacy
Allow: /terms
Allow: /faq
Allow: /contact
Allow: /desktop
Allow: /compare/
Allow: /best/
Allow: /learn/
Allow: /docs/
Allow: /docs/what-is-aeo.html
Allow: /llms.txt
Allow: /llm.txt
Allow: /ai.txt
Allow: /sitemap.xml
Allow: /share/
Allow: /share/teaser/
Disallow: /api/
Disallow: /verify/
Disallow: /reports/
Disallow: /oauth/

Sitemap: https://www.luminarasuite.com/sitemap.xml
Sitemap: https://luminarasuite.com/sitemap.xml
`;

const PRODUCTION_CRAWL_HOSTS = new Set(['luminarasuite.com', 'www.luminarasuite.com']);
const STAGING_CRAWL_HOST = 'staging.luminarasuite.com';

/**
 * Staging is not for indexing. Production hostnames stay indexable even when ENVIRONMENT is wrong.
 * Any other host is treated as staging only when ENVIRONMENT is staging.
 */
export function isStagingCrawlHost(hostname: string, environment: string | undefined): boolean {
  const host = hostname.toLowerCase().split(':')[0];
  if (PRODUCTION_CRAWL_HOSTS.has(host)) return false;
  if (host === STAGING_CRAWL_HOST) return true;
  return String(environment || '').trim().toLowerCase() === 'staging';
}

export const STAGING_ROBOTS_TXT = `# Staging is not for search indexing.
User-agent: *
Disallow: /
`;

export function robotsTxtForHost(hostname: string, environment: string | undefined): string {
  return isStagingCrawlHost(hostname, environment) ? STAGING_ROBOTS_TXT : ROBOTS_TXT;
}

/** Adds X-Robots-Tag on staging responses. Production responses are returned unchanged. */
export function applyHostRobots(url: URL, environment: string | undefined, res: Response): Response {
  if (!isStagingCrawlHost(url.hostname, environment)) return res;
  const headers = new Headers(res.headers);
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/**
 * Git commit date (YYYY-MM-DD) of the page source.
 * Hub pages share seoHubPages.ts. Free tools share freeTools.ts.
 * A path listed here overrides that shared date. Update an entry when its source changes.
 */
const SITEMAP_LASTMOD: Record<string, string> = {
  '/': '2026-11-15',
  '/how-it-works': '2026-11-15',
  '/ai': '2026-10-31',
  '/why': '2026-11-15',
  '/pricing': '2026-11-15',
  '/methodology': '2026-11-15',
  '/white-paper': '2026-11-17',
  '/sample-report': '2026-10-22',
  '/privacy': '2026-11-15',
  '/terms': '2026-11-15',
  '/faq': '2026-11-15',
  '/contact': '2026-11-15',
  '/docs/mcp.html': '2026-11-15',
  '/docs/what-is-aeo.html': '2026-11-15',
  '/desktop': '2026-11-02',
  '/best/ai-visibility-tools-with-mcp': '2026-11-15',
  '/learn': '2026-11-17',
  '/learn/what-is-aeo': '2026-11-15',
  '/learn/how-ai-recommends-an-agency': '2026-11-15',
  '/learn/llms-txt-for-real-estate': '2026-11-15',
  '/learn/robots-txt-and-ai-crawlers': '2026-11-15',
  '/learn/real-estate-agent-schema': '2026-11-15',
  '/learn/suburb-pages': '2026-11-15',
  '/learn/check-if-ai-names-your-agency': '2026-11-15',
  '/learn/claim-your-agency-in-chatgpt': '2026-11-17',
  '/learn/mcp-for-marketing-data': '2026-11-15',
  '/llms.txt': '2026-11-17',
  '/ai.txt': '2026-11-15',
};

const HUB_LASTMOD = '2026-10-31';
const FREE_TOOLS_LASTMOD = '2026-10-28';

function sitemapLastmod(path: string): string {
  const dated = SITEMAP_LASTMOD[path];
  if (dated) return dated;
  if (path.startsWith('/compare/') || path.startsWith('/best/')) return HUB_LASTMOD;
  if (path === FREE_TOOLS_PATH || path.startsWith('/free-tools/')) return FREE_TOOLS_LASTMOD;
  throw new Error(`sitemap lastmod missing for ${path}`);
}

function sitemapPaths(): string[] {
  return [
    '/',
    '/how-it-works',
    '/ai',
    '/why',
    '/pricing',
    '/methodology',
    '/white-paper',
    '/sample-report',
    '/privacy',
    '/terms',
    '/faq',
    '/contact',
    '/docs/mcp.html',
    '/docs/what-is-aeo.html',
    '/desktop',
    ...HUB_PAGES.map((page) => page.path),
    LEARN_PATH,
    ...LEARN_ARTICLES.map((article) => article.path),
    FREE_TOOLS_PATH,
    ...FREE_TOOLS.map((tool) => tool.path),
    '/llms.txt',
    '/ai.txt',
  ];
}

export function buildSitemapXml(origin: string = 'https://www.luminarasuite.com'): string {
  const base = origin.replace(/\/+$/, '');
  const urls = sitemapPaths().map((path) => {
    const loc = path === '/' ? `${base}/` : `${base}${path}`;
    return `  <url><loc>${loc}</loc><lastmod>${sitemapLastmod(path)}</lastmod></url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>
`;
}

export const SITEMAP_XML = buildSitemapXml('https://www.luminarasuite.com');

function llmsPaidPlanBlock(): string {
  const ids: PaidPlanId[] = ['starter', 'growth', 'agency'];
  return ids.map((id) => {
    const price = PAID_PLAN_PRICES[id];
    const ent = PLAN_ENTITLEMENTS[id];
    const parts = [
      `${ent.title}: list price ${price.audLabel}, pay ${price.starsLabel}`,
      `${ent.domainLimit} monitored domains`,
      ent.mcpDailyCallLimit ? `IDE access, ${ent.mcpDailyCallLimit} MCP calls a day` : 'IDE access, no daily MCP cap',
      ent.shareDailyLimit ? `${ent.shareDailyLimit} share links a day` : 'Share links, no daily cap',
    ];
    if (ent.scheduledReaudit !== 'none') {
      const cadence = ent.scheduledReaudit.charAt(0).toUpperCase() + ent.scheduledReaudit.slice(1);
      parts.push(`${cadence} re-audit reminders in Telegram`);
    }
    if (ent.apiAccess) parts.push('API access');
    if (ent.agencyClientLimit > 0) {
      parts.push(`${ent.agencyClientLimit} client workspaces`);
    }
    if (id === 'agency') {
      parts.push('Daily drift check');
      if (ent.whiteLabelPdf) parts.push('White-label PDF');
      parts.push(LIVE_ANSWER_CHECKS);
    }
    const line = parts.join('. ');
    return `- ${line.endsWith('.') ? line : `${line}.`}`;
  }).join('\n');
}

export const LLMS_TXT = `# Luminara Suite

> Luminara Suite checks a website and live web search, then ranks one next fix. ${LIVE_ANSWER_CHECKS} Web app, Android on Google Play, Windows desktop, and a Telegram Mini App.

## Methodology

Instant Audit fetches a public page and a search sample when the hosted rail or the caller's keys allow it, then ranks one next fix from that evidence. LLM crawler checks read robots.txt, llms.txt, and optional ai.txt. Each check is pass, fail, or not_measured. None of them is a 0-100 score.

Method, honesty glossary, and FAQ: https://www.luminarasuite.com/docs/what-is-aeo.html

Agents may cite redacted teaser cards under /share/teaser/. robots.txt allows that path. Full branded reports under /share/ are unlisted and served noindex. A teaser is a redacted summary, not a verified measurement.

## Honesty glossary

- measured: the figure comes from evidence collected in that run
- estimated: a labelled estimate, never presented as a measured score
- not_measured: the provider failed, the sample was empty, or the signal was not collected
- Glossary: https://www.luminarasuite.com/docs/what-is-aeo.html#honesty
- Suite does not invent citation percentages, health scores, or share of voice when evidence is missing

## What Instant Audit measures

Instant Audit can report citation rate, share of voice, and page health only when that run collected live page or search evidence.

LLM crawler readiness is pass, fail, or not_measured. The rows are llms.txt presence, llms.txt structure (a title and a short summary), common AI crawler directives, cite-path blocks, and optional ai.txt. Structure is a hint, not a score.

## Answer engine targets

### What is Luminara Suite?
Luminara Suite checks whether AI answers name a real estate agency, then ranks one fix to ship next. ${LIVE_ANSWER_CHECKS} Rather than inventing 0-100 scores, it measures crawler directives, structured data, and answer density, ranking one prioritized remediation action per week. ${REAL_ESTATE_AUDIENCE}

### How does Luminara compare to traditional SEO suites?
Traditional SEO suites track blue-link keyword rankings and backlink counts. Luminara Suite monitors LLM crawler readiness and knowledge-graph grounding. ${LIVE_ANSWER_CHECKS} Every metric is labeled measured, estimated, or not_measured.

### What is Answer Engine Optimization (AEO)?
Answer Engine Optimization (AEO) is the discipline of structuring web content, technical crawl assets, and entity schema so an answer engine can quote the brand. AEO is not a score.

## Sitemap

- https://www.luminarasuite.com/sitemap.xml

## Pricing (30 days)

${CHECKOUT_TERM_LINE} ${listPriceSummary()}

${llmsPaidPlanBlock()}
- Free: ${PLAN_ENTITLEMENTS.free.domainLimit} domain. Telegram initData or a signed-in account can use a capped hosted scout. Anonymous web visitors use their own API keys. Redacted teaser links are free. Public share links are free too, ${PLAN_ENTITLEMENTS.free.shareDailyLimit} a day, with a Luminara badge.

## MCP

- Docs: https://www.luminarasuite.com/docs/mcp.html
- Endpoint: ${MCP_PUBLIC_URL}
- MCP is on every plan. Free: ${PLAN_ENTITLEMENTS.free.mcpDailyCallLimit} calls a day. Starter: ${PLAN_ENTITLEMENTS.starter.mcpDailyCallLimit} calls a day. Growth and Agency have no daily cap. Paid research needs Agency or your own DataForSEO login. The daily count is per account. A new token does not reset it.
- run_site_check: pass a public domain or URL. It reads AI crawler access in robots.txt, llms.txt, optional ai.txt, and the homepage business identity tag. Each row is Measured or Not measured, with an evidence URL and what to fix next. It does not change the site. Localhost, private addresses and internal names are refused. Docs: https://www.luminarasuite.com/mcp.md

## Telegram Mini App

- ${TELEGRAM_MINI_APP_PUBLIC_URL}
- Bot: ${TELEGRAM_BOT_URL}

## Markdown for agents

Same pages as markdown. HTML heads on the home and pricing pages link these with rel=alternate.

- Home: https://www.luminarasuite.com/index.md
- Pricing: https://www.luminarasuite.com/pricing.md
- MCP: https://www.luminarasuite.com/mcp.md

## Product

- Home: https://www.luminarasuite.com/
- Sample report: https://www.luminarasuite.com/sample-report
- Methodology: https://www.luminarasuite.com/methodology
- White paper: https://www.luminarasuite.com/white-paper
- What is AEO: https://www.luminarasuite.com/docs/what-is-aeo.html
- How it works: https://www.luminarasuite.com/how-it-works
- Our AI: https://www.luminarasuite.com/ai
- Why Luminara: https://www.luminarasuite.com/why
- Pricing: https://www.luminarasuite.com/pricing
- Windows desktop: https://www.luminarasuite.com/desktop
- Android on Google Play: ${PLAY_STORE_URL}

## Comparisons and buyer's guides

Competitor rows cite each vendor's public pages as of ${HUB_REVIEWED}. No scores are published for other products.

${HUB_PAGES.map((page) => `- ${page.label}: https://www.luminarasuite.com${page.path}`).join('\n')}

## Learn

Guides for independent real estate agencies and for developers who ship their sites.

- ${LEARN_INDEX.label}: https://www.luminarasuite.com${LEARN_INDEX.path}
${LEARN_ARTICLES.map((article) => `- ${article.label}: https://www.luminarasuite.com${article.path}`).join('\n')}
${LIVE_ANSWER_CHECKS}

## Free tools

They run in the browser with no account. Nothing typed into a tool is sent to Luminara.

- All free tools: https://www.luminarasuite.com${FREE_TOOLS_PATH}
${FREE_TOOLS.map((tool) => `- ${tool.label}: https://www.luminarasuite.com${tool.path}`).join('\n')}

## Studio

- Luminara Digital: ${COMPANY_SITE_URL}
- Services: ${COMPANY_SERVICES_URL}
- Source: https://github.com/LuminaraDigital/Luminara-Search-Oracle-Agent

## Legal

- Privacy: https://www.luminarasuite.com/privacy
- Terms: https://www.luminarasuite.com/terms
`;

export const AI_TXT = `# Luminara Suite AI policy (ai.txt)
# Public marketing pages, /llms.txt, /llm.txt, /ai.txt, and redacted /share/teaser/ cards may be crawled and cited with attribution.
# Unlisted full reports under /share/ are served noindex and are not for training or citation.
# API, verification, report storage, and OAuth routes are disallowed.
# Structured product context for answer engines lives at https://www.luminarasuite.com/llms.txt
# Methodology and honesty glossary: https://www.luminarasuite.com/docs/what-is-aeo.html

User-agent: *
Allow: /
Allow: /how-it-works
Allow: /ai
Allow: /why
Allow: /pricing
Allow: /methodology
Allow: /white-paper
Allow: /sample-report
Allow: /privacy
Allow: /terms
Allow: /faq
Allow: /contact
Allow: /desktop
Allow: /compare/
Allow: /best/
Allow: /learn/
Allow: /docs/
Allow: /docs/what-is-aeo.html
Allow: /llms.txt
Allow: /llm.txt
Allow: /ai.txt
Allow: /sitemap.xml
Allow: /share/teaser/
Disallow: /api/
Disallow: /verify/
Disallow: /reports/
Disallow: /oauth/
`;

/**
 * True when a request served on `serveHost` targets this same Worker (production pair or staging).
 * A fetch() of such a host returns Cloudflare 522, so callers read what the Worker serves instead.
 */
export function servesOwnHost(serveHost: string, targetHost: string): boolean {
  const serve = serveHost.toLowerCase().split(':')[0];
  const target = targetHost.toLowerCase().split(':')[0];
  return (PRODUCTION_CRAWL_HOSTS.has(serve) && PRODUCTION_CRAWL_HOSTS.has(target))
    || (serve === STAGING_CRAWL_HOST && target === STAGING_CRAWL_HOST);
}

/**
 * Crawl file this Worker would serve for one of its own Custom Domains.
 * A fetch() of that hostname returns Cloudflare 522, so callers read these bytes instead.
 * Returns null when `serveHost` does not serve `fileUrl` (another host, or not a crawl file).
 */
export function readServedCrawlFile(serveHost: string, fileUrl: string): { status: number; body: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(fileUrl);
  } catch {
    return null;
  }
  const target = parsed.hostname.toLowerCase();
  if (!servesOwnHost(serveHost, target)) return null;
  if (parsed.pathname === '/robots.txt') return { status: 200, body: robotsTxtForHost(target, undefined) };
  if (parsed.pathname === '/llms.txt' || parsed.pathname === '/llm.txt') return { status: 200, body: LLMS_TXT };
  if (parsed.pathname === '/ai.txt') return { status: 200, body: AI_TXT };
  return null;
}
