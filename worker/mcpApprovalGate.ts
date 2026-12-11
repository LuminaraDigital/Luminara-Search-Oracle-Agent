/**
 * The approval gate of one MCP tool call (specs/0010 and its TM3 addendum): which project a rule
 * applies to, the governance decision, the approval look-up, the audit entries and the answer that
 * asks the owner. callTool runs it after the scope, plan and tenant gates and before the daily
 * caps, and spends the approval last, just before the handler, so a call refused by any later
 * check leaves its approval for the retry.
 */
import type { McpCreditClass } from '../services/projects/types';
import type { ActionType, RuleMode } from '../services/orbit/actionRules';
import { auditOrgIdFor, recordAuditLogBestEffort } from './auditLog';
import { settleBudgetReservation } from './budgets';
import { webappOrigin } from './agentReportService';
import { redactSensitive } from './logRedaction';
import { actionTypeForCall, enforcedMode } from './mcpActionMap';
import { approvalSentence, buildApprovalCard } from './mcpApprovalCard';
import {
  consumeApprovedRequest,
  createActionRequest,
  decideToolCall,
  governanceFor,
  hasApprovedRequest,
  type PolicyDecision,
} from './mcpGovernance';
import type { McpToolContext, McpToolResult } from './mcpServer';
import { ruleModeForCall, rulesEnabled } from './projectActionRules';
import { findProjectByDomain, getProject } from './projectService';
import { notifyApprovalCreated } from './telegramApprovalPush';

export type GateInput = {
  ctx: McpToolContext;
  name: string;
  /** Undefined for a name that is not in the catalogue. */
  tool: { inputSchema: Record<string, unknown> } | undefined;
  /** The call's arguments after trimming and habitat scoping: the same copy the handler gets. */
  args: Record<string, unknown>;
  projectId: string | null;
  dataAccountId: string;
  subscriptionActive: boolean;
  creditClass: McpCreditClass;
};

type GateOutcome =
  | { kind: 'respond'; result: McpToolResult }
  | {
      kind: 'run';
      /**
       * Spends the approval this call relies on (a no-op when it relies on none). Returns null when
       * the call may run, or the approval answer when another call spent it first. The budget
       * reservation is given back if the approval is lost or cannot be spent.
       */
      spendApproval: (reservationId: string | null) => Promise<McpToolResult | null>;
    };

/** Security log rows keep the tool name and outcome. Call inputs stay out of the chain. */
export function mcpToolAuditDetails(tool: string, decision: string, reason?: string): Record<string, unknown> {
  const details: Record<string, unknown> = { tool, decision };
  if (reason) details.reason = reason;
  return redactSensitive(details) as Record<string, unknown>;
}

/**
 * Trims the strings every later step reads as an id: projectId, reportId and domain. One copy is
 * used for the tenant gate, the rule lookup, the approval hash, the stored request and the handler,
 * so a padded id (" id", "id\n", a tab) cannot reach a project the rule lookup did not see.
 */
export function normalizeCallArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...args };
  for (const key of ['projectId', 'reportId', 'domain']) {
    const value = out[key];
    if (typeof value === 'string') out[key] = value.trim();
  }
  return out;
}

/**
 * The project a rule applies to: the call's projectId when it is one of this account's projects,
 * else the project that owns the domain it names. Null when neither (the call is account-wide).
 * One project read. Throws when the lookup itself fails.
 */
async function resolveRuleProject(
  ctx: McpToolContext,
  dataAccountId: string,
  args: Record<string, unknown>,
  projectId: string | null,
): Promise<{ id: string; domain: string | null } | null> {
  const project = projectId
    ? await getProject(ctx.env, dataAccountId, projectId)
    : typeof args.domain === 'string' && args.domain
      ? await findProjectByDomain(ctx.env, dataAccountId, args.domain)
      : null;
  return project ? { id: project.id, domain: project.domain ?? null } : null;
}

function unavailable(): McpToolResult {
  return {
    text: 'Approval rules could not be checked. Try again.',
    structuredContent: { code: 'rules_unavailable', retryable: true },
    isError: true,
  };
}

function ruleBlockedAnswer(actionType: ActionType | null): McpToolResult {
  // Says what was refused and who can change it; never what the rule store holds.
  return {
    text: `Blocked: this project's rules do not allow ${actionType ?? 'this kind of'} actions. The account owner can change that in Luminara's Inbox.`,
    structuredContent: { code: 'GOVERNANCE_BLOCKED', reason: 'rule_blocked' },
    isError: true,
  };
}

