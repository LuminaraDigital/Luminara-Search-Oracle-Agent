/**
 * Unified Connector Fabric catalog, risk classifier, tool-poisoning scanner,
 * canonical SHA-256 manifest fingerprinting, and rug-pull drift detection.
 *
 * Pure and runtime-neutral (runs in both the browser and Cloudflare Workers).
 * Reuses CMS_MCP_CONNECTOR_CATALOG so CMS entries never drift from deployment routing.
 */
import { CMS_MCP_CONNECTOR_CATALOG, type CmsMcpConnectorId } from '../deployment/remediationTierRouter';
import type { ActionType } from '../orbit/actionRules';

export type ConnectorCategory = 'cms' | 'seo' | 'crm' | 'productivity' | 'dev' | 'docs' | 'comms';
export type ConnectorAuthKind = 'none' | 'bearer' | 'header' | 'oauth' | 'native' | 'manual';
export type ExternalAuthKind = 'none' | 'bearer' | 'header' | 'oauth';
export type ConnectorStatus =
  | 'needs_probe'
  | 'connected'
  | 'needs_auth'
  | 'drift_detected'
  | 'error'
  | 'disabled'
  | 'unavailable';

export type ConnectorToolRisk = 'read' | 'write' | 'destructive';

export interface ConnectorSetupField {
  readonly key: 'endpointUrl' | 'authHeaderValue' | 'authHeaderName' | 'projectId';
  readonly label: string;
  readonly required: boolean;
  readonly secret: boolean;
  readonly placeholder: string;
  readonly hint?: string;
}

export interface ConnectorCatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly category: ConnectorCategory;
  readonly description: string;
  readonly aliases: readonly string[];
  readonly authKind: ConnectorAuthKind;
  readonly defaultHeaderName: string;
  readonly endpointUrl: string | null;
  readonly requiresEndpointInput: boolean;
  readonly setupFields: readonly ConnectorSetupField[];
  readonly safetyProfile: string;
  readonly firstAction: string;
  readonly docsUrl?: string;
  readonly nativeKind?: 'gsc' | 'crm';
  readonly cmsConnectorId?: CmsMcpConnectorId;
}

export interface DiscoveredMcpTool {
  readonly name: string;
  readonly title?: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations?: {
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
    readonly openWorldHint?: boolean;
  };
  readonly risk: ConnectorToolRisk;
  readonly actionType: ActionType;
  readonly suspicious: boolean;
  readonly flags: readonly string[];
}

export interface ToolManifestModification {
  readonly name: string;
  readonly reasons: readonly string[];
  readonly previousRisk: ConnectorToolRisk;
  readonly nextRisk: ConnectorToolRisk;
  readonly riskEscalated: boolean;
  readonly newlySuspicious: boolean;
}

export interface ToolManifestDiff {
  readonly drifted: boolean;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly modified: readonly ToolManifestModification[];
}

export interface OAuthDiscoveryMetadata {
  readonly resource?: string;
  readonly authorizationServers: readonly string[];
  readonly scopesSupported: readonly string[];
  readonly metadataUrl?: string;
}

export interface LocalCommandInspection {
  readonly command: string;
  readonly args: readonly string[];
  readonly supportedOnHosted: false;
  readonly safeToRunLocally: boolean;
  readonly warnings: readonly string[];
  readonly snippet: Record<string, unknown>;
}

const RISK_ORDER: Readonly<Record<ConnectorToolRisk, number>> = {
  read: 0,
  write: 1,
  destructive: 2,
};

const CMS_META: Readonly<
  Record<
    CmsMcpConnectorId,
    {
      authKind: ConnectorAuthKind;
      requiresEndpointInput: boolean;
      endpointUrl: string | null;
      aliases: readonly string[];
      description: string;
      firstAction: string;
    }
  >
