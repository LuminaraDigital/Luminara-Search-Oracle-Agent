# Spec 0034 completion: Luminara Suite crew prompts

Branch `feat/crew-prompts-completion`, from `origin/staging` at `50a59f1e` (PR #475 merged).

## Goal

Every model-facing prompt says and names only Luminara Suite, and that holds on the web app,
desktop, Telegram, the connector and Android. PR #475 shipped the prompt pack to staging. This
round fixes what two fresh reviews of that change found, proves each fix, finishes the docs and
release checklist, and leaves production and the Play Store for the owner.

## Definition of Done

| # | Item | How it is proven |
|---|---|---|
| D1 | Owner corrections reach only the site the chat is about | `tests/crewPromptsEndToEnd.test.ts` project-scope test; mutant (no site filter) goes red |
| D2 | One chat turn reads only the columns and rows it uses, and the three account reads run together | `listRecentCorrections` (LIMIT 8, four columns); `resolveOraclePromptContext` uses `Promise.all` |
| D3 | The Oracle rules placement is decided by a live measurement, and the shared prefix stays under a size budget | `tests/crewPrompts.test.ts` prefix test; mutant (rules at the top) goes red; live runs in the gate log |
| D4 | A reply naming another AI product is always flagged unless tool evidence named it | monitor default test; memory and owner rules no longer allow a name |
| D5 | A stale branded role logs once per isolate, not every turn | end-to-end test counts one log over two turns; mutant goes red |
| D6 | Android playbook text and assembly order come from the web pack, not hand copies | parity test against `buildCrewSystemPrompt` |
| D7 | Full gate green: install, typecheck, lint (0 errors), all tests, production build, Android checks | commands and results below |
| D8 | Fresh ponytail review per phase and a final thermo-nuclear review; findings fixed or listed with a reason | review notes below |
| D9 | Docs: CHANGELOG entry, verify recipe, rollback plan | files in this branch |
| D10 | Live: the staging Oracle answers identity questions naming only Luminara Suite | needs a signed-in staging account (see Blocked) |
| D11 | Production and Play Store | owner decisions, not done here |

## Phases

1. **Worker hardening (D1-D5).** New `worker/oraclePromptContext.ts` takes the prompt-building
   block out of `worker/oracleChat.ts` (912 to 860 lines). `listRecentCorrections` in
   `worker/rsiCorrections.ts`. Monitor always checks brands.
   Reply-mode brand terms computed once.
2. **Android parity and docs (D6, D9).** Playbook block shared with the web pack, parity test,
   CHANGELOG, recipe and rollback.
3. **Final gate (D7, D8).** Thermo-nuclear review of the whole change set, pstack, readiness
   checklist, re-run everything.

## Assumptions

- With no project in the chat, every site's corrections stay in the prompt, each labelled with
  its domain. Strict filtering applies when the chat names a project.
- The constitution forbids repeating another assistant's name even when the owner names it, so
  memory and owner rules no longer allow a name in the monitor. Only tool evidence does.
- The audit card's "from Tavily" source line stays. It is screen copy, not a prompt, and it was
  written to name its data source on purpose. Changing it is the owner's call.
- The Telegram bot prompt has no per-account playbook: it runs before the account is known.

## Risks

- A reviewer proposed moving the Oracle rules into the cached prefix for cost. Measured on the
  frozen probes, the moved rules were followed less reliably ("not measured" wording, 5 of 8
  runs against 8 of 8), so the rules stay after the playbook. Cost is unchanged from PR #475.
- The reply monitor flags any reply naming another AI product, even when the owner asked about
  it ("does ChatGPT mention me?"). That follows the owner's "only Luminara Suite" rule and the
  constitution; the flag is soft (an event and provenance, never a block).
- Promise.all starts the corrections, memory and owner-rules reads at once: three D1 reads in
  parallel per turn instead of in series. Each read already existed (corrections now lighter).

## Blocked

- D10: creating the staging test account was refused by the auto-mode safety check. The owner
  can allow it, or sign in to an Android debug build pointed at staging and ask the two questions
  in `docs/verify/crew-prompts.md` step 6.

## Rollback

- Staging: revert the merge commit of this branch's PR on `staging` (`git revert -m 1 <merge>`)
  and push; CI redeploys staging. No migration in this round, so nothing in D1 to undo.
- Production (after the owner's release): revert the release merge on `main` the same way, or
  roll the Worker back with `wrangler rollback --env production` to the previous version.
- Android: nothing to roll back until a release build ships; a release is the owner's step.

## Gate log

| When | Check | Result |
|---|---|---|
| Baseline (`50a59f1e`) | `npm ci`, `npm run lint`, `npm run build`, `npx vitest run` | lint 0 errors (152 old warnings); build OK; 397 files, 6034 tests pass |
| Phase 1 (`b7f0a69c`) | same | lint 0 errors; build OK; 397 files, 6037 tests pass; mutants for D1, D4, D5 red then green |
| Phase 1 review | fresh ponytail-review | "Ship". Fixed: test gaps and the log wording. Not changed: when a chat names a project, `resolveProjectScope` runs once for memory and once for corrections; it is one indexed read and sharing it would couple two modules |
| Phase 2 (`c1105ec9`) | Android `ktlintCheck detekt lintRelease testDebugUnitTest assembleDebug` | BUILD SUCCESSFUL; 82 unit tests, 0 failures |
| Phase 2 review | fresh ponytail-review | "Ship". Fixed: this empty log, the line count. Parity test scope accepted (mobile surface, no message, no corrections, as on the phone) |
| Final review | fresh thermo-nuclear review of `50a59f1e^1..HEAD` | No must-fix; earlier findings resolved. Fixed: dead fallback in the role read, error-handling comment, clip once per correction. Kept: test-only barrel exports (tests read pack data through the barrel); monitor flags owner-named products (see Risks) |
| Live eval, rules in the prefix | `node scripts/crew-live-eval.mjs --reps 2` | current 20/22: "unmeasured-score" failed twice; 5/6 on a 6-run recheck. Old order: 6/6. Reverted to the old order (`3a4437e0`) |
| Live eval, final code | same | old prompts 9/22, crew prompts 22/22 (`evals/crew/results/2026-12-09.md`) |
| Final gate (`3a4437e0`, clean install) | `npm ci`, lint, build, tests | all exit 0; lint 0 errors (152 old warnings); build OK, honesty gates "No new violations"; 397 files, 6039 tests pass (3 skipped, 1 todo, unchanged) |
| Readiness | `npm audit --omit=dev`; secret patterns in the diff; config files | 0 production vulnerabilities (31 dev-only, already there, tracked in PR #418); 0 secret hits; no wrangler, CI, header, CORS, env or migration file changed |

The first clean-install attempt failed with a Windows file lock because the live eval was
running from the same `node_modules`; the re-run alone passed. No check failed for a code reason.
