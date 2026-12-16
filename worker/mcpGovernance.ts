/**
 * MCP Tool Access Governance (spec 0010).
 *
 * Layers a risk-classified tool catalog, a deterministic per-tool policy
 * decision, and a D1-backed action-request approval flow over the existing
 * worker/mcpServer.ts tools/call path. Every decision is recorded through
 * runProvenance / auditLog. Audit details are the tool name and the outcome,
 * not the call inputs.
 */
import { resolveAccountId, type UserStoreEnv } from './userStore';
import { redactSensitive } from './logRedaction';
import { sha256Hex } from './workerUtils';
import type { RuleMode } from '../services/orbit/actionRules';

export type ToolRisk = 'read' | 'write' | 'destructive';
export type ToolStatus = 'active' | 'quarantined';

export type ToolGovernanceEntry = { risk: ToolRisk; status: ToolStatus };

/**
 * Risk classification for every tool exposed by mcpServer
 * (built-in MCP tools plus PAID_TOOL_CATALOGUE and BROWSER_ACTION_CATALOGUE).
 */
export const TOOL_GOVERNANCE: Record<string, ToolGovernanceEntry> = {
  // Built-in MCP tools
  whoami: { risk: 'read', status: 'active' },
  run_site_check: { risk: 'read', status: 'active' },
  get_guide: { risk: 'read', status: 'active' },
  list_industries: { risk: 'read', status: 'active' },
  list_projects: { risk: 'read', status: 'active' },
  create_project: { risk: 'write', status: 'active' },
  get_project_context: { risk: 'read', status: 'active' },
  get_project_history: { risk: 'read', status: 'active' },
  compare_snapshots: { risk: 'read', status: 'active' },
  get_project_outcomes: { risk: 'read', status: 'active' },
  get_outcome_report: { risk: 'read', status: 'active' },
  mark_project_action_done: { risk: 'write', status: 'active' },
  get_project_monitor: { risk: 'read', status: 'active' },
  set_project_monitor: { risk: 'write', status: 'active' },
  list_project_alerts: { risk: 'read', status: 'active' },
  ack_project_alert: { risk: 'write', status: 'active' },
  update_project_context: { risk: 'write', status: 'active' },
  list_reports: { risk: 'read', status: 'active' },
  get_report: { risk: 'read', status: 'active' },
  save_report: { risk: 'write', status: 'active' },
  // Paid research catalogue
  research_keywords: { risk: 'write', status: 'active' },
  get_domain_overview: { risk: 'read', status: 'active' },
  get_serp_results: { risk: 'read', status: 'active' },
  get_backlinks_overview: { risk: 'read', status: 'active' },
  get_visibility_snapshot: { risk: 'read', status: 'active' },
  get_pagespeed_summary: { risk: 'read', status: 'active' },
  // Browser action catalogue
  browse_observe: { risk: 'read', status: 'active' },
  browse_act: { risk: 'destructive', status: 'active' },
  browse_goal: { risk: 'destructive', status: 'active' },
  browse_close: { risk: 'destructive', status: 'active' },
  browser_extract_recipe: { risk: 'read', status: 'active' },
  browser_site_batch: { risk: 'read', status: 'active' },
  // Dreaming memory catalogue
  dream_status: { risk: 'read', status: 'active' },
  get_business_memory: { risk: 'read', status: 'active' },
  dream_consolidate: { risk: 'write', status: 'active' },
  review_dream_proposal: { risk: 'destructive', status: 'active' },
  // Conversion spine & CMS MCP bridge catalogue (0042)
  list_enquiries: { risk: 'read', status: 'active' },
  ingest_enquiry: { risk: 'write', status: 'active' },
  propose_booking_slots: { risk: 'write', status: 'active' },
  decide_booking_signoff: { risk: 'destructive', status: 'active' },
  get_outcomes_funnel: { risk: 'read', status: 'active' },
  classify_cms_remediation: { risk: 'read', status: 'active' },
  prepare_cms_mcp_call: { risk: 'destructive', status: 'active' },
  create_dev_ticket_from_finding: { risk: 'write', status: 'active' },
  mint_habitat_token: { risk: 'write', status: 'active' },
  draft_fix: { risk: 'read', status: 'active' },
  // Named agents (spec 0031): each reads stored rows for one project
  ask_auditor: { risk: 'read', status: 'active' },
  ask_fixer: { risk: 'read', status: 'active' },
  ask_coach: { risk: 'read', status: 'active' },
  // Unified Agentic Memory, Temporal Graph, and Anamnesis Vault catalogue (0059)
  memory_remember: { risk: 'write', status: 'active' },
  memory_recall: { risk: 'read', status: 'active' },
  memory_forget: { risk: 'write', status: 'active' },
  memory_timeline: { risk: 'read', status: 'active' },
  memory_vault_snapshot: { risk: 'write', status: 'active' },
  memory_vault_verify_leaf: { risk: 'read', status: 'active' },
  // Connector Fabric (0059 + 0088)
  search_connectors: { risk: 'read', status: 'active' },
  get_connector: { risk: 'read', status: 'active' },
  list_connectors: { risk: 'read', status: 'active' },
  probe_connector: { risk: 'read', status: 'active' },
  connect_connector: { risk: 'destructive', status: 'active' },
  call_connector_tool: { risk: 'destructive', status: 'active' },
  disconnect_connector: { risk: 'destructive', status: 'active' },
};

