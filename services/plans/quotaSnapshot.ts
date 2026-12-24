/**
 * The signed-in account's quota and plan as the client last saw it.
 * apiClient writes it from quota headers and the boot read; the Firebase auth service clears it
 * when the user changes. It lives here so both can import it without an import cycle.
 */

export interface QuotaInfo {
  limit: number;
  used: number;
  remaining: number;
  resetSec: number;
  /** Epoch ms of the daily reset (UTC midnight), from resetSec when the snapshot was written. */
  resetAt: number;
  isUnlimited: boolean;
  plan?: string;
  expiresAt?: number;
  /** Hosted scout credits from a qualified invite. Separate from the daily cap. */
  bonusRemaining?: number;
}

let current: QuotaInfo | null = null;
let epoch = 0;
const listeners = new Set<(q: QuotaInfo | null) => void>();

function publish(next: QuotaInfo | null): void {
  current = next;
  listeners.forEach((fn) => { try { fn(current); } catch {} });
}

export function subscribeQuota(fn: (q: QuotaInfo | null) => void): () => void {
  listeners.add(fn);
  fn(current);
  return () => listeners.delete(fn);
}

/** Refresh account details on mount and on plan changes, including renewals from the paywall. */
export function subscribePlan(refresh: () => void): () => void {
  let previous: QuotaInfo | null | undefined;
  return subscribeQuota(next => {
    if (previous !== undefined && previous?.plan === next?.plan && previous?.expiresAt === next?.expiresAt) return;
    previous = next;
    refresh();
  });
}

export function getCurrentQuotaSync(): QuotaInfo | null {
  return current;
}

/** Read before a quota request starts; pass it to writeQuotaSnapshot when the answer arrives. */
export function quotaEpoch(): number {
  return epoch;
}

/** Drops the write when the account changed after `since` was read: the answer belongs to the account that left. */
export function writeQuotaSnapshot(next: Omit<QuotaInfo, 'resetAt'>, since: number): void {
  if (since !== epoch) return;
  publish({ ...next, resetAt: Date.now() + next.resetSec * 1000 });
}

/**
 * The Ask allowance, kept apart from the audit allowance above. Both come back on the same
 * X-Quota-* headers, so without a separate store the badge showed whichever call answered last.
 */
export interface AskQuotaInfo {
  limit: number;
  remaining: number;
  isUnlimited: boolean;
}

let askCurrent: AskQuotaInfo | null = null;
const askListeners = new Set<(q: AskQuotaInfo | null) => void>();

export function subscribeAskQuota(fn: (q: AskQuotaInfo | null) => void): () => void {
  askListeners.add(fn);
  fn(askCurrent);
  return () => askListeners.delete(fn);
}

export function getAskQuotaSync(): AskQuotaInfo | null {
  return askCurrent;
}

function publishAsk(next: AskQuotaInfo | null): void {
  askCurrent = next;
  askListeners.forEach((fn) => { try { fn(next); } catch {} });
}

export function writeAskQuota(next: AskQuotaInfo, since: number): void {
  if (since === epoch) publishAsk(next);
}

/** Sign-out or a different account: the previous account's plan must not leak into the next. */
export function clearQuotaSnapshot(): void {
  epoch += 1;
  publishAsk(null);
  publish(null);
}
