import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ANDROID_CREW_PROMPTS_PATH,
  kotlinStringExpression,
  renderAndroidCrewPromptsKotlin,
} from '../services/prompts/crew/androidExport';
import { CREW_CONSTITUTION, findForeignBrands } from '../services/prompts/crew';

describe('Android crew prompts', () => {
  it('match the web crew prompts, and rewrite the file when CREW_PROMPTS_WRITE=1', () => {
    const body = renderAndroidCrewPromptsKotlin();
    if (process.env.CREW_PROMPTS_WRITE === '1') writeFileSync(ANDROID_CREW_PROMPTS_PATH, body);
    expect(readFileSync(ANDROID_CREW_PROMPTS_PATH, 'utf8').replace(/\r\n/g, '\n')).toBe(body);
  });

  it('escape Kotlin string templates, quotes and backslashes', () => {
    expect(kotlinStringExpression('a "b" $c \\d', '')).toBe('"a \\"b\\" \\$c \\\\d"');
    expect(kotlinStringExpression('one\ntwo', '')).toBe('"one\\n" +\n"two"');
  });

  it('keep every Kotlin string constant under the JVM limit of 65535 bytes', () => {
    const body = renderAndroidCrewPromptsKotlin();
    const constants = body.split(/\n {4}(?:private )?const val /).slice(1);
    expect(constants.length).toBeGreaterThanOrEqual(8);
    for (const constant of constants) {
      const literal = (constant.match(/"((?:[^"\\]|\\.)*)"/g) ?? []).join('');
      expect(Buffer.byteLength(literal, 'utf8')).toBeLessThan(60000);
    }
  });

  it('carry the whole constitution and name only Luminara Suite', () => {
    const body = renderAndroidCrewPromptsKotlin();
    const firstLine = CREW_CONSTITUTION.split('\n')[0];
    expect(body).toContain(`"${firstLine}\\n"`);
    expect(findForeignBrands(body.replace(/^(package .*|import .*|\/\/.*)$/gm, ''))).toEqual([]);
  });
});
