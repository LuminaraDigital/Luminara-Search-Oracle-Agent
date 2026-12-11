/**
 * What an agent action is called and who does it. One table for every surface that names an
 * approval: the Home feed, the Telegram bot and push, the MCP approval sentence, the web Inbox
 * and the desktop tray. Pure, no imports, so the web and the Worker read the same words.
 *
 * `label` is the phrase after "wants to" or "asks to"; `question` is the same thing put to the owner.
 * A tool that is not listed gets one fallback built from its name.
 */

export type ActionWording = {
  /** Plain words, lower case, no trailing full stop. */
  label: string;
  /** The label as a question to the owner. */
  question: string;
  /** The named teammate who does this kind of work. */
  teammate: string;
};

type Entry = { label: string; question: string };

const ENTRIES: Readonly<Record<string, Entry>> = {
  prepare_cms_mcp_call: { label: 'prepare a change to your website', question: 'Prepare a change to your website?' },
  browse_goal: { label: 'let the hosted browser carry out a goal', question: 'Let the hosted browser carry out a goal on your site?' },
  browse_act: { label: 'let the hosted browser act on a page', question: 'Let the hosted browser act on a page?' },
  browse_close: { label: 'close a hosted browser session', question: 'Close a hosted browser session?' },
  decide_booking_signoff: { label: 'decide on a proposed appointment', question: 'Decide on a proposed appointment?' },
  review_dream_proposal: { label: 'decide on a memory proposal', question: 'Decide on a memory proposal?' },
  crm_bridge_push_record: { label: 'push a record to your connected CRM', question: 'Push a record to your connected CRM?' },
  set_project_monitor: { label: 'change your project checks and email digest', question: 'Change your project checks and email digest?' },
  memory_forget: { label: 'remove a saved memory', question: 'Remove a saved memory?' },
  mint_habitat_token: { label: 'give an outside agent access to a project', question: 'Give an outside agent access to a project?' },
};

const isBrowserTool = (toolName: string) => toolName.startsWith('browse_') || toolName.startsWith('browser_');

/** Fixer for CMS changes, Auditor for site checks and the hosted browser, Coach for memory and decisions, otherwise Luminara. */
export function teammateForTool(toolName: string): string {
  if (toolName === 'prepare_cms_mcp_call') return 'Fixer';
  if (isBrowserTool(toolName)) return 'Auditor';
  if (toolName === 'review_dream_proposal') return 'Coach';
  return 'Luminara';
}

/** True when the tool has its own wording rather than the fallback. */
export function hasActionWording(toolName: string): boolean {
  return Object.prototype.hasOwnProperty.call(ENTRIES, toolName);
}

export function actionWording(toolName: string): ActionWording {
  const teammate = teammateForTool(toolName);
  if (hasActionWording(toolName)) return { ...ENTRIES[toolName], teammate };
  const name = toolName.replace(/_/g, ' ').trim();
  return name
    ? { label: `run ${name}`, question: `Run “${name}” once?`, teammate }
    : { label: 'run a tool', question: 'Run a tool once?', teammate };
}
