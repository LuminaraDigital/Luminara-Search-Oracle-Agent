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

Recorded as each phase finishes.
