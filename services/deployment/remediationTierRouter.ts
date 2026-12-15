/**
 * 3-Tier Website Remediation Classifier & Subtle `luminara.digital` Escalation Engine (Stage 3)
 *
 * Classifies website fixes across WordPress, Wix, Squarespace, Webflow, and custom stacks:
 * - Tier 1 (`tier_1_instant_mcp`): Safe metadata, JSON-LD schema, RankMath/Yoast fields, and
 *   llms.txt fixes applied in 1 click via MCP or REST + verified via /api/deploy/readback.
 * - Tier 2 (`tier_2_guided_builder`): Page-builder tree updates (Elementor, Bricks, Divi,
 *   Gutenberg) via GoBuildWP / Respira with snapshot-before-write, or Squarespace Code Injection.
 * - Tier 3 (`tier_3_luminara_digital_engineering`): Full-stack architectural bottlenecks (CSR/SSR
 *   hydration blocking AI crawlers, Core Web Vitals INP/LCP refactoring, custom CRM/webhook
 *   automation, or blocked builder templates). Packages a high-trust Engineering Handoff Brief
 *   for `luminara.digital` without pushy sales popups.
 */

import { schemaSafetyGate, type SchemaSafetyResult } from './schemaSafetyGate';

export type RemediationTier =
  | 'tier_1_instant_mcp'
  | 'tier_2_guided_builder'
  | 'tier_3_luminara_digital_engineering';

export type CmsMcpConnectorId =
  | 'wordpress_com_mcp'
  | 'gobuildwp_mcp'
  | 'respira_mcp'
  | 'instawp_mcp'
  | 'wix_mcp'
  | 'squarespace_injection'
  | 'webflow_api'
  | 'github_pr';

export interface RemediationFindingInput {
  domain: string;
  findingCategory:
    | 'schema_jsonld'
    | 'meta_tags'
    | 'llms_txt'
    | 'page_builder_layout'
    | 'cwv_performance'
    | 'ssr_hydration'
    | 'custom_crm_automation'
    | 'security_headers';
  cmsPlatform?: string;
  pageBuilderDetected?: string | null;
  previousDeployBlocked?: boolean;
  auditReceiptId?: string;
  summary: string;
}

export interface LuminaraDigitalEngineeringBrief {
  briefId: string;
  targetUrl: string;
  partnerUrl: string;
  headline: string;
  architecturalReason: string;
  includedDeliverables: string[];
  auditReceiptId: string | null;
  preparedSchemaSnippet?: string;
}

export interface RemediationTierDecision {
  tier: RemediationTier;
  badgeLabel: string;
  recommendedConnectors: CmsMcpConnectorId[];
  safetyRails: string[];
  engineeringBrief: LuminaraDigitalEngineeringBrief | null;
  schemaSafety?: SchemaSafetyResult;
}

export const CMS_MCP_CONNECTOR_CATALOG: Record<
  CmsMcpConnectorId,
  {
    id: CmsMcpConnectorId;
    name: string;
    endpointHint: string;
    supportsPageBuilders: boolean;
    safetyProfile: string;
  }
