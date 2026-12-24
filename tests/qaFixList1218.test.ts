import { describe, expect, it } from 'vitest';
import { currentPlanBadgeId, NO_TAX_LINE } from '../components/paywall/planCopy';
import { LIVE_SAMPLE_SNAPSHOT } from '../services/marketing/liveSampleSnapshot';

describe('currentPlanBadgeId', () => {
  const q = (plan: string | undefined, isUnlimited = false) => ({ plan, isUnlimited });
  it('shows nothing for signed-out users or before the quota lands', () => {
    expect(currentPlanBadgeId(false, q('growth'))).toBeNull();
    expect(currentPlanBadgeId(true, null)).toBeNull();
  });
  it('names free and paid plans, and never guesses an unnamed active plan', () => {
    expect(currentPlanBadgeId(true, q(undefined))).toBe('free');
    expect(currentPlanBadgeId(true, q('free'))).toBe('free');
    expect(currentPlanBadgeId(true, q('growth', true))).toBe('growth');
    expect(currentPlanBadgeId(true, q('active', true))).toBeNull();
  });
});

describe('copy and sample', () => {
  it('names the currency without claiming GST', () => {
    expect(NO_TAX_LINE).toContain('(AUD)');
    expect(NO_TAX_LINE).not.toMatch(/GST/i);
  });
  it('sample report has one row per label', () => {
    const labels = LIVE_SAMPLE_SNAPSHOT.rows.map((r) => r.label);
    expect(new Set(labels).size).toBe(labels.length);
  });
});
