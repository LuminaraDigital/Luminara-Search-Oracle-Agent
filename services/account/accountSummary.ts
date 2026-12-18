import { CHECKOUT_TERM_LINE } from '../../components/paywall/planCopy';
import { formatAuDate } from '../../utils/formatAuDate';

const PLAN_TITLES: Record<string, string> = {
  free: 'Free',
  starter: 'Starter',
  growth: 'Growth',
  agency: 'Agency',
};

/** Who Settings should name. Email wins. Telegram has no web email. */
export function signedInAccountLine(email: string | null, telegram: boolean): string {
  if (email) return `Signed in as ${email}`;
  if (telegram) return 'Signed in with Telegram.';
  return 'You are not signed in.';
}

export function planTitle(plan: string | null | undefined): string {
  const key = (plan || 'free').toLowerCase();
  return PLAN_TITLES[key] || key;
}

function leftLine(remaining: number, limit: number, what: string): string {
  return `${Math.max(0, Math.floor(remaining))} of ${Math.max(0, Math.floor(limit))} ${what} left`;
}

/** `2 of 3 audit checks left` for a free allowance. Paid plans have no daily cap. */
export function checksLeftLine(remaining: number, limit: number, unlimited: boolean): string {
  if (unlimited || limit < 0) return 'No daily cap on this plan.';
  return leftLine(remaining, limit, 'audit checks');
}

/** `10 of 10 Ask questions left`: the Ask allowance, counted apart from audit checks. */
export function askLeftLine(remaining: number, limit: number, unlimited: boolean): string {
  if (unlimited || limit < 0) return 'No daily cap on Ask questions on this plan.';
  return leftLine(remaining, limit, 'Ask questions');
}

export function planDetailLine(plan: string | null | undefined, expiresAt?: number | null): string {
  if (!plan || plan === 'free') return 'Free plan. No renewal.';
  const ends = expiresAt ? formatAuDate(expiresAt) : '';
  return ends ? `Ends ${ends}. ${CHECKOUT_TERM_LINE}` : CHECKOUT_TERM_LINE;
}