> = {
  wordpress_com_mcp: {
    id: 'wordpress_com_mcp',
    name: 'WordPress.com Official MCP',
    endpointHint: 'https://public-api.wordpress.com/wpcom/v2/mcp/v1',
    supportsPageBuilders: false,
    safetyProfile: 'OAuth 2.1 + PKCE with STRAP facade and Sign-off Desk user_confirmed gate',
  },
  gobuildwp_mcp: {
    id: 'gobuildwp_mcp',
    name: 'GoBuildWP MCP (Self-Hosted WP)',
    endpointHint: 'https://your-site.com/wp-json/wppilot/v1/mcp',
    supportsPageBuilders: true,
    safetyProfile: 'Production Safe profile: refuses raw post_content writes on builder pages; HMAC confirmation + rollback ledger',
  },
  respira_mcp: {
    id: 'respira_mcp',
    name: 'Respira WordPress MCP (19 Builders)',
    endpointHint: 'https://your-site.com/wp-json/respira/v1',
    supportsPageBuilders: true,
    safetyProfile: 'Mandatory snapshot-before-write + duplicate-before-edit across Bricks, Elementor, Divi, Oxygen, and Gutenberg',
  },
  instawp_mcp: {
    id: 'instawp_mcp',
    name: 'InstaWP MCP-WP (REST + Yoast)',
    endpointHint: 'https://your-site.com/wp-json/wp/v2',
    supportsPageBuilders: false,
    safetyProfile: 'Application Password scoped to content & Yoast fields; raw SQL and PHP execution disabled',
  },
  wix_mcp: {
    id: 'wix_mcp',
    name: 'Wix Official MCP (@wix/mcp-remote)',
    endpointHint: 'https://mcp.wix.com/sse',
    supportsPageBuilders: true,
    safetyProfile: 'CallWixSiteAPI gated by Luminara Sign-off Desk diff preview + post-publish readback check',
  },
  squarespace_injection: {
    id: 'squarespace_injection',
    name: 'Squarespace Code Injection & Assisted Patcher',
    endpointHint: 'Website -> Pages -> Website Tools -> Code Injection',
    supportsPageBuilders: false,
    safetyProfile: 'Copy-ready Header/Footer JSON-LD & meta injection pack + Desktop Assisted Browser-Action staging',
  },
  webflow_api: {
    id: 'webflow_api',
    name: 'Webflow Custom Code API v2',
    endpointHint: 'https://api.webflow.com/v2/sites/:siteId/custom_code',
    supportsPageBuilders: false,
    safetyProfile: 'Head script injection with post-deploy source readback verification',
  },
  github_pr: {
    id: 'github_pr',
    name: 'GitHub Pull Request Remediation',
    endpointHint: 'https://api.github.com/repos/:owner/:repo/pulls',
    supportsPageBuilders: false,
    safetyProfile: 'Branch isolation + human code review before merge',
  },
};

