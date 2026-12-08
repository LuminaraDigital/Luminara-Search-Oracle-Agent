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

/** One Kotlin string literal per line of text, joined with `+`, so diffs stay readable. */
export function kotlinStringExpression(text: string, indent: string): string {
  const escape = (line: string) =>
    line.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/\t/g, '\\t').replace(/\r/g, '');
  const lines = text.split('\n');
  return lines
    .map((line, idx) => `${indent}"${escape(line)}${idx < lines.length - 1 ? '\\n' : ''}"`)
    .join(' +\n');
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
        "The task below sets the format and length. Follow it exactly, even where it differs from the usual short reply shape."

    private fun join(vararg blocks: String): String =
        blocks.map { it.trim() }.filter { it.isNotEmpty() }.joinToString("\\n\\n")
}
`;
}
