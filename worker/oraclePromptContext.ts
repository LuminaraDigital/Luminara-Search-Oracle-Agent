/**
 * Everything the hosted Oracle's system prompt is built from, gathered for one chat turn:
 * the published role (if it passes the brand gate), this owner's recent corrections for the
 * site in scope, recalled memory and owner rules. All four reads run together and degrade
 * safely on error, so a failed store read never blocks a reply.
 */
import type { Env } from './env';
import { loadAgentSkill } from './agentSkills';
import { buildOracleSystemPrompt, oracleSurfaceFrom } from './oracleInteractionGuard';
import { flagEnabled } from './preprodFlags';
import { isLuminaraOnly, PLAYBOOK_MAX_CORRECTIONS, type AccountCorrection } from '../services/prompts/crew';

export const ORACLE_CHAT_SKILL_SLUG = 'oracle-chat';

export type OraclePromptContext = {
  systemPrompt: string;
  /** The published role version in the prompt; 0 when the bundled role is used. */
  skillVersion: number;
  /** True when a published role named another brand and the bundled role was used instead. */
  roleOverrideRejected: boolean;
  /** Recalled facts the reply's evidence check may treat as the owner's (all of them with trust labels off). */
  memoryFacts: string[];
};

/** Versions already logged as rejected in this isolate, so a stale row warns once, not every turn. */
const rejectedVersionsLogged = new Set<number>();

async function publishedRole(env: Env): Promise<{ role: string | null; version: number; rejected: boolean }> {
  const skill = await loadAgentSkill(env, ORACLE_CHAT_SKILL_SLUG);
  if (!skill || skill.version <= 0) return { role: null, version: 0, rejected: false };
  if (isLuminaraOnly(skill.promptBody)) return { role: skill.promptBody, version: skill.version, rejected: false };
  // A row stored before the brand gate existed: keep the bundled role instead.
  if (!rejectedVersionsLogged.has(skill.version)) {
    rejectedVersionsLogged.add(skill.version);
    console.warn(JSON.stringify({ event: 'oracle_role_override_rejected', version: skill.version, reason: 'names_other_brand' }));
  }
  return { role: null, version: 0, rejected: true };
}

async function recentCorrections(env: Env, accountId: string, projectId: string | null): Promise<AccountCorrection[]> {
  const { resolveProjectScope } = await import('./scopedMemory');
  const { listRecentCorrections } = await import('./rsiCorrections');
  const scope = await resolveProjectScope(env, accountId, { projectId });
  if (typeof projectId === 'string' && projectId.trim() && !scope.domain) return [];
  return listRecentCorrections(env, accountId, { domain: scope.domain, limit: PLAYBOOK_MAX_CORRECTIONS });
}

async function recalledMemory(env: Env, accountId: string, message: string, projectId: string | null) {
  const { recallBlock } = await import('./memoryRecall');
  return recallBlock(env, accountId, message, { projectId });
}

async function ownerRules(env: Env, accountId: string, projectId: string | null): Promise<string> {
  const { ownerRulesPromptBlock } = await import('./scopedMemory');
  return ownerRulesPromptBlock(env, accountId, projectId);
}

function orFallback<T>(work: Promise<T>, fallback: T, event: string): Promise<T> {
  return work.catch((err) => {
    console.warn(JSON.stringify({ event, error: String(err) }));
    return fallback;
  });
}

export async function resolveOraclePromptContext(
  env: Env,
  accountId: string,
  input: { message: string; projectId: string | null; surface: unknown },
): Promise<OraclePromptContext> {
  const [role, corrections, memory, rules] = await Promise.all([
    orFallback(publishedRole(env), { role: null, version: 0, rejected: false }, 'oracle_role_load_failed'),
    orFallback(recentCorrections(env, accountId, input.projectId), [], 'crew_playbook_corrections_failed'),
    orFallback(recalledMemory(env, accountId, input.message, input.projectId), { block: '', facts: [], honestyFacts: [] }, 'memory_recall_failed'),
    orFallback(ownerRules(env, accountId, input.projectId), '', 'owner_rules_failed'),
  ]);
  return {
    systemPrompt: buildOracleSystemPrompt({
      message: input.message,
      surface: oracleSurfaceFrom(input.surface),
      roleOverride: role.role,
      socialEnabled: flagEnabled(env.CREW_SOCIAL_ENABLED),
      corrections,
      extraBlocks: [memory.block, rules],
    }),
    skillVersion: role.version,
    roleOverrideRejected: role.rejected,
    memoryFacts: memory.block ? memory.honestyFacts : [],
  };
}
