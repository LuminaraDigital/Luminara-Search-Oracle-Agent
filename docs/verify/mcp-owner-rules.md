# Verify recipe: owner rules come only from the owner

Owner rules are `memory_facts` rows with `kind = 'constraint'` and `never_bring_up` edges in `memory_edges`. The AI is told to obey them.

## Feature map

| Feature | Where | How to reach it |
|---|---|---|
| Owner saves a review rule | `POST /api/agent-habitat/feedback-rule` → `compileFeedbackIntoSkillRule` (`worker/selfDrivingHabitat.ts`) | Signed-in app, Agent Habitat bar on an audit (`components/audit/SelfDrivingHabitatBar.tsx`) |
| Owner saves a rule from an MCP denial reason | `worker/index.ts` deny route, source `mcp_deny:<id>` | Deny an agent's action request in the app |
| Owner rule list and delete | `GET /api/agent-habitat/status`, `DELETE /api/agent-habitat/rules/:id` | Agent Habitat bar on an audit |
| Agent memory tools | `worker/mcpAgenticMemoryTools.ts`: `memory_remember`, `memory_forget`, `memory_recall` | Any MCP host on `/api/mcp` with an API key, OAuth, session or Habitat token |
| Rules in prompts | `worker/scopedMemory.ts` `ownerRulesPromptBlock`; `recallUnifiedContext` "Strict Negative Constraints" | Oracle chat; MCP `memory_recall` |

No MCP credential kind can create, replace or delete an owner rule. `compile_review_to_skill` is not an MCP tool.

## Checks, in order

1. `npx vitest run tests/ownerRulesThroughWorker.test.ts tests/mcpOwnerRulesOwnerOnly.test.ts tests/selfDrivingHabitat.test.ts tests/agenticMemoryAndVault.test.ts tests/mcpHostIdentity.test.ts tests/mcpCatalogGenerate.test.ts tests/mcpAbuseLimits.test.ts`
   - To keep the requests and responses: set `PROOF_OUT=<file>` for `tests/ownerRulesThroughWorker.test.ts`. The owner makes an API key and the agent calls `/api/mcp`. Rule writes, replaces and deletes must answer `OWNER_RULE_WRITE_FORBIDDEN`, and `compile_review_to_skill` must answer `TOOL_NOT_FOUND`. The owner's app route must still save a rule, and the agent must still save an ordinary fact.
2. `npm run typecheck`
3. On staging after the deploy, signed in as a staging-only account:
   - Make an API key in the app (Settings, API keys tab).
   - Send `tools/list` to `https://staging.luminarasuite.com/api/mcp` with `Authorization: Bearer <key>`. It must not list `compile_review_to_skill`.
   - Send `tools/call` `memory_remember` with `{"text":"test rule","kind":"constraint"}`. It must answer `OWNER_RULE_WRITE_FORBIDDEN`.
   - Delete the key afterwards.

## Breaking it on purpose

Run once on 2026-12-10: restoring the staging versions of the `worker/` files turned 7 of the 18 tests in `tests/mcpOwnerRulesOwnerOnly.test.ts` red. These were the `api_key` and `session` rows and the schema test. Putting the fix back turned them green.

After the fresh review, the same was done for the duplicate-text fix in `rememberScopedFact`: without it, an agent sending a rule's exact text as a fact revived an expired rule and raised its importance. The duplicate test went red for all four credential kinds, and putting the fix back turned it green.
