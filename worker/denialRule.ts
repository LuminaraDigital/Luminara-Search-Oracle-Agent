/**
 * A denial with a reason becomes a review rule, scoped to the denied call. The one path for the web
 * deny route and the bot's "Not this one": both pass plain values, so neither needs an HTTP request here.
 * With no reason (the bot has no place to type one) nothing is taught, exactly as on the web.
 * The domain passed in is only a fallback: it names the page on screen, which may be another client's.
 * The denial has already committed, so a failure here loses the rule and never the response.
 */
import type { Env } from './env';
import { compileFeedbackIntoSkillRule } from './selfDrivingHabitat';
import { OWNER_STAMPS } from './memoryTrust';

export type DenialRuleInput = {
  accountId: string;
  userId: string;
  requestId: string;
  toolName: string;
  projectId: string | null;
  argsJson: string | null;
  /** The owner's reason, when they gave one. */
  reason?: unknown;
  /** The page on screen when the web denied it; used only when the request names no domain or project. */
  screenDomain?: unknown;
};

export async function compileDenialRule(env: Env, denial: DenialRuleInput): Promise<{ ruleText: string; factId: string } | null> {
  if (typeof denial.reason !== 'string' || !denial.reason.trim()) return null;

  let domain: string | null = null;
  if (denial.argsJson) {
    try {
      const args = JSON.parse(denial.argsJson) as { domain?: unknown };
      if (typeof args.domain === 'string') domain = args.domain;
    } catch {
      /* malformed args only lose the domain */
    }
  }
  if (!domain && !denial.projectId && typeof denial.screenDomain === 'string') domain = denial.screenDomain;

  try {
    const compiled = await compileFeedbackIntoSkillRule(env, {
      accountId: denial.accountId,
      userId: denial.userId,
      domain,
      projectId: denial.projectId,
      reason: denial.reason,
      targetToolOrAsset: denial.toolName,
      sourceRef: `mcp_deny:${denial.requestId}`,
      trust: OWNER_STAMPS.mcpDeny,
    });
    return compiled.ok ? { ruleText: compiled.ruleText, factId: compiled.factId } : null;
  } catch (err) {
    console.error('[habitat] denial rule failed:', err);
    return null;
  }
}