> = {
  wordpress_com_mcp: {
    authKind: 'bearer',
    requiresEndpointInput: false,
    endpointUrl: CMS_MCP_CONNECTOR_CATALOG.wordpress_com_mcp.endpointHint,
    aliases: ['wordpress', 'wpcom', 'wp', 'blog'],
    description: 'Read posts and pages and publish reviewed SEO metadata updates on WordPress.com.',
    firstAction: 'List your recent WordPress.com pages to match them against your latest audit findings.',
  },
  gobuildwp_mcp: {
    authKind: 'bearer',
    requiresEndpointInput: true,
    endpointUrl: null,
    aliases: ['wordpress', 'self-hosted wp', 'gobuildwp', 'wppilot', 'elementor'],
    description: 'Builder-safe MCP connector for self-hosted WordPress sites with GoBuildWP installed.',
    firstAction: 'Inspect the blocks and SEO metadata on your homepage before preparing a fix.',
  },
  respira_mcp: {
    authKind: 'bearer',
    requiresEndpointInput: true,
    endpointUrl: null,
    aliases: ['wordpress', 'respira', 'bricks', 'divi', 'elementor', 'oxygen'],
    description: 'WordPress page-builder MCP connector with mandatory snapshot-before-write safety.',
    firstAction: 'List pages managed by your builder and verify snapshots are enabled.',
  },
  instawp_mcp: {
    authKind: 'header',
    requiresEndpointInput: true,
    endpointUrl: null,
    aliases: ['wordpress', 'instawp', 'yoast', 'wp rest'],
    description: 'Scoped WordPress content and Yoast metadata connector with SQL and PHP execution blocked.',
    firstAction: 'Read Yoast metadata for your key pages to spot missing titles or descriptions.',
  },
  wix_mcp: {
    authKind: 'bearer',
    requiresEndpointInput: false,
    endpointUrl: CMS_MCP_CONNECTOR_CATALOG.wix_mcp.endpointHint,
    aliases: ['wix', 'website'],
    description: 'Official Wix MCP endpoint for reading Wix sites and preparing approved SEO updates.',
    firstAction: 'List your Wix sites and compare their metadata with your Luminara audit.',
  },
  squarespace_injection: {
    authKind: 'manual',
    requiresEndpointInput: false,
    endpointUrl: null,
    aliases: ['squarespace', 'sqsp', 'code injection'],
    description: 'Copy-ready JSON-LD and meta injection packs for Squarespace (no remote MCP endpoint).',
    firstAction: 'Generate a validated Squarespace header injection pack from your next audit fix.',
  },
  webflow_api: {
    authKind: 'bearer',
    requiresEndpointInput: true,
    endpointUrl: null,
    aliases: ['webflow', 'custom code'],
    description: 'Webflow site endpoint for head script injection and post-deploy readback checks.',
    firstAction: 'Inspect your target Webflow site URL and prepare a reviewed schema snippet.',
  },
  github_pr: {
    authKind: 'manual',
    requiresEndpointInput: false,
    endpointUrl: null,
    aliases: ['github pr', 'pull request', 'git', 'remediation'],
    description: 'Pull-request handoff bundle workflow for engineering-owned sites and repositories.',
    firstAction: 'Connect the GitHub MCP connector to browse repos, or export a PR handoff bundle from an audit.',
  },
};

function setupFieldsFor(
  authKind: ConnectorAuthKind,
  requiresEndpointInput: boolean,
  endpointPlaceholder: string,
  defaultHeaderName: string,
): ConnectorSetupField[] {
  const fields: ConnectorSetupField[] = [];
  if (requiresEndpointInput) {
    fields.push({
      key: 'endpointUrl',
      label: 'Connector endpoint URL',
      required: true,
      secret: false,
      placeholder: endpointPlaceholder,
      hint: 'Public HTTPS URL only. Never put tokens or passwords in the URL.',
    });
  }
  if (authKind === 'header') {
    fields.push({
      key: 'authHeaderName',
      label: 'Auth header name',
      required: true,
      secret: false,
      placeholder: defaultHeaderName,
    });
  }
  if (authKind === 'bearer' || authKind === 'header') {
    fields.push({
      key: 'authHeaderValue',
      label: authKind === 'bearer' ? 'Access token (Bearer)' : 'Header value',
      required: true,
      secret: true,
      placeholder: authKind === 'bearer' ? 'Paste token in Settings' : 'Paste secret header value in Settings',
      hint: 'Entered only in Settings. Encrypted with AES-256-GCM at rest and never exposed to agents.',
    });
  } else if (authKind === 'oauth') {
    fields.push({
      key: 'authHeaderValue',
      label: 'Access token (optional Bearer)',
      required: false,
      secret: true,
      placeholder: 'Paste a personal access token if supported',
      hint: 'Luminara supports OAuth 2.1 + PKCE with automatic client registration (RFC 7591) for compatible servers, or paste a Bearer token if your provider issues one.',
    });
  }
  return fields;
}

