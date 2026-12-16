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

/** `teammate` is set when a tool has a named teammate; otherwise the prefix rule below decides. */
type Entry = { label: string; question: string; teammate?: string };

const ENTRIES: Readonly<Record<string, Entry>> = {
  prepare_cms_mcp_call: { label: 'prepare a change to your website', question: 'Prepare a change to your website?', teammate: 'Fixer' },
  browse_goal: { label: 'let the hosted browser carry out a goal', question: 'Let the hosted browser carry out a goal on your site?', teammate: 'Auditor' },
  browse_act: { label: 'let the hosted browser act on a page', question: 'Let the hosted browser act on a page?', teammate: 'Auditor' },
  browse_close: { label: 'close a hosted browser session', question: 'Close a hosted browser session?', teammate: 'Auditor' },
  browser_site_batch: { label: 'read several pages of a site in the hosted browser', question: 'Read several pages of a site in the hosted browser?' },
  decide_booking_signoff: { label: 'decide on a proposed appointment', question: 'Decide on a proposed appointment?' },
  review_dream_proposal: { label: 'decide on a memory proposal', question: 'Decide on a memory proposal?', teammate: 'Coach' },
  dream_consolidate: { label: 'run a memory consolidation', question: 'Run a memory consolidation?' },
  crm_bridge_push_record: { label: 'push a record to your connected CRM', question: 'Push a record to your connected CRM?' },
  set_project_monitor: { label: 'change your project checks and email digest', question: 'Change your project checks and email digest?' },
  memory_forget: { label: 'remove a saved memory', question: 'Remove a saved memory?' },
  mint_habitat_token: { label: 'give an outside agent access to a project', question: 'Give an outside agent access to a project?' },
  research_keywords: { label: 'look up keyword ideas with paid credits', question: 'Look up keyword ideas with paid credits?' },
  get_domain_overview: { label: 'look up a domain overview with paid credits', question: 'Look up a domain overview with paid credits?' },
  get_serp_results: { label: 'look up search results with paid credits', question: 'Look up search results with paid credits?' },
  get_backlinks_overview: { label: 'look up a backlink overview with paid credits', question: 'Look up a backlink overview with paid credits?' },
  get_visibility_snapshot: { label: 'check AI answer visibility with paid credits', question: 'Check AI answer visibility with paid credits?' },
  get_pagespeed_summary: { label: 'check page speed with paid credits', question: 'Check page speed with paid credits?' },
  connect_connector: { label: 'connect a new external connector', question: 'Connect this external connector?' },
  call_connector_tool: { label: 'run a tool on a connected service', question: 'Run a tool on this connected service?' },
  disconnect_connector: { label: 'disconnect an external connector', question: 'Disconnect this external connector?' },
};

const isBrowserTool = (toolName: string) => toolName.startsWith('browse_') || toolName.startsWith('browser_');

/** The teammate named for the tool, else Auditor for the hosted browser by name, else Luminara. */
export function teammateForTool(toolName: string): string {
  const named = Object.prototype.hasOwnProperty.call(ENTRIES, toolName) ? ENTRIES[toolName].teammate : undefined;
  return named ?? (isBrowserTool(toolName) ? 'Auditor' : 'Luminara');
}

/** True when the tool has its own wording rather than the fallback. */
export function hasActionWording(toolName: string): boolean {
  return Object.prototype.hasOwnProperty.call(ENTRIES, toolName);
}

export function actionWording(toolName: string): ActionWording {
  const teammate = teammateForTool(toolName);
  if (hasActionWording(toolName)) return { label: ENTRIES[toolName].label, question: ENTRIES[toolName].question, teammate };
  const name = toolName.replace(/_/g, ' ').trim();
  return name
    ? { label: `run ${name}`, question: `Run “${name}” once?`, teammate }
    : { label: 'run a tool', question: 'Run a tool once?', teammate };
}