/**
 * Governance entries for dark-launched CRM middle-layer tools (0060).
 * Kept separate from TOOL_GOVERNANCE while CRM_BRIDGE_ENABLED defaults off so the public
 * public directory catalogue remains unchanged until launch.
 */
export const CRM_BRIDGE_TOOL_GOVERNANCE: Record<string, ToolGovernanceEntry> = {
  crm_activate_workspace: { risk: 'write', status: 'active' },
  crm_briefing_today: { risk: 'read', status: 'active' },
  crm_intake_capture: { risk: 'write', status: 'active' },
  crm_leads_search: { risk: 'read', status: 'active' },
  crm_contacts_search: { risk: 'read', status: 'active' },
  crm_products_search: { risk: 'read', status: 'active' },
  crm_quotes_draft: { risk: 'write', status: 'active' },
  crm_bridge_connections_list: { risk: 'read', status: 'active' },
  crm_bridge_pull_context: { risk: 'read', status: 'active' },
  crm_bridge_sync_preview: { risk: 'read', status: 'active' },
  // CRM ActionExecutor enforces APPROVAL_ALWAYS + Ledger + Passkey as the single canonical gate
  // (avoids a double-approval deadlock across Suite and CRM).
  crm_bridge_push_record: { risk: 'write', status: 'active' },
  crm_bridge_handoff_packet: { risk: 'read', status: 'active' },
};

/** What approving does, shown to the owner. Fixed text: never built from a caller's arguments. */
const APPROVAL_CONSEQUENCES: Record<string, string> = {
  browse_act: "Luminara's hosted browser will perform an interactive action on the active page.",
  browse_goal: "Luminara's hosted browser will carry out a multi-step goal on the site named below.",
  browse_close: 'The hosted browser session named below will be closed.',
  review_dream_proposal: 'The pending Luminara Dreaming memory proposal named below will be approved or rejected.',
  decide_booking_signoff: 'The proposed appointment named below will be approved or declined.',
  prepare_cms_mcp_call: "A change to your website's CMS will be prepared from the details below.",
  mint_habitat_token: 'A short-lived access token will be created that lets an outside agent work on one of your projects until it expires.',
  set_project_monitor: "Your project's scheduled checks will be switched on or off, and its email digest turned on or off, with the cadence the agent chose.",
  memory_forget: 'One saved memory will be removed from what Luminara remembers about your business.',
  crm_bridge_push_record: 'An approved CRM record and verified receipt note will be pushed to your connected external CRM.',
  social_publish: 'The approved post will be sent to Buffer, or copied for you to open on X if Buffer is not connected. Nothing is sent as a reply or a direct message.',
  social_voice: 'This voice profile will be saved for Luminara Social and used on later drafts.',
  connect_connector: 'An external remote connector will be registered on your account with read-only tools enabled by default. No secret is passed through chat.',
  call_connector_tool: 'One allowlisted tool on your connected external connector will be executed with the arguments shown below.',
  disconnect_connector: 'The installed external connector and its encrypted credential will be removed from your account.',
};