export function classifyRemediationTier(
  input: RemediationFindingInput,
  preparedSchemaSnippet?: string,
): RemediationTierDecision {
  const cms = (input.cmsPlatform || '').toLowerCase();
  const cat = input.findingCategory;

  let schemaSafety: SchemaSafetyResult | undefined;
  let safeSnippet = preparedSchemaSnippet;
  if (typeof preparedSchemaSnippet === 'string' && preparedSchemaSnippet.trim().length > 0) {
    schemaSafety = schemaSafetyGate.validate(preparedSchemaSnippet);
    if (!schemaSafety.okToDeploy) {
      const issueSummary = schemaSafety.issues.map((i) => `${i.code}: ${i.message}`).join(' ');
      return {
        tier: 'tier_3_luminara_digital_engineering',
        badgeLabel: 'Tier 3: Blocked by Schema Safety Gate',
        recommendedConnectors: ['github_pr'],
        safetyRails: [
          `Schema Safety Gate blocked automated deployment (${issueSummary}).`,
          'Fix critical JSON-LD syntax, @type, or script-breakout issues before deploying to any CMS.',
        ],
        engineeringBrief: buildLuminaraDigitalBrief(input, undefined),
        schemaSafety,
      };
    }
    safeSnippet = schemaSafety.canonicalJson;
  }

  const isTier3Category =
    cat === 'cwv_performance' ||
    cat === 'ssr_hydration' ||
    cat === 'custom_crm_automation' ||
    cat === 'security_headers' ||
    Boolean(input.previousDeployBlocked);

  if (isTier3Category) {
    return {
      tier: 'tier_3_luminara_digital_engineering',
      badgeLabel: 'Tier 3: Full-Stack / Automation Engineering Scope',
      recommendedConnectors: ['github_pr'],
      safetyRails: [
        'Requires server/theme or pipeline changes beyond safe CMS plugin mutations.',
        'Packaged as an evidence-backed engineering brief for your dev team or Luminara Digital.',
      ],
      engineeringBrief: buildLuminaraDigitalBrief(input, safeSnippet),
      ...(schemaSafety ? { schemaSafety } : {}),
    };
  }

  if (cms === 'squarespace' || cat === 'page_builder_layout' || Boolean(input.pageBuilderDetected)) {
    const connectors: CmsMcpConnectorId[] =
      cms === 'squarespace'
        ? ['squarespace_injection']
        : cms === 'wix'
          ? ['wix_mcp']
          : ['gobuildwp_mcp', 'respira_mcp'];

    return {
      tier: 'tier_2_guided_builder',
      badgeLabel: 'Tier 2: Guided Builder / Code Injection Patch',
      recommendedConnectors: connectors,
      safetyRails: [
        'Refuses raw post_content overwrites when a page builder (Elementor, Bricks, Divi) owns the layout.',
        'Creates a before-image snapshot prior to applying element-level updates.',
        'Verifies live HTML presence via /api/deploy/readback.',
      ],
      engineeringBrief: buildLuminaraDigitalBrief(input, safeSnippet),
      ...(schemaSafety ? { schemaSafety } : {}),
    };
  }

  const tier1Connectors: CmsMcpConnectorId[] =
    cms === 'wix'
      ? ['wix_mcp']
      : cms === 'wordpress'
        ? ['wordpress_com_mcp', 'gobuildwp_mcp', 'instawp_mcp']
        : cms === 'webflow'
          ? ['webflow_api']
          : ['github_pr', 'wordpress_com_mcp', 'wix_mcp'];

  return {
    tier: 'tier_1_instant_mcp',
    badgeLabel: 'Tier 1: 1-Click MCP / API Remediation',
    recommendedConnectors: tier1Connectors,
    safetyRails: [
      'Schema Safety Gate pre-validates JSON-LD syntax and entity graph.',
      'Requires human approval in Sign-off Desk before mutating production CMS state.',
      'Confirms live appearance in page source via /api/deploy/readback.',
    ],
    engineeringBrief: buildLuminaraDigitalBrief(input, safeSnippet),
    ...(schemaSafety ? { schemaSafety } : {}),
  };
}

export function buildLuminaraDigitalBrief(
  input: RemediationFindingInput,
  preparedSchemaSnippet?: string,
): LuminaraDigitalEngineeringBrief {
  const cleanDomain = (input.domain || 'yourbrand.com').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const partnerUrl = `https://luminara.digital/?utm_source=luminarasuite&utm_medium=engineering_brief&domain=${encodeURIComponent(cleanDomain)}`;

  const reasonMap: Record<RemediationFindingInput['findingCategory'], string> = {
    schema_jsonld:
      'Custom theme or CMS head pipeline requires server-rendered JSON-LD graph injection and entity reconciliation.',
    meta_tags:
      'Dynamic route metadata and canonical headers need template-level integration across CMS collections.',
    llms_txt:
      'Root /llms.txt and AI crawler routing require edge proxy or custom web server rules.',
    page_builder_layout:
      'Page builder layout (Elementor/Bricks/Divi/Wix/Squarespace) benefits from clean semantic HTML and component restructuring.',
    cwv_performance:
      'Core Web Vitals (LCP / INP / CLS) optimization requires bundle splitting, asset preloading, and main-thread scheduling.',
    ssr_hydration:
      'Client-side rendering is hiding primary entity copy from AI answer engines; requires SSR/prerendering architecture.',
    custom_crm_automation:
      'End-to-end Enquiry Desk, webhook capture, and CRM pipeline automation require tailored full-stack integration.',
    security_headers:
      'Edge CSP, HSTS, and bot-governance policies require Cloudflare Worker or reverse-proxy engineering.',
  };

  return {
    briefId: `ldb_${cleanDomain.replace(/[^a-z0-9]/gi, '_')}_${input.findingCategory}`,
    targetUrl: `https://${cleanDomain}`,
    partnerUrl,
    headline: `Full-Stack & Automation Implementation Brief for ${cleanDomain}`,
    architecturalReason: reasonMap[input.findingCategory] || input.summary,
    includedDeliverables: [
      `Verified implementation of ${input.summary || input.findingCategory} on ${cleanDomain}`,
      'Post-deploy cryptographic read-back verification receipt in Luminara Suite',
      'Optional Enquiry-to-Booking webhook and CRM automation setup by Luminara Digital engineers',
    ],
    auditReceiptId: input.auditReceiptId ?? null,
    preparedSchemaSnippet,
  };
}

