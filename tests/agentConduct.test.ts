import { describe, expect, it } from 'vitest';
import { SYSTEM_INSTRUCTIONS } from '../constants';
import {
  AGENT_CONDUCT_RUNTIME,
  luminaraAgentConductSkill
} from '../services/skills/agentConduct';
import { skillsGeneratorService } from '../services/harness/skillsGeneratorService';
import { findForeignBrands } from '../services/prompts/crew/brandGuard';

describe('luminara-agent-conduct', () => {
  it('is registered first in the Skills Hub catalog', () => {
    const skills = skillsGeneratorService.listSkills();
    expect(skills[0]?.id).toBe('luminara-agent-conduct');
    expect(skillsGeneratorService.getSkill('luminara-agent-conduct')?.category).toBe('conduct');
  });

  it('exports platform manifests that name only Luminara Suite', () => {
    const md = skillsGeneratorService.formatForPlatform(luminaraAgentConductSkill, 'antigravity');
    expect(md).toContain('name: luminara-agent-conduct');
    expect(md).toContain('---');
    expect(md).not.toMatch(/You are Claude\b/i);
    expect(md).toMatch(/Never name, or claim to be, any other company/i);
    expect(findForeignBrands(luminaraAgentConductSkill.systemPrompt)).toEqual([]);
    expect(findForeignBrands(luminaraAgentConductSkill.markdownTemplate)).toEqual([]);
    expect(findForeignBrands(luminaraAgentConductSkill.description)).toEqual([]);
  });

  it('injects compact conduct norms into Oracle system instructions', () => {
    expect(SYSTEM_INSTRUCTIONS).toContain(AGENT_CONDUCT_RUNTIME.slice(0, 40));
    expect(SYSTEM_INSTRUCTIONS).toContain('audit template above still wins');
    expect(SYSTEM_INSTRUCTIONS).not.toMatch(/You are Claude\b/i);
  });

  it('keeps the audit and conduct prompts free of other company names', () => {
    expect(findForeignBrands(SYSTEM_INSTRUCTIONS)).toEqual([]);
    expect(findForeignBrands(AGENT_CONDUCT_RUNTIME)).toEqual([]);
  });
});
