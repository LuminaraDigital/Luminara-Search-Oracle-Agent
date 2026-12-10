import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ANDROID_CREW_PROMPTS_PATH,
  kotlinStringExpression,
  renderAndroidCrewPromptsKotlin,
} from '../services/prompts/crew/androidExport';
import { CREW_CONSTITUTION, buildCrewSystemPrompt, findForeignBrands } from '../services/prompts/crew';

/** Turn a generated Kotlin string expression back into the text it holds. */
function unKotlin(expr: string): string {
  return [...expr.matchAll(/"((?:[^"\\]|\\.)*)"/g)]
    .map((m) => m[1])
    .join('')
    .replace(/\\(["$\\nt])/g, (_, ch: string) => (ch === 'n' ? '\n' : ch === 't' ? '\t' : ch));
}

describe('Android crew prompts', () => {
  it('match the web crew prompts, and rewrite the file when CREW_PROMPTS_WRITE=1', () => {
    const body = renderAndroidCrewPromptsKotlin();
    if (process.env.CREW_PROMPTS_WRITE === '1') writeFileSync(ANDROID_CREW_PROMPTS_PATH, body);
    expect(readFileSync(ANDROID_CREW_PROMPTS_PATH, 'utf8').replace(/\r\n/g, '\n')).toBe(body);
  });

  it('escape Kotlin string templates, quotes and backslashes', () => {
    expect(kotlinStringExpression('a "b" $c \\d', '')).toBe('"a \\"b\\" \\$c \\\\d"');
    expect(kotlinStringExpression('one\ntwo', '')).toBe('"one\\n" +\n    "two"');
  });

  it('keep every generated line within the 120-character style limit', () => {
    for (const line of renderAndroidCrewPromptsKotlin().split('\n')) {
      expect(line.length).toBeLessThanOrEqual(120);
    }
  });

  it('wrap long lines after a space without losing or reordering text', () => {
    const text = `${'word '.repeat(60).trim()} "quoted" $x \\ end\nnext line`;
    const expr = kotlinStringExpression(text, '', 40);
    expect(unKotlin(expr)).toBe(text);
    for (const line of expr.split('\n')) expect(line.length).toBeLessThanOrEqual(40 + 4 + 4);
    expect(unKotlin(kotlinStringExpression(CREW_CONSTITUTION, '    '))).toBe(CREW_CONSTITUTION);
  });

  it('keep every Kotlin string constant under the JVM limit of 65535 bytes', () => {
    const body = renderAndroidCrewPromptsKotlin();
    const constants = body.split(/\n {4}(?:private )?const val /).slice(1);
    expect(constants.length).toBeGreaterThanOrEqual(8);
    for (const constant of constants) {
      expect(Buffer.byteLength(unKotlin(constant), 'utf8')).toBeLessThan(60000);
    }
  });

  it("join to the web app's mobile prompt for the Oracle and the Auditor", () => {
    const body = renderAndroidCrewPromptsKotlin();
    const constant = (name: string) => unKotlin(body.split(`const val ${name}: String =`)[1].split('\n\n')[0]);
    // The same join as CrewPrompts.kt: trim each block, drop empty ones, blank line between.
    const join = (...blocks: string[]) => blocks.map((b) => b.trim()).filter(Boolean).join('\n\n');
    for (const [teammate, role, playbook] of [
      ['oracle', 'ROLE_ORACLE', 'PLAYBOOK_ORACLE'],
      ['auditor', 'ROLE_AUDITOR', 'PLAYBOOK_AUDITOR'],
    ] as const) {
      const onPhone = join(constant('CONSTITUTION'), constant(role), constant('SURFACE_MOBILE'), constant(playbook));
      expect(onPhone).toBe(buildCrewSystemPrompt({ teammate, surface: 'mobile' }));
    }
  });

  it('carry the whole constitution and name only Luminara Suite', () => {
    const body = renderAndroidCrewPromptsKotlin();
    const constitution = body.split('const val CONSTITUTION: String =')[1].split('\n\n')[0];
    expect(unKotlin(constitution)).toBe(CREW_CONSTITUTION);
    expect(findForeignBrands(body.replace(/^(package .*|import .*|\/\/.*)$/gm, ''))).toEqual([]);
  });
});