/**
 * Generates a copy-ready Squarespace Header/Footer Code Injection bundle
 * since Squarespace does not expose a public REST write API for page DOM or SEO meta.
 */
export function buildSquarespaceInjectionPack(args: {
  domain: string;
  title: string;
  schemaJsonLd: string;
  faqSummary?: string;
}): {
  headerInjectionHtml: string;
  navigationSteps: string[];
  desktopAssistedGoalPrompt: string;
} {
  const schemaCheck = schemaSafetyGate.validate(args.schemaJsonLd || '');
  if (!schemaCheck.okToDeploy || !schemaCheck.canonicalJson) {
    const codes = schemaCheck.issues.map((i) => i.code).join(', ') || 'INVALID_SCHEMA';
    throw new Error(`Schema Safety Gate blocked Squarespace injection (${codes}).`);
  }
  const safeDomain = (args.domain || '').replace(/[<>\r\n]/g, '').replace(/--+/g, '-').trim();
  const safeTitle = (args.title || '').replace(/[<>\r\n]/g, '').replace(/--+/g, '-').trim();
  const cleanSchema = schemaCheck.canonicalJson;
  const headerInjectionHtml = [
    `<!-- Luminara Suite AEO/GEO Remediation Pack for ${safeDomain} (${safeTitle}) -->`,
    `<script type="application/ld+json" id="luminara-aeo-schema">`,
    cleanSchema,
    `</script>`,
  ].join('\n');

  return {
    headerInjectionHtml,
    navigationSteps: [
      'Open your Squarespace dashboard and select Website -> Pages.',
      'Scroll down to Website Tools and click Code Injection.',
      'Paste the Luminara Header Injection snippet into the Header box and click Save.',
      'Return to Luminara Suite and click Verify Read-Back to confirm live deployment.',
    ],
    desktopAssistedGoalPrompt: `Navigate to Squarespace Website Tools -> Code Injection for ${args.domain}, locate the Header code injection textarea, stage the Luminara JSON-LD script block, and pause for human Save confirmation.`,
  };
}

export interface PreFlightValidationCheck {
  id: 'llms_txt_structure' | 'jsonld_schema_valid' | 'zero_em_dash_guard';
  label: string;
  passed: boolean;
  detail: string;
}

export interface VerifiedPrHandoffFile {
  path: string;
  content: string;
  mimeType: string;
}

export interface VerifiedPrHandoffBundle {
  domain: string;
  branchName: string;
  commitMessage: string;
  prTitle: string;
  prBodyMarkdown: string;
  validationReceipt: {
    allPassed: boolean;
    checkedAt: number;
    checks: PreFlightValidationCheck[];
  };
  files: VerifiedPrHandoffFile[];
  ghCliScript: string;
  cursorDeepLinkPrompt: string;
}

/**
 * Replit Cloud-Agent pattern (Pillar 2): Pre-validates generated AEO/GEO artifacts
 * deterministically before packaging a ready-to-merge GitHub PR / staging preview bundle
 * so non-technical marketers can hand developers a pre-tested PR for 1-click sign-off.
 */
