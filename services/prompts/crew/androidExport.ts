/**
 * Renders the crew prompts as a Kotlin source file for the Android app, which calls the
 * model from the phone and cannot import TypeScript. `tests/androidCrewPrompts.test.ts`
 * fails when the committed Kotlin file differs from this output; regenerate it with
 * `npm run android:crew-prompts`.
 */

import { CREW_CONSTITUTION, CREW_CONSTITUTION_VERSION } from './constitution';
import { SURFACE_PROMPTS } from './surfaces';
import { TEAMMATE_PROMPTS, type CrewTeammate } from './teammates';
import { GLOBAL_PLAYBOOK } from './playbook';

export const ANDROID_CREW_PROMPTS_PATH =
  'apps/android/app/src/main/kotlin/com/luminarasuite/app/core/model/CrewPrompts.kt';

/** Longest escaped text in one Kotlin literal, so a source line stays within the 120-character style limit. */
export const KOTLIN_LITERAL_MAX_CHARS = 96;

/** Split one line of text into pieces of at most `max` escaped characters, breaking after a space. */
function wrapLine(line: string, max: number, escape: (s: string) => string): string[] {
  const pieces: string[] = [];
  let rest = line;
  while (escape(rest).length > max) {
    let cut = max;
    while (cut > 0 && escape(rest.slice(0, cut)).length > max) cut -= 1;
    const space = rest.lastIndexOf(' ', cut - 1);
    const at = space > 0 ? space + 1 : cut;
    pieces.push(rest.slice(0, at));
    rest = rest.slice(at);
  }
  pieces.push(rest);
  return pieces;
}

/**
 * Kotlin string literals joined with `+`: one per line of text, and long lines wrapped
 * after a space, so diffs stay readable and every source line passes the style checks.
 */
export function kotlinStringExpression(text: string, indent: string, max = KOTLIN_LITERAL_MAX_CHARS): string {
  const escape = (line: string) =>
    line.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/\t/g, '\\t').replace(/\r/g, '');
  const lines = text.split('\n');
  const literals: string[] = [];
  // The Kotlin style checker wants the first literal at `indent` and each one after it one step deeper.
  lines.forEach((line, idx) => {
    const pieces = wrapLine(line, max, escape);
    pieces.forEach((piece, p) => {
      const newline = p === pieces.length - 1 && idx < lines.length - 1 ? '\\n' : '';
      const at = literals.length === 0 ? indent : `${indent}    `;
      literals.push(`${at}"${escape(piece)}${newline}"`);
    });
  });
  return literals.join(' +\n');
}

function constant(name: string, text: string): string {
  return `    const val ${name}: String =\n${kotlinStringExpression(text, '        ')}`;
}

function playbookFor(teammate: CrewTeammate): string {
  const lessons = GLOBAL_PLAYBOOK.filter((l) => l.teammates.includes(teammate));
  if (lessons.length === 0) return '';
  return ['# Playbook (learned; the rules above always win)', lessons.map((l) => `- ${l.text}`).join('\n')].join('\n\n');
}

export function renderAndroidCrewPromptsKotlin(): string {
  return `// Generated from services/prompts/crew by \`npm run android:crew-prompts\`. Do not edit by hand.
// tests/androidCrewPrompts.test.ts fails when this file and the web prompts differ.
package com.luminarasuite.app.core.model

/** Luminara Suite crew prompts for on-device model calls, identical to the web app's. */
object CrewPrompts {
    const val CONSTITUTION_VERSION: String = "${CREW_CONSTITUTION_VERSION}"

${constant('CONSTITUTION', CREW_CONSTITUTION)}

${constant('ROLE_ORACLE', TEAMMATE_PROMPTS.oracle)}

${constant('ROLE_AUDITOR', TEAMMATE_PROMPTS.auditor)}

${constant('SURFACE_MOBILE', SURFACE_PROMPTS.mobile)}

${constant('PLAYBOOK_ORACLE', playbookFor('oracle'))}

${constant('PLAYBOOK_AUDITOR', playbookFor('auditor'))}

    /** The Oracle's system prompt on the phone, followed by the task's own instructions. */
    fun oracle(task: String): String = join(CONSTITUTION, ROLE_ORACLE, SURFACE_MOBILE, PLAYBOOK_ORACLE, task)

    /** The Auditor's system prompt on the phone, followed by the task's own instructions. */
    fun auditor(task: String): String = join(CONSTITUTION, ROLE_AUDITOR, SURFACE_MOBILE, PLAYBOOK_AUDITOR, task)

    /**
     * For studio work over the owner's sources (answers with citations, briefing scripts in JSON):
     * the constitution, then the task, whose format and length rules replace the phone reply shape.
     */
    fun studio(task: String): String =
        join(CONSTITUTION, STUDIO_FORMAT, task)

    private const val STUDIO_FORMAT: String =
        "# Format for this task\\n" +
            "The task below sets the format and length. Follow it exactly, " +
            "even where it differs from the usual short reply shape."

    private fun join(vararg blocks: String): String =
        blocks.map { it.trim() }.filter { it.isNotEmpty() }.joinToString("\\n\\n")
}
`;
}