/** The answer that asks the owner; with rules on it also carries the Approval card. */
async function approvalAnswer(
  input: GateInput,
  actionType: ActionType | null,
  cardDomain: string | null,
): Promise<McpToolResult> {
  const { ctx, name, args, projectId, dataAccountId } = input;
  const req = await createActionRequest(ctx.env, { userId: dataAccountId, toolName: name, projectId, args });
  // A repeated call reuses the pending request and pushes nothing new.
  if (!req.existing) notifyApprovalCreated(ctx.env, { requestId: req.id, accountId: dataAccountId, toolName: name });
  const approvalUrl = `${webappOrigin(ctx.env)}/?mcp_approval=${req.id}`;
  // A repeated call reuses the pending request, so the time left can be well under the full window.
  const minutesLeft = Math.max(1, Math.ceil((req.expiresAt - Date.now()) / 60000));
  const window = `The link works for ${minutesLeft} more ${minutesLeft === 1 ? 'minute' : 'minutes'}, for the signed-in account owner only. After approving, ask for the same action again with the same details.`;
  const structured = { requiresApproval: true, actionRequestId: req.id, approvalUrl, expiresAt: req.expiresAt };
  const card = actionType
    ? buildApprovalCard({
        requestId: req.id,
        toolName: name,
        actionType,
        domain: cardDomain,
        destructive: governanceFor(name).risk === 'destructive',
        paid: input.creditClass === 'paid',
        expiresAt: req.expiresAt,
        now: Date.now(),
      })
    : null;
  if (card) {
    return { text: [approvalSentence(card, approvalUrl), window].join('\n'), structuredContent: { ...structured, card } };
  }
  return {
    text: [`Luminara needs the account owner's approval before running ${name}.`, `Approve or deny: ${approvalUrl}`, window].join('\n'),
    structuredContent: structured,
  };
}

export async function evaluateGate(input: GateInput): Promise<GateOutcome> {
  const { ctx, name, tool, args, projectId, dataAccountId } = input;

  // Rules off: no rule is read. On: the rule for this tool's action type can only tighten the
  // decision, and if the rules cannot be read the call is refused (retryable) with nothing run
  // and no approval request made.
  let ruleMode: RuleMode | null = null;
  let actionType: ActionType | null = null;
  let cardDomain: string | null = null;
  if (tool && rulesEnabled(ctx.env)) {
    const declared = Object.keys((tool.inputSchema.properties ?? {}) as Record<string, unknown>);
    // Every catalogue tool has a map entry (tests/mcpActionMap.test.ts); a name without one asks as publish.
    actionType = actionTypeForCall(name, args, declared) ?? 'publish';
    let stored: RuleMode | null;
    try {
      const project = await resolveRuleProject(ctx, dataAccountId, args, projectId);
      cardDomain = projectId ? (project?.domain ?? null) : null;
      stored = await ruleModeForCall(ctx.env, project?.id ?? null, actionType, dataAccountId);
    } catch {
      stored = null;
    }
    if (stored === null) return { kind: 'respond', result: unavailable() };
    ruleMode = enforcedMode(name, actionType, stored);
  }

  const policy = { subscriptionActive: input.subscriptionActive, creditClass: input.creditClass, identityPlan: ctx.planId };
  let decision: PolicyDecision = decideToolCall(name, policy, false, ruleMode);
  // The approval is looked for here and spent in spendApproval, so a call refused by a later
  // check does not use it up. This holds with ORBIT_RULES off too.
  let relies = false;
  if (decision.action === 'require_approval' && (await hasApprovedRequest(ctx.env, dataAccountId, name, projectId, args))) {
    decision = decideToolCall(name, policy, true, ruleMode);
    relies = decision.action === 'allow';
  }

  const audit = (d: PolicyDecision) =>
    recordAuditLogBestEffort(ctx.env, {
      org_id: auditOrgIdFor(ctx.accountId),
      actor_id: ctx.user.id,
      action: `mcp_tool_${d.action}`,
      target_id: name,
      details: mcpToolAuditDetails(name, d.action, d.action === 'allow' ? undefined : d.reason),
    });
  // A call that relies on an approval is logged as allowed only once the approval is really spent.
  if (!relies) await audit(decision);

  if (decision.action === 'block') {
    if (decision.reason === 'rule_blocked') return { kind: 'respond', result: ruleBlockedAnswer(actionType) };
    return {
      kind: 'respond',
      result: {
        text: `Tool blocked by governance policy: ${decision.reason}`,
        structuredContent: { code: 'GOVERNANCE_BLOCKED', reason: decision.reason },
        isError: true,
      },
    };
  }
  if (decision.action === 'require_approval') {
    return { kind: 'respond', result: await approvalAnswer(input, actionType, cardDomain) };
  }

  const allowed = decision;
  return {
    kind: 'run',
    spendApproval: async (reservationId) => {
      if (!relies) return null;
      const giveBack = () => settleBudgetReservation(ctx.env, reservationId, 0).catch(() => undefined);
      let spent: boolean;
      try {
        spent = await consumeApprovedRequest(ctx.env, dataAccountId, name, projectId, args);
      } catch (err) {
        await giveBack();
        throw err;
      }
      if (!spent) {
        await giveBack();
        await audit({ action: 'require_approval', reason: 'approval_already_used' });
        return approvalAnswer(input, actionType, cardDomain);
      }
      await audit(allowed);
      return null;
    },
  };
}