export function approvalConsequence(toolName: string): string {
  return APPROVAL_CONSEQUENCES[toolName] ?? 'The agent will run this action once, with the details below.';
}

/** Unknown tools default to write/active and are still logged. */
export function governanceFor(toolName: string): ToolGovernanceEntry {
  return TOOL_GOVERNANCE[toolName] ?? CRM_BRIDGE_TOOL_GOVERNANCE[toolName] ?? { risk: 'write', status: 'active' };
}

export type PolicyDecision =
  | { action: 'allow' }
  | { action: 'block'; reason: string }
  | { action: 'require_approval'; reason: string };

export type PolicyContext = {
  subscriptionActive: boolean;
  creditClass: string;
  identityPlan: string;
};

/**
 * Deterministic policy, evaluated in order:
 * 1. quarantined tool -> block
 * 2. destructive risk + no approved request -> require_approval
 * 3. write risk on a credit-spending tool without active subscription -> block
 *    (free-credit writes such as create_project and save_report are open to every plan)
 * 4. otherwise allow
 *
 * `ruleMode` (Track TM3, ORBIT_RULES) is the project's rule for this tool's action type. Left out
 * or null it changes nothing, so the flag off gives exactly the decisions above. When given, the
 * result is the stricter of the decision above and the rule: Block refuses the call, Ask needs an
 * approved request (the same one-call approval a destructive tool uses), Allow changes nothing.
 * A rule never turns a block or an approval requirement into an allow.
 */
export function decideToolCall(
  toolName: string,
  ctx: PolicyContext,
  approved = false,
  ruleMode: RuleMode | null = null,
): PolicyDecision {
  const base = baseDecision(toolName, ctx, approved);
  if (ruleMode === null || base.action === 'block') return base;
  if (ruleMode === 'block') return { action: 'block', reason: 'rule_blocked' };
  if (ruleMode === 'ask' && base.action === 'allow' && !approved) {
    return { action: 'require_approval', reason: 'rule_requires_approval' };
  }
  return base;
}

function baseDecision(toolName: string, ctx: PolicyContext, approved: boolean): PolicyDecision {
  const gov = governanceFor(toolName);
  if (gov.status === 'quarantined') {
    return { action: 'block', reason: 'tool_quarantined' };
  }
  if (gov.risk === 'destructive' && !approved) {
    return { action: 'require_approval', reason: 'destructive_requires_approval' };
  }
  if (gov.risk === 'write' && ctx.creditClass !== 'free' && !ctx.subscriptionActive) {
    return { action: 'block', reason: 'subscription_required' };
  }
  return { action: 'allow' };
}

// ---------------------------------------------------------------------------
// D1-backed action request approval flow
// ---------------------------------------------------------------------------

export type ActionRequestStatus = 'pending' | 'approved' | 'denied' | 'consumed';

export type ActionRequestKind = 'tool' | 'budget_override' | 'publish';

export type ActionRequestRow = {
  id: string;
  user_id: string;
  project_id: string | null;
  tool_name: string;
  args_json: string;
  status: ActionRequestStatus;
  kind: ActionRequestKind;
  decided_by: string | null;
  decided_at: number | null;
  expires_at: number;
  created_at: number;
};

const APPROVAL_TTL_MS = 30 * 60 * 1000;

/** Every column except args_hash, which never leaves the worker. */
const ROW_COLUMNS =
  'id, user_id, project_id, tool_name, args_json, status, kind, decided_by, decided_at, expires_at, created_at';

/** Deeper than this and redaction has already cut the stored copy, so the request can only be denied. */
const MAX_HASHED_DEPTH = 32;

