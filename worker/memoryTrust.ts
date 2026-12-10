/**
 * Server-side trust stamps for memory writes. The tier comes from the code path that writes,
 * never from the request. Docs: docs/plans/memory-trust-tiers.md (sections 2.1 and 2.3).
 */
import {
  TRUST_RANK,
  TRUST_TIERS,
  isRelayOrigin,
  type TrustTier,
} from '../services/memory/memoryTrustLabels';

export { TRUST_RANK, TRUST_TIERS, isRelayOrigin, isTrustTier, toTrustTier } from '../services/memory/memoryTrustLabels';
export type { TrustTier } from '../services/memory/memoryTrustLabels';

export interface TrustStamp {
  readonly tier: TrustTier;
  readonly origin: string;
}

const ORIGIN_RE = /^[a-z0-9:_]{1,40}$/;

export function trustStamp(tier: TrustTier, origin: string): TrustStamp {
  if (!ORIGIN_RE.test(origin)) throw new Error(`Invalid memory origin: ${origin}`);
  return Object.freeze({ tier, origin });
}

/** Stamps for the owner's own signed-in screens. */
export const OWNER_STAMPS = {
  memoryFacts: trustStamp('owner_stated', 'app:memory_facts'),
  unifiedRemember: trustStamp('owner_stated', 'app:unified_remember'),
  unifiedEdges: trustStamp('owner_stated', 'app:unified_edges'),
  habitatRule: trustStamp('owner_stated', 'app:habitat_rule'),
  mcpDeny: trustStamp('owner_stated', 'app:mcp_deny'),
  confirm: trustStamp('owner_stated', 'app:confirm'),
} as const;

export type ChatChannel = 'chat:web' | 'chat:telegram' | 'app:extract';

export const SYSTEM_STAMPS = {
  finding: trustStamp('external', 'finding'),
  weeklyDecision: trustStamp('external', 'weekly_decision'),
  dreamAuto: trustStamp('agent_written', 'dream:auto'),
  dreamApproved: trustStamp('owner_approved', 'dream:approved'),
} as const;

export function chatStamp(channel: ChatChannel): TrustStamp {
  return trustStamp('chat_extracted', channel);
}

const MCP_CREDENTIAL_KINDS = new Set(['api_key', 'oauth', 'session', 'habitat']);

/** Every MCP write is `agent_written`. A missing or unknown credential kind still fails closed. */
export function stampForMcp(credentialKind: string | null | undefined, relay = false): TrustStamp {
  const kind = credentialKind && MCP_CREDENTIAL_KINDS.has(credentialKind) ? credentialKind : 'unknown';
  return trustStamp('agent_written', relay ? `mcp:${kind}:relay` : `mcp:${kind}`);
}

/** The writer's own tier and every tier below it. */
export function tiersAtOrBelow(tier: TrustTier): TrustTier[] {
  return TRUST_TIERS.filter((t) => TRUST_RANK[t] <= TRUST_RANK[tier]);
}

/** Tiers whose facts count as the owner's own words or chat. */
export function isOwnerTier(tier: TrustTier): boolean {
  return TRUST_RANK[tier] >= TRUST_RANK.chat_extracted;
}

/** Label words shown to the AI next to each recalled fact. */
export function recallLabel(tier: TrustTier, origin?: string | null): string {
  switch (tier) {
    case 'owner_stated':
      return 'you said';
    case 'owner_approved':
      return 'you approved';
    case 'chat_extracted':
      return 'from your chat';
    case 'agent_written':
      return isRelayOrigin(origin) ? 'your agent saved this from you, not confirmed' : 'an agent saved this';
    case 'external':
      return 'from a web page or audit';
    default:
      return 'origin not verified';
  }
}

const LABEL_PHRASES = [
  'you said',
  'you approved',
  'from your chat',
  'agent saved this',
  'not confirmed',
  'origin not verified',
  'from a web page or audit',
];

// JavaScript's \s does not match U+0085, so it is listed with the other line separators.
const LINE_BREAKS = /[\s\u0085\u2028\u2029]+/g;
const BRACKETED = /[[\uFF3B]([^\]\uFF3D]*)[\]\uFF3D]/g;

/**
 * Fact text flattened to one line, with no leading list number and no bracketed text that
 * could pass for a label, so a stored fact cannot look like a separate, more trusted line.
 */
export function cleanRecalledText(text: string): string {
  let out = String(text || '').replace(LINE_BREAKS, ' ').trim();
  out = out.replace(/^\d+\.\s+/, '');
  out = out.replace(BRACKETED, (whole, inner: string) => {
    const lower = inner.toLowerCase();
    const looksLikeLabel = inner.includes('\u00B7') || LABEL_PHRASES.some((p) => lower.includes(p));
    return looksLikeLabel ? inner : whole;
  });
  return out;
}

export function renderRecallLine(
  n: number,
  fact: { kind: string; text: string; trustTier: TrustTier; origin?: string | null },
): string {
  return `${n}. [${fact.kind} \u00B7 ${recallLabel(fact.trustTier, fact.origin)}] ${cleanRecalledText(fact.text)}`;
}