export function buildVerifiedRemediationPrBundle(input: {
  domain: string;
  brandName?: string | null;
  findingTitle?: string | null;
  findingId?: string | null;
  llmsTxtContent: string;
  jsonLdContent: string;
  comparisonMarkdown?: string | null;
}): VerifiedPrHandoffBundle {
  const cleanDomain = (input.domain || 'example.com')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .split('/')[0] || 'example.com';
  const slug = cleanDomain.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'site';
  const title = (input.findingTitle || `Deploy llms.txt and Organization JSON-LD for ${cleanDomain}`).trim();

  const llmsTrimmed = (input.llmsTxtContent || '').trim();
  const hasH1 = /^#\s+\S+/m.test(llmsTrimmed);
  const hasHttpsLink = new RegExp(`https://${cleanDomain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(llmsTrimmed);
  // Comparison outlines keep <verify> cells on purpose. Only llms.txt and JSON-LD can block ready.
  const stagedForReady = `${llmsTrimmed}\n${input.jsonLdContent || ''}`;
  const hasPlaceholder = /<[^>\n]{1,80}>/.test(stagedForReady) || /your (agency|business) name/i.test(stagedForReady);
  const llmsPassed = hasH1 && hasHttpsLink && !hasPlaceholder;

  let jsonLdPassed = false;
  let jsonLdDetail = 'Valid JSON-LD with @context https://schema.org, @type, and canonical url.';
  const schemaCheck = schemaSafetyGate.validate(input.jsonLdContent || '');
  if (!schemaCheck.okToDeploy) {
    jsonLdPassed = false;
    jsonLdDetail = schemaCheck.issues.map((i) => i.message).join(' ') || 'Schema Safety Gate rejected JSON-LD.';
  } else {
    try {
      const parsed = JSON.parse(schemaCheck.canonicalJson || input.jsonLdContent || '{}') as Record<string, unknown>;
      const ctx = typeof parsed['@context'] === 'string' ? parsed['@context'] : '';
      const type = typeof parsed['@type'] === 'string' ? parsed['@type'] : '';
      const url = typeof parsed.url === 'string' ? parsed.url : '';
      jsonLdPassed = /^https?:\/\/schema\.org\/?$/i.test(ctx) && Boolean(type) && url.startsWith('https://');
      if (!jsonLdPassed) {
        jsonLdDetail = 'JSON-LD must include @context "https://schema.org", @type, and an https:// url.';
      }
    } catch {
      jsonLdPassed = false;
      jsonLdDetail = 'JSON-LD failed JSON.parse syntax validation.';
    }
  }

  const combinedText = `${input.llmsTxtContent || ''}\n${input.jsonLdContent || ''}\n${input.comparisonMarkdown || ''}`;
  const noEmDashes = !combinedText.includes('\u2014');

  const checks: PreFlightValidationCheck[] = [
    {
      id: 'llms_txt_structure',
      label: 'llms.txt structure (# H1 + canonical HTTPS link)',
      passed: llmsPassed,
      detail: hasPlaceholder
        ? 'A placeholder such as <Your agency name> is still in the draft.'
        : llmsPassed
          ? `Draft has an H1 and a link to https://${cleanDomain}. The live file was not fetched.`
          : 'llms.txt is missing a top-level # H1 header or canonical https:// link.',
    },
    {
      id: 'jsonld_schema_valid',
      label: 'Schema.org JSON-LD syntax & graph root',
      passed: jsonLdPassed,
      detail: jsonLdDetail,
    },
    {
      id: 'zero_em_dash_guard',
      label: 'Copy hygiene (zero U+2014 em dashes)',
      passed: noEmDashes,
      detail: noEmDashes
        ? 'Zero em dashes detected across all staged files.'
        : 'Detected forbidden U+2014 em dash in staged files.',
    },
  ];

  const allPassed = checks.every((c) => c.passed);
  const branchName = `fix/luminara-aeo-${slug}`;
  const commitMessage = `feat(aeo): deploy llms.txt and schema for ${cleanDomain}`;
  const prTitle = `${allPassed ? '[Luminara Pre-Flight Passed]' : '[Luminara Draft]'} ${title}`;

  const files: VerifiedPrHandoffFile[] = [
    {
      path: 'public/llms.txt',
      content: input.llmsTxtContent,
      mimeType: 'text/plain;charset=utf-8',
    },
    {
      path: 'public/schema-organization.jsonld',
      content: schemaCheck.okToDeploy && schemaCheck.canonicalJson ? schemaCheck.canonicalJson : input.jsonLdContent,
      mimeType: 'application/ld+json;charset=utf-8',
    },
  ];
  if (input.comparisonMarkdown && input.comparisonMarkdown.trim()) {
    files.push({
      path: `docs/aeo-compare-${slug}.md`,
      content: input.comparisonMarkdown,
      mimeType: 'text/markdown;charset=utf-8',
    });
  }

  const checkLines = checks
    .map((c) => `- [${c.passed ? 'x' : ' '}] **${c.label}**: ${c.detail}`)
    .join('\n');

  const prBodyMarkdown = [
    `## Luminara AEO/GEO Handoff (${cleanDomain})`,
    '',
    `**Finding:** ${title}${input.findingId ? ` (\`${input.findingId}\`)` : ''}`,
    `**Draft checks:** ${allPassed ? '3 of 3 passed on this text. The live site was not fetched.' : 'Needs attention. Do not treat this draft as ready.'}`,
    '',
    '### Automated Pre-Flight Receipt',
    checkLines,
    '',
    '### Post-Merge Verification',
    `- Confirm live response at \`https://${cleanDomain}/llms.txt\``,
    '- Run Luminara `Re-check & Prove` or `/api/deploy/readback` to mark the Weekly Decision Card `measured`.',
  ].join('\n');

  const shSingleQuote = (val: string): string =>
    `'${val.replace(/[\r\n]+/g, ' ').replace(/'/g, "'\\''")}'`;
  const safeHeredocBody = prBodyMarkdown.replace(/\r\n?/g, '\n').replace(/^EOF$/gm, 'EOF_');
  const writeFileLines = files.flatMap((f) => [
    `mkdir -p "$(dirname ${f.path})"`,
    `cat > ${f.path} <<'LUMINARA_FILE'`,
    f.content.replace(/\r\n?/g, '\n').replace(/^LUMINARA_FILE$/gm, 'LUMINARA_FILE_'),
    'LUMINARA_FILE',
  ]);

  const ghCliScript = [
    'set -euo pipefail',
    `git checkout -B ${branchName}`,
    '# Change public/ below if your web root is somewhere else',
    ...writeFileLines,
    `git add ${files.map((f) => f.path).join(' ')}`,
    `git commit -m ${shSingleQuote(commitMessage)}`,
    `git push -u origin ${branchName}`,
    `gh pr create --title ${shSingleQuote(prTitle)} --body-file - <<'EOF'`,
    safeHeredocBody,
    'EOF',
  ].join('\n');

  const cursorDeepLinkPrompt = [
    `Apply the Luminara AEO fix for ${cleanDomain}:`,
    `1. Write public/llms.txt and inject the validated Organization JSON-LD into the root layout head.`,
    `2. Check the draft for a placeholder name, an em dash (U+2014), and JSON-LD syntax (${allPassed ? 'draft text passed 3 of 3' : 'the receipt needs attention'}). The live site was not fetched.`,
    `3. Open branch ${branchName} and run read-back verification against https://${cleanDomain}/llms.txt.`,
  ].join('\n');

  return {
    domain: cleanDomain,
    branchName,
    commitMessage,
    prTitle,
    prBodyMarkdown,
    validationReceipt: {
      allPassed,
      checkedAt: Date.now(),
      checks,
    },
    files,
    ghCliScript,
    cursorDeepLinkPrompt,
  };
}