/** JSON with object keys sorted at every level, so key order never changes the result. Null when nested too deep. */
function canonicalJson(value: unknown, depth = 0): string | null {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (depth >= MAX_HASHED_DEPTH) return null;
  const parts: string[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      const part = canonicalJson(item, depth + 1);
      if (part === null) return null;
      parts.push(part);
    }
    return `[${parts.join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record).sort()) {
    if (record[key] === undefined) continue;
    const part = canonicalJson(record[key], depth + 1);
    if (part === null) return null;
    parts.push(`${JSON.stringify(key)}:${part}`);
  }
  return `{${parts.join(',')}}`;
}

/**
 * SHA-256 of the arguments as the caller sent them, before redaction. args_json is the
 * redacted copy the owner reads; two calls that differ only in a redacted value share
 * that text, so the hash is what ties an approval to one exact call.
 * Null when the arguments are nested too deep to hash: such a call can never be approved.
 */
export async function hashToolArgs(args: Record<string, unknown> | undefined): Promise<string | null> {
  const canonical = canonicalJson(args || {});
  return canonical === null ? null : sha256Hex(`luminara-mcp-args:${canonical}`);
}

/**
 * Create an action request for a destructive tool call. Dedupe: one pending
 * request per (user_id, tool_name, project_id, exact args); a second create returns
 * the existing id.
 */
export async function createActionRequest(
  env: UserStoreEnv,
  params: {
    userId: string;
    toolName: string;
    projectId?: string | null;
    args?: Record<string, unknown>;
  },
): Promise<{ id: string; existing: boolean; expiresAt: number }> {
  const now = Date.now();
  if (!env.DB) return { id: crypto.randomUUID(), existing: false, expiresAt: now + APPROVAL_TTL_MS };
  const projectId = params.projectId ?? null;
  // Redacted for display only. The hash of the real arguments decides what counts as the same call.
  const argsJson = JSON.stringify(redactSensitive(params.args || {}));
  const argsHash = await hashToolArgs(params.args);

  // An expired pending row can no longer be approved, so it is not reused.
  // Arguments too deep to hash have no hash to compare; those rows can only be denied,
  // so reusing one by its redacted text hands nobody an approval.
  const existing = await env.DB.prepare(
    `SELECT id, expires_at FROM mcp_action_requests
     WHERE user_id = ? AND tool_name = ? AND status = 'pending' AND kind = 'tool' AND expires_at > ?
       AND (project_id IS ? OR project_id = ?)
       AND (args_hash = ? OR (? IS NULL AND args_hash IS NULL AND args_json = ?))
     ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(params.userId, params.toolName, now, projectId, projectId, argsHash, argsHash, argsJson)
    .first<{ id: string; expires_at: number }>();
  if (existing?.id) return { id: existing.id, existing: true, expiresAt: existing.expires_at };

  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO mcp_action_requests
     (id, user_id, project_id, tool_name, args_json, args_hash, status, expires_at, created_at, kind)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, 'tool')`,
  )
    .bind(id, params.userId, projectId, params.toolName, argsJson, argsHash, now + APPROVAL_TTL_MS, now)
    .run();
  return { id, existing: false, expiresAt: now + APPROVAL_TTL_MS };
}

/** List a user's action requests, newest first. */
export async function listActionRequests(
  env: UserStoreEnv,
  userId: string,
  limit = 50,
): Promise<ActionRequestRow[]> {
  if (!env.DB) return [];
  const result = await env.DB.prepare(
    `SELECT ${ROW_COLUMNS} FROM mcp_action_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`,
  )
    .bind(userId, Math.min(Math.max(1, limit), 200))
    .all();
  return (result.results ?? []) as unknown as ActionRequestRow[];
}

/** One tool request, only for the account that owns it. A missing row and another account's row look the same. */
export async function getOwnedToolRequest(
  env: UserStoreEnv,
  id: string,
  accountId: string,
): Promise<ActionRequestRow | null> {
  if (!env.DB || !id) return null;
  const row = await env.DB.prepare(
    `SELECT ${ROW_COLUMNS} FROM mcp_action_requests WHERE id = ? AND user_id = ? AND kind = 'tool' LIMIT 1`,
  )
    .bind(id, accountId)
    .first();
  return (row as ActionRequestRow | null) ?? null;
}

async function decide(
  env: UserStoreEnv,
  id: string,
  adminId: string,
  status: 'approved' | 'denied',
  ownerAccountId?: string,
): Promise<boolean> {
  if (!env.DB) return false;
  const ownerId = ownerAccountId ?? (await resolveAccountId(env, adminId));
  const now = Date.now();
  // An expired request can still be denied, never approved. Scoped to user_id so cross-account updates fail.
  const result = await env.DB.prepare(
    `UPDATE mcp_action_requests
     SET status = ?, decided_by = ?, decided_at = ?
     WHERE id = ? AND user_id = ? AND status = 'pending' AND kind <> 'publish' AND (? = 'denied' OR expires_at > ?)`,
  )
    .bind(status, adminId, now, id, ownerId, status, now)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export function approveActionRequest(
  env: UserStoreEnv,
  id: string,
  adminId: string,
  ownerAccountId?: string,
): Promise<boolean> {
  return decide(env, id, adminId, 'approved', ownerAccountId);
}

export function denyActionRequest(
  env: UserStoreEnv,
  id: string,
  adminId: string,
  ownerAccountId?: string,
): Promise<boolean> {
  return decide(env, id, adminId, 'denied', ownerAccountId);
}

/**
 * Consumes one approved, unexpired request for this tool+project whose args_hash
 * matches the hash of `args`. True only when this call flipped it to 'consumed', so an
 * approval authorizes exactly one call with exactly the args it was requested with,
 * including values the stored display copy redacts. Expired approvals never authorize.
 *
 * A row with no hash (created before migration 0049, or with args too deep to hash)
 * is never consumed: `args_hash = ?` is not true for NULL. Tool approvals last
 * 30 minutes, so an older approval is refused and the caller asks again.
 */
export async function consumeApprovedRequest(
  env: UserStoreEnv,
  userId: string,
  toolName: string,
  projectId?: string | null,
  args?: Record<string, unknown>,
): Promise<boolean> {
  if (!env.DB) return false;
  const pid = projectId ?? null;
  const argsHash = await hashToolArgs(args);
  if (!argsHash) return false;
  const result = await env.DB.prepare(
    `UPDATE mcp_action_requests SET status = 'consumed'
     WHERE status = 'approved' AND id = (
       SELECT id FROM mcp_action_requests
       WHERE user_id = ? AND tool_name = ? AND status = 'approved' AND kind = 'tool' AND expires_at > ?
         AND (project_id IS ? OR project_id = ?) AND args_hash = ?
       ORDER BY created_at LIMIT 1
     )`,
  )
    .bind(userId, toolName, Date.now(), pid, pid, argsHash)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/**
 * True when an approved, unexpired request exists for exactly this call, without spending it.
 * The caller checks its other gates first and spends the approval last (consumeApprovedRequest),
 * so a call refused by a later gate leaves the approval for the retry.
 */
export async function hasApprovedRequest(
  env: UserStoreEnv,
  userId: string,
  toolName: string,
  projectId?: string | null,
  args?: Record<string, unknown>,
): Promise<boolean> {
  if (!env.DB) return false;
  const pid = projectId ?? null;
  const argsHash = await hashToolArgs(args);
  if (!argsHash) return false;
  const row = await env.DB.prepare(
    `SELECT id FROM mcp_action_requests
     WHERE user_id = ? AND tool_name = ? AND status = 'approved' AND kind = 'tool' AND expires_at > ?
       AND (project_id IS ? OR project_id = ?) AND args_hash = ?
     LIMIT 1`,
  )
    .bind(userId, toolName, Date.now(), pid, pid, argsHash)
    .first<{ id: string }>();
  return !!row?.id;
}

// ---------------------------------------------------------------------------
// Publish approvals (Track MK-3). Same table, kind = 'publish'.
//
// A publish approval is decided only by the web / Mini App routes in worker/publishRoutes.ts, which
// run behind session auth. The generic decide() above refuses kind = 'publish', and the tool
// approval routes read kind = 'tool' only, so no MCP or API-key path can approve one.
// ---------------------------------------------------------------------------

export type PublishApprovalArgs = {
  assetId: string;
  /** SHA-256 of the exact body text the owner reviewed. Any edit changes it and voids the approval. */
  bodyHash: string;
  target: string;
  connectionId: string;
  /** Epoch milliseconds, or null for "hand over as a draft now". */
  scheduledFor: number | null;
};

export function publishToolName(target: string): string {
  return `publish:${target}`;
}

export async function createPublishRequest(
  env: UserStoreEnv,
  params: { accountId: string; projectId: string; args: PublishApprovalArgs },
): Promise<{ id: string; existing: boolean; expiresAt: number } | null> {
  if (!env.DB) return null;
  const now = Date.now();
  const argsHash = await hashToolArgs(params.args);
  if (!argsHash) return null;
  const toolName = publishToolName(params.args.target);
  const existing = await env.DB.prepare(
    `SELECT id, expires_at FROM mcp_action_requests
     WHERE user_id = ? AND tool_name = ? AND status = 'pending' AND kind = 'publish' AND expires_at > ?
       AND project_id = ? AND args_hash = ?
     ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(params.accountId, toolName, now, params.projectId, argsHash)
    .first<{ id: string; expires_at: number }>();
  if (existing?.id) return { id: existing.id, existing: true, expiresAt: existing.expires_at };
  const id = crypto.randomUUID();
  // Ids, a hash, a target and a time: nothing here is secret, so the display copy is the real copy.
  await env.DB.prepare(
    `INSERT INTO mcp_action_requests
     (id, user_id, project_id, tool_name, args_json, args_hash, status, expires_at, created_at, kind)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, 'publish')`,
  )
    .bind(id, params.accountId, params.projectId, toolName, JSON.stringify(params.args), argsHash, now + APPROVAL_TTL_MS, now)
    .run();
  return { id, existing: false, expiresAt: now + APPROVAL_TTL_MS };
}