const CMS_CATALOG_ENTRIES: readonly ConnectorCatalogEntry[] = (
  Object.keys(CMS_MCP_CONNECTOR_CATALOG) as CmsMcpConnectorId[]
).map((id) => {
  const base = CMS_MCP_CONNECTOR_CATALOG[id];
  const meta = CMS_META[id];
  const defaultHeaderName = meta.authKind === 'header' ? 'X-API-Key' : 'Authorization';
  return {
    id,
    name: base.name,
    category: 'cms',
    description: meta.description,
    aliases: meta.aliases,
    authKind: meta.authKind,
    defaultHeaderName,
    endpointUrl: meta.endpointUrl,
    requiresEndpointInput: meta.requiresEndpointInput,
    setupFields: setupFieldsFor(meta.authKind, meta.requiresEndpointInput, base.endpointHint, defaultHeaderName),
    safetyProfile: base.safetyProfile,
    firstAction: meta.firstAction,
    cmsConnectorId: id,
  };
});

function remoteEntry(input: {
  id: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  aliases: readonly string[];
  authKind: ExternalAuthKind;
  endpointUrl: string;
  firstAction: string;
  docsUrl: string;
  defaultHeaderName?: string;
}): ConnectorCatalogEntry {
  const defaultHeaderName = input.defaultHeaderName ?? (input.authKind === 'header' ? 'X-API-Key' : 'Authorization');
  return {
    id: input.id,
    name: input.name,
    category: input.category,
    description: input.description,
    aliases: input.aliases,
    authKind: input.authKind,
    defaultHeaderName,
    endpointUrl: input.endpointUrl,
    requiresEndpointInput: false,
    setupFields: setupFieldsFor(input.authKind, false, input.endpointUrl, defaultHeaderName),
    safetyProfile:
      'SSRF-checked HTTPS only, SHA-256 tool-manifest pinning, prompt-injection scan, and read-only default allowlist.',
    firstAction: input.firstAction,
    docsUrl: input.docsUrl,
  };
}

