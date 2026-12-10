/**
 * Memory trust tiers shared by the Worker and the web app: the tier names, their order and
 * the plain-language words shown for each. Docs: docs/plans/memory-trust-tiers.md (section 2.1).
 */

export const TRUST_TIERS = [
  'owner_stated',
  'owner_approved',
  'chat_extracted',
  'agent_written',
  'unknown',
  'external',
] as const;

export type TrustTier = (typeof TRUST_TIERS)[number];

/** Higher is more trusted. */
export const TRUST_RANK: Readonly<Record<TrustTier, number>> = {
  owner_stated: 6,
  owner_approved: 5,
  chat_extracted: 4,
  agent_written: 3,
  unknown: 2,
  external: 1,
};

export function isTrustTier(value: unknown): value is TrustTier {
  return typeof value === 'string' && (TRUST_TIERS as readonly string[]).includes(value);
}

/** Unknown or missing values read as `unknown`, which errs toward less trust. */
export function toTrustTier(value: unknown): TrustTier {
  return isTrustTier(value) ? value : 'unknown';
}

export function isRelayOrigin(origin: string | null | undefined): boolean {
  return typeof origin === 'string' && origin.startsWith('mcp:') && origin.endsWith(':relay');
}

/** The chat composer's rule (T12): a message is pasted when pastes supplied at least half its characters. */
export function mostlyPasted(pastedChars: number, text: string): boolean {
  return pastedChars > 0 && pastedChars * 2 >= text.length;
}

/** True when the owner has not yet said or approved this row, so the lists offer Confirm. */
export function needsOwnerConfirm(tier: TrustTier | undefined): boolean {
  return tier !== undefined && TRUST_RANK[tier] < TRUST_RANK.owner_approved;
}

/** Who saved a fact, for the owner's own memory and rule lists. */
export function trustSourceLabel(tier: TrustTier, origin?: string | null): string {
  switch (tier) {
    case 'owner_stated':
      return 'Saved by you';
    case 'owner_approved':
      return 'Approved by you';
    case 'chat_extracted':
      return 'From your chat';
    case 'agent_written':
      if (isRelayOrigin(origin)) return 'Your agent, said to be from you';
      if (origin?.startsWith('dream')) return 'Luminara Dreaming';
      if (origin === 'chat:paste') return 'Pasted into chat';
      return 'An agent';
    case 'external':
      return 'Web page or audit';
    default:
      return 'Source not recorded';
  }
}