/** One publish request, only for the account that owns it. */
export async function getOwnedPublishRequest(
  env: UserStoreEnv,
  id: string,
  accountId: string,
): Promise<ActionRequestRow | null> {
  if (!env.DB || !id) return null;
  const row = await env.DB.prepare(
    `SELECT ${ROW_COLUMNS} FROM mcp_action_requests WHERE id = ? AND user_id = ? AND kind = 'publish' LIMIT 1`,
  )
    .bind(id, accountId)
    .first();
  return (row as ActionRequestRow | null) ?? null;
}

/**
 * Decides a pending publish request. The caller has already checked the approver. An expired request
 * can still be denied, never approved.
 */
export async function decidePublishRequest(
  env: UserStoreEnv,
  id: string,
  accountId: string,
  deciderUserId: string,
  status: 'approved' | 'denied',
): Promise<boolean> {
  if (!env.DB) return false;
  const now = Date.now();
  const result = await env.DB.prepare(
    `UPDATE mcp_action_requests SET status = ?, decided_by = ?, decided_at = ?
     WHERE id = ? AND user_id = ? AND kind = 'publish' AND status = 'pending' AND (? = 'denied' OR expires_at > ?)`,
  )
    .bind(status, deciderUserId, now, id, accountId, status, now)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/**
 * Spends one approved, unexpired publish approval whose hash matches `args` exactly, and returns its id.
 * Null when there is none: wrong body, other target or connection, already spent, expired or never approved.
 * The flip to 'consumed' is guarded by status, so two racing calls cannot both win.
 */
export async function consumePublishApproval(
  env: UserStoreEnv,
  accountId: string,
  projectId: string,
  args: PublishApprovalArgs,
  requestId?: string,
): Promise<string | null> {
  if (!env.DB) return null;
  const argsHash = await hashToolArgs(args);
  if (!argsHash) return null;
  const now = Date.now();
  const row = await env.DB.prepare(
    `SELECT id FROM mcp_action_requests
     WHERE user_id = ? AND tool_name = ? AND status = 'approved' AND kind = 'publish' AND expires_at > ?
       AND project_id = ? AND args_hash = ? AND (? IS NULL OR id = ?)
     ORDER BY created_at LIMIT 1`,
  )
    .bind(accountId, publishToolName(args.target), now, projectId, argsHash, requestId ?? null, requestId ?? null)
    .first<{ id: string }>();
  if (!row?.id) return null;
  const result = await env.DB.prepare(
    `UPDATE mcp_action_requests SET status = 'consumed' WHERE id = ? AND status = 'approved'`,
  )
    .bind(row.id)
    .run();
  return (result.meta?.changes ?? 0) > 0 ? row.id : null;
}