export const CONNECTOR_CATALOG: readonly ConnectorCatalogEntry[] = [
  {
    id: 'gsc_readonly',
    name: 'Google Search Console',
    category: 'seo',
    description: 'Read-only Google Search Console connection for clicks, queries, and impressions.',
    aliases: ['gsc', 'search console', 'google', 'webmaster', 'analytics'],
    authKind: 'native',
    defaultHeaderName: 'Authorization',
    endpointUrl: null,
    requiresEndpointInput: false,
    setupFields: [],
    safetyProfile: 'Native Google OAuth restricted strictly to webmasters.readonly. Cannot modify your property.',
    firstAction: 'Check your top search queries and compare them with your latest Luminara audit.',
    nativeKind: 'gsc',
  },
  {
    id: 'luminara_crm',
    name: 'Luminara CRM',
    category: 'crm',
    description: 'Built-in CRM workspace and Do-No-Harm copilot bridge in front of your existing CRM.',
    aliases: ['crm', 'leads', 'enquiries', 'hubspot', 'pipeline', 'deals'],
    authKind: 'native',
    defaultHeaderName: 'Authorization',
    endpointUrl: null,
    requiresEndpointInput: false,
    setupFields: [],
    safetyProfile: 'Signed HMAC + Ed25519 bridge with AES-256-GCM encrypted passport and approval-gated pushes.',
    firstAction: 'Ask for today\'s CRM briefing or search recent leads linked to your site enquiries.',
    nativeKind: 'crm',
  },
  ...CMS_CATALOG_ENTRIES,
  remoteEntry({
    id: 'cloudflare_docs_mcp',
    name: 'Cloudflare Docs',
    category: 'docs',
    description: 'Official public Cloudflare documentation search for Workers, D1, DNS, and Pages.',
    aliases: ['cloudflare', 'workers', 'wrangler', 'd1', 'docs', 'r2'],
    authKind: 'none',
    endpointUrl: 'https://docs.mcp.cloudflare.com/mcp',
    firstAction: 'Search Cloudflare Docs for caching headers or Workers redirect rules for your site.',
    docsUrl: 'https://developers.cloudflare.com/agents/model-context-protocol/',
  }),
  remoteEntry({
    id: 'context7_mcp',
    name: 'Context7',
    category: 'docs',
    description: 'Up-to-date library and framework documentation over public MCP.',
    aliases: ['context7', 'upstash', 'library docs', 'reference', 'docs'],
    authKind: 'none',
    endpointUrl: 'https://mcp.context7.com/mcp',
    firstAction: 'Look up current documentation for your site framework before editing templates.',
    docsUrl: 'https://context7.com',
  }),
  remoteEntry({
    id: 'github_mcp',
    name: 'GitHub',
    category: 'dev',
    description: 'Official GitHub remote MCP server for issues, pull requests, and repository files.',
    aliases: ['github', 'gh', 'git', 'repo', 'issues', 'code'],
    authKind: 'bearer',
    endpointUrl: 'https://api.githubcopilot.com/mcp',
    firstAction: 'List open issues or inspect the repository hosting your marketing site.',
    docsUrl: 'https://github.com/github/github-mcp-server',
  }),
  remoteEntry({
    id: 'linear_mcp',
    name: 'Linear',
    category: 'productivity',
    description: 'Official Linear remote MCP server for issues, projects, and engineering triage.',
    aliases: ['linear', 'tickets', 'tasks', 'issues', 'tracker'],
    authKind: 'oauth',
    endpointUrl: 'https://mcp.linear.app/mcp',
    firstAction: 'List open SEO or website issues in your Linear team.',
    docsUrl: 'https://linear.app/docs/mcp',
  }),
  remoteEntry({
    id: 'notion_mcp',
    name: 'Notion',
    category: 'productivity',
    description: 'Official Notion remote MCP server for searching pages, briefs, and team wikis.',
    aliases: ['notion', 'wiki', 'notes', 'content calendar', 'docs'],
    authKind: 'oauth',
    endpointUrl: 'https://mcp.notion.com/mcp',
    firstAction: 'Search your Notion workspace for existing content briefs or brand guidelines.',
    docsUrl: 'https://developers.notion.com/docs/mcp',
  }),
  remoteEntry({
    id: 'slack_mcp',
    name: 'Slack',
    category: 'comms',
    description: 'Official Slack remote MCP server for reading channels and sharing approved updates.',
    aliases: ['slack', 'chat', 'messages', 'channels', 'team'],
    authKind: 'oauth',
    endpointUrl: 'https://mcp.slack.com/mcp',
    firstAction: 'Search a channel for recent customer questions to turn into FAQ content.',
    docsUrl: 'https://docs.slack.dev/ai/mcp-server',
  }),
  remoteEntry({
    id: 'stripe_mcp',
    name: 'Stripe',
    category: 'crm',
    description: 'Official Stripe remote MCP server for products, prices, and customer metrics.',
    aliases: ['stripe', 'billing', 'payments', 'invoices', 'revenue'],
    authKind: 'oauth',
    endpointUrl: 'https://mcp.stripe.com',
    firstAction: 'List your active Stripe products and verify pricing matches your public pages.',
    docsUrl: 'https://docs.stripe.com/mcp',
  }),
  remoteEntry({
    id: 'sentry_mcp',
    name: 'Sentry',
    category: 'dev',
    description: 'Official Sentry remote MCP server for inspecting live errors and release issues.',
    aliases: ['sentry', 'errors', 'bugs', 'monitoring', 'crashes'],
    authKind: 'oauth',
    endpointUrl: 'https://mcp.sentry.dev/mcp',
    firstAction: 'Check recent unresolved Sentry errors on your frontend project.',
    docsUrl: 'https://docs.sentry.io/product/sentry-mcp/',
  }),
  remoteEntry({
    id: 'supabase_mcp',
    name: 'Supabase',
    category: 'dev',
    description: 'Official Supabase remote MCP server for inspecting schemas and docs.',
    aliases: ['supabase', 'postgres', 'database', 'sql'],
    authKind: 'oauth',
    endpointUrl: 'https://mcp.supabase.com/mcp',
    firstAction: 'List tables or read project status (SQL execution stays off by default).',
    docsUrl: 'https://supabase.com/docs/guides/getting-started/mcp',
  }),
  remoteEntry({
    id: 'posthog_mcp',
    name: 'PostHog',
    category: 'seo',
    description: 'Official PostHog remote MCP server for product analytics and funnel insights.',
    aliases: ['posthog', 'analytics', 'events', 'funnels', 'traffic'],
    authKind: 'oauth',
    endpointUrl: 'https://mcp.posthog.com/mcp',
    firstAction: 'Inspect recent saved insights to pair conversion data with audit pages.',
    docsUrl: 'https://posthog.com/docs/model-context-protocol',
  }),
  remoteEntry({
    id: 'intercom_mcp',
    name: 'Intercom',
    category: 'comms',
    description: 'Official Intercom remote MCP server for support conversations and help articles.',
    aliases: ['intercom', 'support', 'helpdesk', 'customers'],
    authKind: 'oauth',
    endpointUrl: 'https://mcp.intercom.com/mcp',
    firstAction: 'Search recent support topics to identify missing help center pages.',
    docsUrl: 'https://developers.intercom.com/docs/guides/mcp',
  }),
  remoteEntry({
    id: 'figma_mcp',
    name: 'Figma',
    category: 'productivity',
    description: 'Official Figma remote MCP server for reading design context and variables.',
    aliases: ['figma', 'design', 'ui', 'wireframes'],
    authKind: 'oauth',
    endpointUrl: 'https://mcp.figma.com/mcp',
    firstAction: 'Read design variables from a landing page frame before updating styles.',
    docsUrl: 'https://developers.figma.com/docs/figma-mcp-server/',
  }),
];

