/**
 * Which of the six action types (services/orbit/actionRules.ts) each MCP tool is (Track TM3).
 * One entry per tool in the catalogue; tests/mcpActionMap.test.ts fails when a tool has no entry,
 * so there is no silent default. A tool that fits two types takes the stricter one.
 *
 * Pure: no imports beyond types.
 */
import type { ActionType, RuleMode } from '../services/orbit/actionRules';

export const TOOL_ACTION_TYPES: Readonly<Record<string, ActionType>> = {
  // read: looks at stored or public data, changes nothing
  whoami: 'read',
  run_site_check: 'read',
  get_guide: 'read',
  list_industries: 'read',
  list_projects: 'read',
  get_project_context: 'read',
  get_project_history: 'read',
  compare_snapshots: 'read',
  get_project_outcomes: 'read',
  get_outcome_report: 'read',
  get_project_monitor: 'read',
  list_project_alerts: 'read',
  list_reports: 'read',
  get_report: 'read',
  dream_status: 'read',
  get_business_memory: 'read',
  list_enquiries: 'read',
  get_outcomes_funnel: 'read',
  classify_cms_remediation: 'read',
  memory_recall: 'read',
  memory_timeline: 'read',
  memory_vault_verify_leaf: 'read',
  ask_auditor: 'read',
  ask_fixer: 'read',
  ask_coach: 'read',
  browse_observe: 'read',
  // Reads a page; with save_recipe or repair it stores a recipe, which actionTypeForCall treats as publish.
  browser_extract_recipe: 'draft',
  crm_briefing_today: 'read',
  crm_leads_search: 'read',
  crm_contacts_search: 'read',
  crm_products_search: 'read',
  crm_bridge_connections_list: 'read',
  crm_bridge_pull_context: 'read',
  crm_bridge_sync_preview: 'read',
  crm_bridge_handoff_packet: 'read',
  search_connectors: 'read',
  get_connector: 'read',
  list_connectors: 'read',
  probe_connector: 'read',

  // draft: writes something that stays inside Luminara and is not live anywhere
  draft_fix: 'draft',
  create_project: 'draft',
  update_project_context: 'draft',
  save_report: 'draft',
  mark_project_action_done: 'draft',
  ack_project_alert: 'draft',
  ingest_enquiry: 'draft',
  propose_booking_slots: 'draft',
  create_dev_ticket_from_finding: 'draft',
  memory_remember: 'draft',
  memory_vault_snapshot: 'draft',
  crm_activate_workspace: 'draft',
  crm_intake_capture: 'draft',
  crm_quotes_draft: 'draft',

  // publish: changes something outside Luminara that other people can see, or grants access
  prepare_cms_mcp_call: 'publish',
  // Gives an outside agent a credential for a project; no type fits, so the stricter class.
  mint_habitat_token: 'publish',
  connect_connector: 'publish',

  // spend: uses paid research credits
  research_keywords: 'spend',
  get_domain_overview: 'spend',
  get_serp_results: 'spend',
  get_backlinks_overview: 'spend',
  get_visibility_snapshot: 'spend',
  get_pagespeed_summary: 'spend',
  browser_site_batch: 'spend',
  // Runs a hosted model on the owner's quota, so it is classed with spend.
  dream_consolidate: 'spend',

  // send: contacts someone, or acts on another site
  browse_act: 'send',
  browse_goal: 'send',
  decide_booking_signoff: 'send',
  // Can switch the email digest on, so it is send rather than draft (the stricter of the two).
  set_project_monitor: 'send',
  // Pushes a record to the owner's outside CRM. Luminara CRM holds its own approval gate (see OWN_APPROVAL_GATE).
  crm_bridge_push_record: 'send',
  call_connector_tool: 'send',

  // delete: removes or closes something
  memory_forget: 'delete',
  browse_close: 'delete',
  // Approving or rejecting a proposal changes what Luminara remembers, or discards it.
  review_dream_proposal: 'delete',
  disconnect_connector: 'delete',
};

/** The action type of a tool, or null when the tool has no entry (the test makes that impossible for real tools). */
export function actionTypeFor(toolName: string): ActionType | null {
  return Object.prototype.hasOwnProperty.call(TOOL_ACTION_TYPES, toolName) ? TOOL_ACTION_TYPES[toolName] : null;
}

/** The property names an input schema declares; empty when there is no schema. */
export function schemaKeys(inputSchema: { properties?: unknown } | undefined): string[] {
  const properties = inputSchema?.properties;
  return properties && typeof properties === 'object' ? Object.keys(properties) : [];
}

/** Tools whose type depends on their arguments, with the strictest type a call can have. */
const ARGUMENT_DEPENDENT: Readonly<Record<string, ActionType>> = { browser_extract_recipe: 'publish' };

/** The strictest type a tool can have: what its arguments could make it, else its own type, else publish. */
function strictestType(toolName: string): ActionType {
  return Object.prototype.hasOwnProperty.call(ARGUMENT_DEPENDENT, toolName) ? ARGUMENT_DEPENDENT[toolName] : (actionTypeFor(toolName) ?? 'publish');
}

/**
 * The action type of one call. Usually the tool's own type. browser_extract_recipe reads a page
 * (draft), but when its arguments ask to save or repair a recipe it stores something that later
 * runs are built on, so that call is publish. So is a call with any argument outside the tool's
 * declared schema (`declaredKeys`).
 */
export function actionTypeForCall(
  toolName: string,
  args: Record<string, unknown>,
  declaredKeys: readonly string[] | null = null,
): ActionType | null {
  const base = actionTypeFor(toolName);
  if (toolName === 'browser_extract_recipe') {
    if (Boolean(args.save_recipe) || Boolean(args.repair)) return strictestType(toolName);
    // An argument the tool does not declare might be honoured as an alias for save or repair, so it is never classed lighter.
    if (declaredKeys && Object.keys(args).some((key) => !declaredKeys.includes(key))) return strictestType(toolName);
  }
  return base;
}

/**
 * The action type of a stored approval request, for the label a client shows. Uses the stored
 * arguments when they parse. When they do not, a tool whose type depends on its arguments gets
 * the strictest type it can have. A name with no map entry is publish. It changes no decision.
 */
export function actionTypeForRequest(
  toolName: string,
  argsJson: string,
  declaredKeys: readonly string[] | null = null,
): ActionType {
  let args: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(argsJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
  } catch {
    args = null;
  }
  if (args) return actionTypeForCall(toolName, args, declaredKeys) ?? 'publish';
  return strictestType(toolName);
}

/**
 * Tools whose action already waits at an outside approval gate of its own. A rule can Block them
 * but never adds a second Ask, so one action is not approved twice (the double-approval deadlock
 * CRM_BRIDGE_TOOL_GOVERNANCE warns about). Add a tool here only when that gate is enforced
 * outside Luminara Suite.
 */
export const OWN_APPROVAL_GATE: ReadonlySet<string> = new Set(['crm_bridge_push_record']);

/**
 * The mode to enforce for a call, given the stored rule. Block always applies. Ask is not applied
 * twice: for a tool with its own approval gate it becomes Allow, and for spend it becomes Allow
 * because the account's budget (its ceiling, and the approve-once resume request when it is
 * reached) is what asks.
 */
export function enforcedMode(toolName: string, type: ActionType, mode: RuleMode): RuleMode {
  if (mode !== 'ask') return mode;
  if (type === 'spend' || OWN_APPROVAL_GATE.has(toolName)) return 'allow';
  return mode;
}
