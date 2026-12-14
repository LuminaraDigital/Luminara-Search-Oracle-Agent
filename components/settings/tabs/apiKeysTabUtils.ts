import { formatAuDate } from '../../../utils/formatAuDate';

/**
 * Pure display logic for the Settings "MCP API keys" tab.
 * Kept component-free so the reveal-once and redaction rules are unit-testable.
 */

export type ApiKeyRow = {
  id: string;
  name: string;
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
  scopes?: string[];
  expiresAt?: number | null;
  rpmLimit?: number;
  monthlyBudgetCents?: number | null;
};

export const API_KEY_SCOPE_META: Record<string, { label: string; description: string }> = {
  'mcp:free': {
    label: 'MCP Free',
    description: 'Hosted MCP read/audit tools within your daily quota.',
  },
  'inference:free': {
    label: 'Free Inference',
    description: 'luminara-code & Groq free-tier completions (20 RPM).',
  },
  'inference:invoke': {
    label: 'Pro Inference',
    description: 'Flagship luminara-pro models and higher token throughput (Starter+).',
  },
  'tools:managed': {
    label: 'Managed Tools',
    description: 'Hosted Firecrawl, Tavily, and Exa search relay (Growth+).',
  },
  'seo:audit': {
    label: 'Audits API',
    description: 'Batch technical & GEO audit endpoints (Agency).',
  },
};

export const EXPIRY_PRESETS = [
  { id: 'never', label: 'No expiration', days: 0 },
  { id: '30d', label: '30 days', days: 30 },
  { id: '90d', label: '90 days', days: 90 },
] as const;

export function buildLuminaraInferenceCurl(baseUrl: string, rawKey: string, model = 'luminara-code'): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return [
    `curl -sS "${cleanBase}/api/providers/luminara/v1/chat/completions" \\`,
    `  -H "Authorization: Bearer ${rawKey}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"model":"${model}","messages":[{"role":"user","content":"Audit https://example.com for /llms.txt readiness."}]}'`,
  ].join('\n');
}

export function formatUsdCents(cents: number): string {
  const safe = Number.isFinite(cents) ? Math.max(0, Math.round(cents)) : 0;
  return `$${(safe / 100).toFixed(2)}`;
}

/**
 * Display form for a key row: stored 12-char prefix plus a terminal ellipsis.
 * The raw key only exists in the POST /api-keys response; callers MUST NOT pass
 * it here. This is the second layer: even if a full key leaks in, only the
 * leading prefix and trailing 4 chars are rendered, never the middle.
 */
export function redactKey(prefixOrKey: string): string {
  const raw = String(prefixOrKey || '').trim();
  if (!raw) return '';
  const prefix = raw.startsWith('lm_live_') ? raw.slice(0, 12) : raw.slice(0, 12);
  const last4 = raw.length > 16 ? raw.slice(-4) : '';
  return last4 ? `${prefix}...${last4}` : `${prefix}...`;
}

export function formatKeyRow(row: ApiKeyRow): { label: string; created: string; lastUsed: string } {
  return {
    label: row.name || 'MCP key',
    created: row.createdAt ? formatAuDate(row.createdAt) : '',
    lastUsed: row.lastUsedAt ? formatAuDate(row.lastUsedAt) : 'Never used',
  };
}

export const REVEAL_ONCE_WARNING = 'Store this now. It will not be shown again.';

export const EMPTY_STATE_COPY =
  'No API keys yet. Create one to use Luminara from Cursor, Claude, or any MCP client.';

/**
 * Narrow unknown JSON to rows. Non-rows and rows with full-key material are
 * defensively dropped: list payloads must never carry a `key` field.
 */
export function parseApiKeyList(payload: unknown): ApiKeyRow[] {
  const keys = (payload as { keys?: unknown })?.keys;
  if (!Array.isArray(keys)) return [];
  return keys
    .filter(
      (k): k is Record<string, unknown> =>
        !!k && typeof k === 'object' && typeof (k as { id?: unknown }).id === 'string',
    )
    .map((k) => {
      const { key: _drop, ...rest } = k;
      void _drop;
      const scopes = Array.isArray(rest.scopes)
        ? rest.scopes.filter((s): s is string => typeof s === 'string')
        : undefined;
      return {
        id: String(rest.id),
        name: typeof rest.name === 'string' ? rest.name : 'MCP key',
        prefix: typeof rest.prefix === 'string' ? rest.prefix : 'lm_live_...',
        createdAt: typeof rest.createdAt === 'number' ? rest.createdAt : 0,
        lastUsedAt: typeof rest.lastUsedAt === 'number' ? rest.lastUsedAt : null,
        ...(scopes ? { scopes } : {}),
        ...(rest.expiresAt === null || typeof rest.expiresAt === 'number'
          ? { expiresAt: rest.expiresAt as number | null }
          : {}),
        ...(typeof rest.rpmLimit === 'number' ? { rpmLimit: rest.rpmLimit } : {}),
        ...(rest.monthlyBudgetCents === null || typeof rest.monthlyBudgetCents === 'number'
          ? { monthlyBudgetCents: rest.monthlyBudgetCents as number | null }
          : {}),
      } satisfies ApiKeyRow;
    });
}