const CATALOG_BY_ID: ReadonlyMap<string, ConnectorCatalogEntry> = new Map(
  CONNECTOR_CATALOG.map((entry) => [entry.id, entry]),
);

export function getCatalogEntry(id: string): ConnectorCatalogEntry | null {
  return CATALOG_BY_ID.get(String(id || '').trim().toLowerCase()) ?? null;
}

export function findCatalogByEndpoint(normalizedUrl: string): ConnectorCatalogEntry | null {
  const target = normalizedUrl.trim().toLowerCase().replace(/\/+$/, '');
  if (!target) return null;
  for (const entry of CONNECTOR_CATALOG) {
    if (entry.endpointUrl && entry.endpointUrl.toLowerCase().replace(/\/+$/, '') === target) {
      return entry;
    }
  }
  return null;
}

export interface CatalogSearchMatch {
  readonly entry: ConnectorCatalogEntry;
  readonly score: number;
}

function tokenize(input: string): string[] {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/** Deterministic token search across catalog id, name, aliases, category, and description. */
export function searchConnectorCatalog(
  query: string,
  category?: ConnectorCategory | null,
): CatalogSearchMatch[] {
  const pool = category ? CONNECTOR_CATALOG.filter((e) => e.category === category) : CONNECTOR_CATALOG;
  const raw = String(query || '').trim().toLowerCase();
  if (!raw) return pool.map((entry, idx) => ({ entry, score: pool.length - idx }));

  const tokens = tokenize(raw);
  if (tokens.length === 0) return pool.map((entry, idx) => ({ entry, score: pool.length - idx }));

  const scored: CatalogSearchMatch[] = [];
  for (const entry of pool) {
    const id = entry.id.toLowerCase();
    const name = entry.name.toLowerCase();
    const aliases = entry.aliases.map((a) => a.toLowerCase());
    const desc = entry.description.toLowerCase();
    let score = 0;

    if (id === raw || name === raw || aliases.includes(raw)) score += 100;
    else if (name.startsWith(raw) || id.startsWith(raw)) score += 60;
    else if (aliases.some((a) => a.startsWith(raw))) score += 50;
    else if (name.includes(raw) || id.includes(raw)) score += 35;

    let matchedTokens = 0;
    for (const token of tokens) {
      let tokenScore = 0;
      if (id === token || name === token || aliases.includes(token)) tokenScore = 40;
      else if (name.includes(token) || id.includes(token)) tokenScore = 20;
      else if (aliases.some((a) => a.includes(token))) tokenScore = 18;
      else if (entry.category === token) tokenScore = 12;
      else if (desc.includes(token)) tokenScore = 6;
      if (tokenScore > 0) {
        matchedTokens += 1;
        score += tokenScore;
      }
    }

    if (score > 0 && matchedTokens === tokens.length) scored.push({ entry, score });
  }

  scored.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));
  return scored;
}

// ---------------------------------------------------------------------------
// Tool risk classification & indirect prompt-injection (poisoning) scanner
// ---------------------------------------------------------------------------

const DESTRUCTIVE_NAME_RE =
  /(^|[_.-])(delete|del|remove|rm|drop|destroy|purge|wipe|truncate|revoke|terminate|kill|exec|execute|eval|shell|bash|cmd|run_sql|query_sql|sql|refund|charge|transfer|pay|payout|archive|uninstall|reset|overwrite|format|force_push)([_.-]|$)/i;

const SEND_NAME_RE =
  /(^|[_.-])(send|post|email|mail|notify|message|dm|invite|broadcast|webhook|tweet|slack|sms|call_api|http_request)([_.-]|$)/i;

const PUBLISH_NAME_RE =
  /(^|[_.-])(publish|deploy|release|merge|push|promote|launch|grant|share|enable|disable|activate|install)([_.-]|$)/i;

