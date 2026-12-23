/**
 * Features that stay off in production until an operator turns one flag on
 * in its own change. Absent and "false" both count as off. Do not add a flag
 * that production already enables (card checkout, the Oracle server, the audit queue).
 */
import type { Env } from './env';

export const PREPROD_GATED_FLAGS = [
  'PROOF_ANCHOR_ENABLED',
  'PROOF_XDC_ENABLED',
  'TRUST_RECEIPTS_ENABLED',
  'CITATION_WATCH_LIVE',
  'DOMAIN_VERIFY_ENABLED',
  'MK_ASSET_CHECK_ENABLED',
  'MK_BRAND_INTERVIEW_ENABLED',
  'MK_DRAFTS_ENABLED',
  'AUDIT_RECEIPTS_ENABLED',
  'COMMUNITY_FEED_ENABLED',
  'LUMENS_ENABLED',
  'DECISION_CHECKS_ENABLED',
  'DECISION_RETEST_ENABLED',
  'ORACLE_AUTO_TOOLS',
  'ORACLE_AGENT_ENABLED',
  'WATCH_AGENT_ENABLED',
  'MEMORY_LLM_EXTRACT',
  'MEMORY_TRUST_WRITES',
  'MEMORY_TRUST_LABELS',
  'LAUNCHPAD_ENABLED',
  'LAUNCHPAD_MAINNET_ENABLED',
  'LAUNCHPAD_SKIP_CHAIN_VERIFY',
  'OTP_SMS_ENABLED',
  'REQUEST_SIGNING_REQUIRED',
  'GSC_OAUTH_ENABLED',
  'TOOL_GATEWAY_ENABLED',
  'MK_PROOF_REPORT_ENABLED',
  'GSC_READ_ENABLED',
  'HERO_AB_ENABLED',
  'MK_PUBLISH_ENABLED',
  'MK_AGENCY_ENABLED',
  'MK_COMPETITOR_GAPS_ENABLED',
  'CREW_SOCIAL_ENABLED',
  'ORBIT_STAGE',
  'ORBIT_ACTIVITY',
  'ORBIT_TELEGRAM',
  'ORBIT_ANDROID',
  'ORBIT_RULES',
  'VISIBILITY_WATCH_ENABLED',
  'SUITE_LSI_BRIDGE_ENABLED',
  'SUITE_LSI_LINK_ENABLED',
  'LUMINARA_BROWSER_RUNS_ENABLED',
  'VISIBILITY_CREW_ENABLED',
  'VISIBILITY_GROWTH_ENABLED',
  'CREW_SOCIAL_PUBLISH_ENABLED',
  'CREW_SOCIAL_BRIEF_ENABLED',
  'LOCAL_MODEL_DIRECTORY_ENABLED',
] as const satisfies readonly (keyof Env)[];

export type PreprodGatedFlag = (typeof PREPROD_GATED_FLAGS)[number];

const ENABLING = new Set(['true', 'on', 'enforce', '1', 'yes']);

/** True when a flag var's value turns its feature on. Missing, empty and "false" are off. */
export function flagEnabled(value: unknown): boolean {
  return ENABLING.has(String(value ?? '').trim().toLowerCase());
}

/** Flag names whose prod value would turn the feature on. Missing means off. */
export function enabledPreprodFlags(vars: Record<string, unknown> | undefined): PreprodGatedFlag[] {
  const source = vars ?? {};
  const enabled: PreprodGatedFlag[] = [];
  for (const flag of PREPROD_GATED_FLAGS) {
    if (flagEnabled(source[flag])) enabled.push(flag);
  }
  return enabled;
}
