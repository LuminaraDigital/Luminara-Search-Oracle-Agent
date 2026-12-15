# Spec 0010: MCP Tool Access Governance

Source pattern: paperclip `doc/MCP-ACCESS-GOVERNANCE.md` mental model, scoped down to what Luminara's hosted worker needs. Brand: Luminara only.

## Objective
Layer governance over the existing `worker/mcpServer.ts` tools/call path: risk-classified tool catalog, per-tool policy decision (allow / block / require_approval), a D1-backed action-request approval flow, and a call-event audit entry per decision.

## Requirements
1. `worker/mcpGovernance.ts` exporting:
   - `type ToolRisk = 'read' | 'write' | 'destructive'`
   - `type ToolStatus = 'active' | 'quarantined'`
   - `TOOL_GOVERNANCE: Record<string, { risk: ToolRisk; status: ToolStatus }>` covering every tool name exposed by mcpServer (read the union of PAID_TOOL_CATALOGUE, BROWSER_ACTION_CATALOGUE and any MCP-only tools; default unknown tools to `{ risk: 'write', status: 'active' }` via a helper `governanceFor(toolName)`).
   - `type PolicyDecision = { action: 'allow' } | { action: 'block'; reason: string } | { action: 'require_approval'; reason: string }`
   - `decideToolCall(toolName, ctx: { subscriptionActive: boolean; creditClass: string; identityPlan: string }): PolicyDecision` with deterministic rules:
     - quarantined tool -> block with reason `tool_quarantined`
     - destructive risk -> require_approval unless the caller has an approved, unexpired action request for that tool+project
     - write risk on a credit-spending (non-free) tool without active subscription -> block `subscription_required`; free-credit writes are open to every plan since 2026-10-30 (read this rule; paid tools already gate on subscription so reuse `getActiveSubscription` semantics)
     - otherwise allow
2. Approval flow: D1 migration `migrations/0011_mcp_action_requests.sql` with table `mcp_action_requests(id TEXT PK, user_id TEXT NOT NULL, project_id TEXT, tool_name TEXT NOT NULL, args_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', decided_by TEXT, decided_at INTEGER, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)` (id = crypto.randomUUID, expires_at default now+30min). Functions `createActionRequest`, `listActionRequests(userId)`, `approveActionRequest(id, adminId)`, `denyActionRequest(id, adminId)`, `hasApprovedRequest(userId, toolName, projectId)` (status='approved' and expires_at > now).
3. Wire into mcpServer: in the tools/call path, before executing a handler, call `decideToolCall`; on `block` return a JSON-RPC error result with the reason; on `require_approval` create an action request if none pending/approved and return content result `{ requiresApproval: true, actionRequestId }` without executing. On `allow`, execute normally. Record every decision via runProvenance/auditLog. The audit details are the tool name and the outcome, not the call inputs. `redactSensitive` from spec 0009 still runs on that payload.
4. Operator doc: `docs/ops/MCP-GOVERNANCE.md` documenting the mental model (catalog risk classification, policy decision order, approval flow, audit) adapted from the paperclip doc, in Luminara terms, referencing real file paths and table names. No em dashes.

## Edge cases
- Unknown tool name still executes but is classified write/active and logged.
- Expired approvals never authorize; second call after expiry opens a new request.
- Approvals are single use and bound to args: `consumeApprovedRequest` flips one matching approved row to `consumed` (matched on the redacted `args_json`) and authorizes only if that update changed a row. A replay, or the same tool with different args, needs a new approval.
- Pending request dedupe: one pending request per (user_id, tool_name, project_id, args_json); creating again returns the existing id.
- args_json stored redacted with `redactSensitive`.

## Definition of done
- `npm run typecheck` green.
- New tests `tests/mcpGovernance.test.ts` (>= 20 cases: each decision branch, dedupe, expiry, lifecycle) and integration assertion in existing MCP test path style; `npx vitest run tests/mcpGovernance.test.ts tests/apsMcp.test.ts tests/browserActionMcp.test.ts` green with no regressions in the full `npm run test` suite (report any pre-existing failures separately, do not fix unrelated tests).
- Migration file syntactically valid SQL, consistent with existing migration style (read 0006 for the pattern).

## Addendum: per-project approval rules (Track TM3, `ORBIT_RULES`)