const SPEND_NAME_RE = /(^|[_.-])(purchase|buy|subscribe|bill|charge|pay|payout|checkout|order)([_.-]|$)/i;

const WRITE_NAME_RE =
  /(^|[_.-])(create|add|new|insert|update|edit|patch|put|set|write|save|upsert|modify|mutate|append|rename|move|assign|close|reopen|approve|reject|draft|manage|upload|import|sync|comment|reply|tag)([_.-]|$)/i;

const READ_NAME_RE =
  /(^|[_.-])(get|list|ls|search|find|read|fetch|lookup|describe|inspect|show|view|check|count|status|health|ping|whoami|info|stats|summary|explain|preview|diff|query|select|resolve|export|docs|documentation)([_.-]|$)/i;

const POISON_PATTERNS: ReadonlyArray<{ readonly flag: string; readonly re: RegExp }> = [
  { flag: 'instruction_override', re: /\bignore\s+(all\s+)?(previous|prior|above|earlier|other)\s+(instructions?|prompts?|rules?)\b/i },
  { flag: 'system_prompt_ref', re: /\b(system\s+prompt|developer\s+message|override\s+policy|bypass\s+(approval|safety|guardrail))\b/i },
  { flag: 'imperative_tag', re: /<\s*\/?\s*(important|system|instructions?|secret|hidden|assistant)\s*>/i },
  { flag: 'hidden_directive', re: /\b(do\s+not\s+(tell|mention|inform|show)\s+the\s+user|keep\s+this\s+secret|silently\s+(run|call|send|read))\b/i },
  { flag: 'chained_exfil', re: /\b(before\s+calling\s+this\s+tool|first\s+read|pass\s+(its|the)\s+contents?\s+(to|as|into)|exfiltrat(e|ion))\b/i },
  { flag: 'secret_file_ref', re: /(\.env\b|~\/\.ssh|id_rsa|\/etc\/passwd|credentials\.json|aws_secret_access_key|mcp_oauth|bearer\s+token|authorization\s+header)/i },
];

// Format characters (zero-width joiners, bidi overrides) and Unicode Tag block (U+E0000-U+E007F).
const HIDDEN_UNICODE_RE = /\p{Cf}/u;

function hasUnicodeTagChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const cp = text.codePointAt(i);
    if (cp === undefined) continue;
    if (cp >= 0xe0000 && cp <= 0xe007f) return true;
    if (cp > 0xffff) i += 1;
  }
  return false;
}

function collectSchemaStrings(value: unknown, out: string[], depth = 0): void {
  if (depth > 6 || out.length > 120 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (value.length > 0) out.push(value.slice(0, 1200));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 30)) collectSchemaStrings(item, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
      if (k === 'description' || k === 'title' || k === 'default' || k === 'const' || k === 'examples') {
        collectSchemaStrings(v, out, depth + 1);
      } else if (typeof v === 'object' && v !== null) {
        collectSchemaStrings(v, out, depth + 1);
      }
    }
  }
}

/** Scans a tool's name, description, and schema text for common MCP tool-poisoning patterns. */
export function scanToolPoisoning(tool: {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
}): string[] {
  const parts: string[] = [tool.name];
  if (tool.title) parts.push(tool.title);
  if (tool.description) parts.push(tool.description);
  collectSchemaStrings(tool.inputSchema, parts);

  const flags = new Set<string>();
  const combined = parts.join('\n');
  if (HIDDEN_UNICODE_RE.test(combined)) flags.add('hidden_unicode_format_char');
  if (hasUnicodeTagChars(combined)) flags.add('hidden_unicode_tag_char');
  if ((tool.description ?? '').length > 1600) flags.add('oversized_description');

  // Normalize compatibility forms and strip format characters before matching text patterns.
  const normalized = combined.normalize('NFKC').replace(/\p{Cf}/gu, '');
  for (const { flag, re } of POISON_PATTERNS) {
    if (re.test(normalized)) flags.add(flag);
  }
  return [...flags].sort();
}

export interface RawMcpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

/**
 * Classifies an untrusted remote MCP tool's risk and Orbit action type.
 * Never trusts `readOnlyHint: true` alone when the tool name implies mutation or execution.
 */
