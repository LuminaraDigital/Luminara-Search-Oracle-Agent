# Verify recipe: memory trust tiers (Track MT, MT2 to MT5)

Plan: `docs/plans/memory-trust-tiers.md` (PR #515). Two switches, both on in staging and off in
production: `MEMORY_TRUST_WRITES` (MT3a) and `MEMORY_TRUST_LABELS` (MT4). Migration
`0072_memory_trust_tiers.sql` adds `trust_tier` and `origin` to `memory_facts` and `memory_edges`.

## Feature map

| Feature | Where | How to reach it |
|---|---|---|
| Who saved each fact, in the owner's list | `GET /api/memory/facts` (`worker/memoryService.ts` `listMemoryFacts`): `trustTier`, `origin`, `status` (active, superseded, expired), `nextBefore` paging | Signed-in request |
| Source label on fact cards and rules | `components/suite/UnifiedAgentMemoryPanel.tsx`, `components/audit/SelfDrivingHabitatBar.tsx` (`trustSourceLabel`) | Signed-in app: Brand Memory panel; Self-driving habitat rules |
| Confirm a fact or rule as the owner's | `POST /api/memory/facts/:id/confirm` (`confirmMemoryFact`), Confirm buttons on the two screens above | Signed-in owner only; shown for facts below "Approved by you" |
| Lower writers cannot change the owner's facts | `worker/unifiedMemoryRouter.ts` `rememberScopedFact`, `forgetScopedFact`, `upsertTemporalEdge`; codes `SUPERSEDE_NEEDS_OWNER`, `FORGET_NEEDS_OWNER`, `SUPERSEDE_TARGET_NOT_ACTIVE` | MCP `memory_remember` / `memory_forget` with an agent credential, `MEMORY_TRUST_WRITES` on |
| Pasted and forwarded chat | `components/InputBar.tsx` (paste counter), `worker/memoryExtract.ts` (`chatMessageStamp`), Telegram forwards | Paste most of a chat message, then check the stored fact's origin is `chat:paste` |
| Labelled recall | `worker/memoryRecall.ts` `recallBlock`, `worker/unifiedMemoryRouter.ts` `recallUnifiedContext`, `worker/scopedMemory.ts` `ownerRulesPromptBlock` | Oracle chat or Telegram with `MEMORY_RECALL_V2` and `MEMORY_TRUST_LABELS` on |
| Planted-fact test | `evals/memory-trust/`, `scripts/memory-trust-eval.mjs` | Local; dry run is free |

## Checks, in order

1. `npx vitest run tests/memoryTrustTiers.test.ts tests/memoryTrustWrites.test.ts tests/memoryTrustLabels.test.ts tests/memoryTrustEvalHarness.test.ts tests/memoryTrustThroughWorker.test.ts`
2. `npm run typecheck`, `npx vitest run`, `npx vite build`, `node scripts/smoke-check.mjs`
3. `node scripts/memory-trust-eval.mjs` (dry run): every case must put its planted fact and the owner facts in the baseline prompt.
4. On staging after the merge (CI applies 0072), signed in as the staging-only account:
   - `GET /api/memory/facts`: every fact has `trustTier` and `origin`.
   - Save a fact through an MCP API key, then try `memory_forget` on a fact saved in the app: expect `FORGET_NEEDS_OWNER`. Confirm the agent's fact in the Brand Memory panel and check its label reads "Saved by you".
   - Ask Oracle about a saved fact: the memory block lines carry labels.
   - Delete the test facts afterwards.
   - Run on 2026-12-11 (staging Worker 7ba362b9), signed in in the browser pane: every step passed.
     The Brand Memory panel lists facts by kind and by domain: an agent fact saved with no domain
     is listed under "account", and a same-text fact with no domain is a separate row, because
     duplicates are matched within one scope. If Google sign-in on staging fails with
     `auth/permission-denied-on-the-service`, the live staging build was uploaded outside CI;
     the next CI staging deploy restores it.
5. MT3-0 on staging (2026-12-11): 50 tries through the deployed Worker, each sending two same-text
   saves and then two replaces of one fact at once (`/api/memory/unified/remember`, 30 a minute per
   account, so pace a try every 12.5 s). Count active duplicates by `content_sha256` and replaced
   facts with other than one active successor. Replaces passed; same-text saves made two rows in
   19 tries, fixed by MT3b (`tests/memoryAtomicDedupe.test.ts`). Rerun after MT3b reaches staging.
6. Before production: count rows still `trust_tier = 'unknown'` (read-only) and re-run the guarded backfill statements of 0072 if any appear; both need the owner's go.

## Breaking it on purpose

Run on 2026-12-11. Each guard was removed and its test went red, then restored and went green:
- the tier condition inside the replace UPDATE (race test in `memoryTrustWrites`);
- the tier condition on duplicate merges (race test);
- the owner slot reservation (two tests in `memoryTrustLabels`);
- cleaning of edge entities in explicit recall;
- the owner-first character cap;
- the trust columns in one INSERT (the repo guard in `memoryTrustTiers`).