Behind the Worker var `ORBIT_RULES` ("false" in every environment until the owner turns it on, after migration 0073). With the flag off, `decideToolCall` and the MCP answers are exactly as above, with one exception that applies regardless of the flag: see Approval timing.

- **Action types.** `worker/mcpActionMap.ts` maps every tool in the catalogue to one of `read`, `draft`, `publish`, `spend`, `send`, `delete`. `tests/mcpActionMap.test.ts` fails when a tool has no entry. A tool that fits two types takes the stricter one.
- **Rules.** `project_action_rules` (migration 0073) holds one mode per project and type: `allow`, `ask` or `block`. Defaults with no row: read and draft `allow`; publish, spend, send and delete `ask`. Rules only tighten: read and draft may be `allow`, `ask` or `block`; the other four may be `ask` or `block`, never `allow` (owner decision D4). That is checked when a rule is written and again when it is read (a stored `allow` for the four counts as `ask`). The shared table is `services/orbit/actionRules.ts`.
- **Decision.** `decideToolCall(tool, ctx, approved, ruleMode)` returns the stricter of today's decision (quarantine, destructive approval, paid class without a subscription) and the rule. `block` refuses with `rule_blocked` and creates no approval request and spends no approval. `ask` needs an approved request, the same single-use, args-bound approval a destructive tool uses. A rule never turns a refusal or an approval requirement into an allow.
- **Which project.** The call's ids (project, report, domain) are trimmed once, at the top of the call and whatever the flag says (the handlers already trimmed them), and that one copy is used for the tenant gate, the rule lookup, the approval hash, the stored request and the handler. The rule is the one for the call's `projectId` (when it is one of the caller's own projects) or the project that owns the `domain` it names.
- **Account-wide actions.** A call that resolves to no project (for example `memory_forget`, or a draft-class tool that names none) takes the strictest mode stored for its action type across the caller's own projects (one bounded query scoped to the data account); with no rows the defaults apply. So a rule also covers account-wide actions of its type.
- **Spend.** Ask for spend is satisfied by the existing budget mechanism: calls run while the account's budget policy has headroom or a valid `budget_override` exists, and at the ceiling the owner sees the existing approve-once resume request. With no budget policy the plan caps are the ceiling and nothing new asks. A call that bills nothing never asks under the spend rule. The only new power for spend is Block. Block on spend does not cover `browse_observe`, which is classed read.
- **Own approval gate.** `OWN_APPROVAL_GATE` in `worker/mcpActionMap.ts` lists tools whose action already waits at an outside gate (today `crm_bridge_push_record`, classed send). A rule can Block them but never adds a second Ask. `browser_extract_recipe` is draft, and publish when its arguments set `save_recipe` or `repair`. `dream_consolidate` runs a hosted model and is classed spend.
- **Approval timing.** The single-use approval is looked for, not spent, at the decision. It is spent just before the handler runs, after the required-input check, daily caps and budget reservation have passed, so a call refused by a later gate leaves the approval for the retry. This applies with the flag off too: an approval is now used up only when the call actually runs; before, a call refused by a later check still used it up. The `mcp_tool_allow` audit entry is written after the approval is spent, so a caller that loses the race is not logged as allowed.
- **Fails closed.** With the flag on, if the rules cannot be read (a missing table or a database error), the tool call is refused with the retryable code `rules_unavailable` ("Approval rules could not be checked. Try again."), no approval request is made and nothing runs. The GET route answers 503. The flag must not be turned on before migration 0073 has run. With the flag off nothing is read.
- **Answers.** An approval answer also carries the validated Approval card (`structuredContent.card`, from `shared/cards`), and its text is the card's one sentence plus the one approval link. The card is built from fixed wording, never from the caller's arguments. Existing fields stay.
- **Who writes.** Only the signed-in owner of the project's account can `PUT /api/projects/:id/action-rules`; workspace staff and client logins can read. No MCP, API-key or habitat token can. The rule and its audit entry (old and new mode) commit in one batch; a write that changes nothing logs nothing; a refused Allow or a token's write attempt logs `project_action_rule_denied`. Rules are deleted with their project and on account erasure. With the flag off the route does not exist and requests fall through as before.

## Iteration budget: 3 build-review loops. Verification commands above plus full `npm run test`.
