# Verify recipe: account memory recall uses only live facts

## Feature map

| Feature | Where | How to reach it |
|---|---|---|
| Oracle chat memory block, `MEMORY_RECALL_V2` off (production today) | `worker/memoryRecall.ts` `recallBlock` → `worker/memoryRag.ts` `searchActiveMemory` | Oracle chat or the Telegram bot, signed in, after facts were saved |
| Oracle chat memory block, `MEMORY_RECALL_V2` on (staging) | `worker/memoryRecall.ts` `recallMemory` (FTS + vector, `RECALLABLE` filter) | Same, on staging |
| Web app chat memory | `POST /api/memory/context` (`handleMemoryContextRoute`) | Web app chat, signed in. Returns no block while the flag is off |
| Memory search API | `POST /api/memory/search` → `searchActiveMemory`; `topK` is clamped to 1-20 | Signed-in request. No first-party client calls it today |
| Owner's memory list | `GET /api/memory/facts` (`worker/memoryService.ts`), shown through `services/memory/hostedMemoryStub.ts` | Signed-in app, memory panel. Deleted facts are hidden; replaced and expired ones still show until MT2-4 |
| Unified recall (app and MCP `memory_recall`) | `worker/unifiedMemoryRouter.ts` `recallUnifiedContext`, `POST /api/memory/unified/recall` | Signed-in request, or an MCP agent |
| Memory vault snapshot | `worker/memoryVaultService.ts` `assembleMemoryVaultBundle`, `POST /api/memory/vault/snapshot` | Signed-in request, or MCP `memory_vault_snapshot` |
| Save, replace, delete a fact | `POST /api/memory/unified/remember` (with `supersedesFactId` to replace), `POST /api/memory/unified/forget` | Signed-in request |

No environment binds a vector index (`MEMORY_VECTORS`), so production and staging run the D1 keyword path.

## Checks, in order

1. `npx vitest run tests/memoryRecallThroughWorker.test.ts tests/memoryRecallActiveOnly.test.ts tests/memoryRecall.test.ts tests/accountMemoryAllPlans.test.ts tests/agenticMemoryAndVault.test.ts`
   - To keep the requests and responses: set `PROOF_OUT=<file>` for `tests/memoryRecallThroughWorker.test.ts`. The owner saves five facts, replaces one, deletes one, and one expires. Search and recall must return only the two live facts, with and without a vector index. The owner's list must not show the deleted fact.
2. `npm run typecheck`
3. On staging after the deploy, signed in as a staging-only account (the Worker's own `POST /api/auth/sign-in` on `staging.luminarasuite.com`; details in a git-ignored `.env.staging.local`):
   - Save "Our shop opens at ten" and "Our old supplier was Acme" with `POST /api/memory/unified/remember`.
   - Replace the first with "Our shop opens at nine" (`supersedesFactId`), and delete the second with `POST /api/memory/unified/forget`.
   - Call `POST /api/memory/search` with `{"query":"our shop"}`. It must return only "Our shop opens at nine".
   - Delete the test facts afterwards with `/forget`.

## Breaking it on purpose

Run once on 2026-12-10: restoring the staging versions of the four `worker/` files turned 9 of the 10 tests in `tests/memoryRecallActiveOnly.test.ts` and both tests in `tests/memoryRecallThroughWorker.test.ts` red. Before the fix, `/api/memory/search` returned the deleted, replaced and expired facts. Putting the fix back turned them green.

After the fresh review, the same was done for the review fixes: without them, the `topK` clamp test, the owner-rule vector test and the keyword-path Worker test (deleted fact in the owner's list) went red.