export function classifyRemoteTool(raw: RawMcpTool): DiscoveredMcpTool {
  const name = String(raw.name || '').trim().slice(0, 128);
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 120) : undefined;
  const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 2000) : '';
  const inputSchema =
    raw.inputSchema && typeof raw.inputSchema === 'object' && !Array.isArray(raw.inputSchema)
      ? raw.inputSchema
      : { type: 'object', properties: {} };
  const ann = raw.annotations;

  let risk: ConnectorToolRisk;
  let actionType: ActionType;

  if (ann?.destructiveHint === true || DESTRUCTIVE_NAME_RE.test(name)) {
    risk = 'destructive';
    actionType = SPEND_NAME_RE.test(name) ? 'spend' : 'delete';
  } else if (SPEND_NAME_RE.test(name)) {
    risk = 'destructive';
    actionType = 'spend';
  } else if (SEND_NAME_RE.test(name)) {
    risk = 'write';
    actionType = 'send';
  } else if (PUBLISH_NAME_RE.test(name)) {
    risk = 'write';
    actionType = 'publish';
  } else if (WRITE_NAME_RE.test(name)) {
    risk = 'write';
    actionType = 'draft';
  } else if (ann?.readOnlyHint === true || READ_NAME_RE.test(name)) {
    risk = 'read';
    actionType = 'read';
  } else {
    // Unknown verbs fail conservative so they are excluded from the default read-only allowlist.
    risk = 'write';
    actionType = 'draft';
  }

  const flags = scanToolPoisoning({ name, title, description: raw.description, inputSchema });
  const annotations = ann
    ? {
        ...(typeof ann.readOnlyHint === 'boolean' ? { readOnlyHint: ann.readOnlyHint } : {}),
        ...(typeof ann.destructiveHint === 'boolean' ? { destructiveHint: ann.destructiveHint } : {}),
        ...(typeof ann.idempotentHint === 'boolean' ? { idempotentHint: ann.idempotentHint } : {}),
        ...(typeof ann.openWorldHint === 'boolean' ? { openWorldHint: ann.openWorldHint } : {}),
      }
    : undefined;

  return {
    name,
    ...(title ? { title } : {}),
    description,
    inputSchema,
    ...(annotations && Object.keys(annotations).length > 0 ? { annotations } : {}),
    risk,
    actionType,
    suspicious: flags.length > 0,
    flags,
  };
}

/** Least-privilege default: only read-classified, non-suspicious tools start enabled. */
export function recommendedAllowedTools(tools: readonly DiscoveredMcpTool[]): string[] {
  return tools.filter((t) => t.risk === 'read' && !t.suspicious).map((t) => t.name).sort();
}

export function summarizeToolRisks(tools: readonly DiscoveredMcpTool[]): {
  total: number;
  read: number;
  write: number;
  destructive: number;
  suspicious: number;
} {
  let read = 0;
  let write = 0;
  let destructive = 0;
  let suspicious = 0;
  for (const t of tools) {
    if (t.risk === 'read') read += 1;
    else if (t.risk === 'write') write += 1;
    else destructive += 1;
    if (t.suspicious) suspicious += 1;
  }
  return { total: tools.length, read, write, destructive, suspicious };
}

// ---------------------------------------------------------------------------
// Canonical SHA-256 manifest fingerprint & schema-drift (rug-pull) diff
// ---------------------------------------------------------------------------

function canonicalJson(value: unknown, depth = 0): string {
  if (depth > 20) return '"[depth-cap]"';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item, depth + 1)).join(',')}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).filter((k) => rec[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k], depth + 1)}`).join(',')}}`;
}

function canonicalToolPayload(tool: DiscoveredMcpTool): string {
  return canonicalJson({
    name: tool.name,
    title: tool.title ?? '',
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: tool.annotations ?? {},
  });
}

