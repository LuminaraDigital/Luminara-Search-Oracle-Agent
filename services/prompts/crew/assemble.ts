/**
 * Builds a Luminara Suite crew system prompt in three tiers, stable first so hosted
 * models can reuse the cached prefix:
 *
 * 1. Stable: constitution, then the teammate role (which an admin may override at
 *    runtime through the gated `agent_skills` catalog), then any fixed rules for that
 *    teammate, then the surface rules.
 * 2. Task: methods (skills) selected for this message.
 * 3. Volatile: playbook (global lessons and this owner's corrections), then any blocks
 *    the caller adds (business profile, recalled memory, owner rules).
 *
 * The constitution is always first and cannot be replaced by a runtime override.
 */

import { CREW_CONSTITUTION } from './constitution';
import { renderPlaybookBlock, type AccountCorrection } from './playbook';
import { renderSkillsBlock, selectCrewSkills } from './skills';
import { SURFACE_PROMPTS, type CrewSurface } from './surfaces';
import { TEAMMATE_PROMPTS, type CrewTeammate } from './teammates';

export type CrewPromptInput = {
  teammate: CrewTeammate;
  surface: CrewSurface;
  /** The owner's latest message, used only to pick skills. */
  message?: string;
  /** Runtime role text from the agent_skills catalog; replaces only the teammate role. */
  roleOverride?: string | null;
  /** Fixed rules for this teammate's endpoint, kept in the cached prefix and above the playbook. */
  roleRules?: string | null;
  corrections?: readonly AccountCorrection[];
  /** Extra blocks in order, for example business profile, memory, owner rules. */
  extraBlocks?: ReadonlyArray<string | null | undefined>;
};

/** The stable prefix for a teammate and surface (no message-dependent parts). */
export function buildCrewStablePrefix(
  teammate: CrewTeammate,
  surface: CrewSurface,
  roleOverride?: string | null,
  roleRules?: string | null,
): string {
  const role = roleOverride && roleOverride.trim() ? roleOverride.trim() : TEAMMATE_PROMPTS[teammate];
  return [CREW_CONSTITUTION, role, roleRules?.trim(), SURFACE_PROMPTS[surface]].filter(Boolean).join('\n\n');
}

export function buildCrewSystemPrompt(input: CrewPromptInput): string {
  const blocks: string[] = [buildCrewStablePrefix(input.teammate, input.surface, input.roleOverride, input.roleRules)];
  const skills = renderSkillsBlock(selectCrewSkills(input.teammate, input.message ?? ''));
  if (skills) blocks.push(skills);
  const playbook = renderPlaybookBlock(input.teammate, input.corrections ?? []);
  if (playbook) blocks.push(playbook);
  for (const extra of input.extraBlocks ?? []) {
    if (extra && extra.trim()) blocks.push(extra.trim());
  }
  return blocks.join('\n\n');
}