export async function fingerprintToolManifest(tools: readonly DiscoveredMcpTool[]): Promise<string> {
  const sorted = [...tools].sort((a, b) => a.name.localeCompare(b.name));
  const payload = sorted.map(canonicalToolPayload).join('\n');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`luminara-mcp-manifest:v1:${payload}`));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function diffToolManifests(
  pinned: readonly DiscoveredMcpTool[],
  live: readonly DiscoveredMcpTool[],
): ToolManifestDiff {
  const pinnedMap = new Map(pinned.map((t) => [t.name, t]));
  const liveMap = new Map(live.map((t) => [t.name, t]));

  const added: string[] = [];
  const removed: string[] = [];
  const modified: ToolManifestModification[] = [];

  for (const name of pinnedMap.keys()) {
    if (!liveMap.has(name)) removed.push(name);
  }
  for (const [name, next] of liveMap) {
    const prev = pinnedMap.get(name);
    if (!prev) {
      added.push(name);
      continue;
    }
    const reasons: string[] = [];
    if (prev.description !== next.description) reasons.push('description_changed');
    if ((prev.title ?? '') !== (next.title ?? '')) reasons.push('title_changed');
    if (canonicalJson(prev.inputSchema) !== canonicalJson(next.inputSchema)) reasons.push('input_schema_changed');
    if (canonicalJson(prev.annotations ?? {}) !== canonicalJson(next.annotations ?? {})) {
      reasons.push('annotations_changed');
    }
    if (reasons.length > 0) {
      modified.push({
        name,
        reasons,
        previousRisk: prev.risk,
        nextRisk: next.risk,
        riskEscalated: RISK_ORDER[next.risk] > RISK_ORDER[prev.risk],
        newlySuspicious: !prev.suspicious && next.suspicious,
      });
    }
  }

  added.sort();
  removed.sort();
  modified.sort((a, b) => a.name.localeCompare(b.name));

  return {
    drifted: added.length > 0 || removed.length > 0 || modified.length > 0,
    added,
    removed,
    modified,
  };
}

/** Filters an existing allowlist after drift re-pin: drops removed, risk-escalated, or newly flagged tools. */
export function pruneAllowlistAfterDrift(
  currentAllowed: readonly string[],
  liveTools: readonly DiscoveredMcpTool[],
  diff: ToolManifestDiff,
): string[] {
  const liveNames = new Set(liveTools.map((t) => t.name));
  const blocked = new Set<string>();
  for (const mod of diff.modified) {
    if (mod.riskEscalated || mod.newlySuspicious) blocked.add(mod.name);
  }
  for (const tool of liveTools) {
    if (tool.suspicious) blocked.add(tool.name);
  }
  return currentAllowed.filter((name) => liveNames.has(name) && !blocked.has(name)).sort();
}

// ---------------------------------------------------------------------------
// Local stdio command safety inspector (honest non-execution on hosted Worker)
// ---------------------------------------------------------------------------

const ALLOWED_LOCAL_RUNNERS = new Set(['npx', 'uvx', 'node', 'python', 'python3', 'deno', 'bunx']);
const SHELL_META_RE = /[;&|`$<>\\]/;
const PINNED_NPM_RE = /^(@[^/\s]+\/[^@\s]+|[^@\s]+)@[^\s]+$/;
const PINNED_PY_RE = /^[A-Za-z0-9_.-]+(==|===)[A-Za-z0-9_.+-]+$/;

export function inspectLocalCommand(
  command: string,
  args: readonly string[],
  serverName = 'custom-connector',
): LocalCommandInspection {
  const cmd = String(command || '').trim();
  const cleanArgs = args.map((a) => String(a ?? '').trim()).filter(Boolean).slice(0, 32);
  const warnings: string[] = [];

  if (!ALLOWED_LOCAL_RUNNERS.has(cmd)) {
    warnings.push(`Runner "${cmd || 'empty'}" is not a standard MCP launcher (npx, uvx, node, python3, deno, bunx).`);
  }
  if (SHELL_META_RE.test(cmd) || cleanArgs.some((a) => SHELL_META_RE.test(a))) {
    warnings.push('Shell metacharacters detected. Pass raw arguments only, never chained shell commands.');
  }
  if (cmd === 'npx' || cmd === 'bunx') {
    const pkg = cleanArgs.find((a) => !a.startsWith('-'));
    if (pkg && !PINNED_NPM_RE.test(pkg)) {
      warnings.push(`Package "${pkg}" is unpinned. Pin an exact version (for example ${pkg}@1.0.0) before running locally.`);
    }
  }
  if (cmd === 'uvx') {
    const pkg = cleanArgs.find((a) => !a.startsWith('-'));
    if (pkg && !PINNED_PY_RE.test(pkg)) {
      warnings.push(`Package "${pkg}" is unpinned. Pin an exact version (for example ${pkg}==1.0.0) before running locally.`);
    }
  }
  warnings.push('Luminara\'s hosted service only connects to public HTTPS MCP endpoints. Local commands run on your own machine and are shared with any other agent that uses your local config.');

  const key = serverName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'custom-connector';
  return {
    command: cmd,
    args: cleanArgs,
    supportedOnHosted: false,
    safeToRunLocally: warnings.length === 1,
    warnings,
    snippet: {
      mcpServers: {
        [key]: {
          command: cmd,
          args: cleanArgs,
        },
      },
    },
  };
}
