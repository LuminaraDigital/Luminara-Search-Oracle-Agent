# Track TM build log: Orbit on every platform

**Started:** 2026-12-11. **Design source:** `docs/plans/teammate-redesign.md` v0.5 (draft PR #474). This file is the working plan and gate record for the slices after TM1. It does not change the design.

## Goal

TM1 put the Orbit shell on the web for new accounts (production since 2026-12-10, release #516). The owner asked on 2026-12-11 to complete the remaining slices now, on every platform, so web, desktop, the Telegram Mini App and Android all carry the Orbit design the plan describes: the four places (Home, Teammates, Inbox, Work panel), the gold crew with four states, one card format, and approval rules. Each slice lands as its own draft PR into `staging`, behind a flag that is off in production, with tests and a separate review.

## Owner decisions this run relies on

- **Growth gate lifted for building (2026-12-11).** The design plan said only TM1 may start before 28 Dec. The owner's instruction "complete everything now" replaces that for building. Nothing here is turned on in production without a further yes.
- Merges, releases, production flags, database migrations and deletions still stop for the owner, one at a time.

## Definition of Done

Each line is checked with evidence before it is ticked. A tick means built, tested and reviewed behind its switch. It does not mean seen by a real user: no slice after TM1 has been.

- [x] **TM1.5 web.** Home shows the mission-control stage (crew in orbit, speech lines from stored Progress fields, comet only on a real hand-off), the command bar with slash chips, live panel tiles that hide or read "not measured" with no rows, character motion with Calm mode and `prefers-reduced-motion`, and the receipt seal. Behind its own flag; TM1 behaviour unchanged when off.
- [x] **TM0b shared contracts.** One `tokens.json` generates `tokens.css` values and the Android theme colours; a test fails when a generated file is stale. `shared/cards/` holds the five card types, a JSON schema with a version, fixtures, and a validator used by Worker and clients.
- [x] **TM2 Telegram.** The Mini App shows the Orbit phone layout behind its own flag (never mixed with the old bottom nav); the bot sends Progress, Approval and Result cards with inline buttons; Stars-only payments and no external payment links hold.
- [x] **TM3 rules.** A tool-to-action map, a `project_action_rules` migration (written, not run), the governance check reading it, the Inbox rules UI, and card JSON in MCP answers. Publish, spend, send and delete can never be set to Allow. Agent tokens cannot write rules. Every rule change is audit-logged.
- [x] **TM4 desktop.** Tray icon with the "Needs you" count, native notifications for approval cards, a global "Ask Luminara" shortcut, launch at login off by default. Built and unit-tested; a signed build stays with the owner.
- [x] **TM5 Android.** Home, Teammates and Inbox in Compose from the shared tokens and card format; approval notifications that show no content on the lock screen; notification permission asked only when approvals are first turned on. Debug build and unit tests pass; Play release stays with the owner.
- [x] Every slice: typecheck, lint (no new warnings), full test suite, production build, new tests including failure paths, a break check for each new guard, a reviewer who did not write the code, findings fixed and re-checked.
- [ ] Final gate: one fresh review of the whole change set (done), readiness checklist with evidence (done), rollback written down (done), real-user proof on staging (**not done**: needs the owner to merge the stack into staging).

## Not in this run

- **TM6 (retiring old views).** It deletes working screens and the plan ties it to the TM1 read (50 accounts a side). It needs its own yes per view.
- **Turning any new flag on in production, the Play release, and a signed desktop build.** Owner actions.
- **The landing.** Out by decision D1.

## Known blockers the owner holds

| Slice | Blocker | What this run does instead |
|---|---|---|
| TM4 | The plan blocks shipping until the desktop items from the 2026-11-20 review are closed | Builds and tests the code as a draft PR; does not ship a desktop build |
| TM5 | Android release signing is not set up | Builds debug and runs unit tests; no Play upload |
| TM3 | Needs one database migration | Writes it; does not run it |
| All | Trade dress gate (design plan rule 3.5): a written side-by-side per surface, signed off by the owner before that surface ships | Drafts the side-by-side for each surface; the owner signs. None exists yet for the web surface that is live |

## Phases

Small, reversible steps. Slices that touch different files run side by side; slices that share files are stacked.

| Phase | Slice | Branch | Base | Runs with |
|---|---|---|---|---|
| 1a | TM0b shared tokens and cards | `feat/orbit-tm0b-shared` | `staging` | 1b, 1c |
| 1b | TM1.5 web stage, command bar, motion | `feat/orbit-tm15-web` | `staging` | 1a, 1c |
| 1c | TM4 desktop tray, notifications, shortcut | `feat/orbit-tm4-desktop` | `staging` | 1a, 1b |
| 2a | TM2 Telegram Mini App and bot cards | `feat/orbit-tm2-telegram` | 1a + 1b + 2d | |
| 2d | Activity feed endpoint (`GET /api/activity`, design plan 7.2) | `feat/orbit-activity-feed` | 1a | 2b, 2c |
| 2b | TM3 rules and cards in MCP answers | `feat/orbit-tm3-rules` | 1a | 2a, 2c |
| 2c | TM5 Android four places | `feat/orbit-tm5-android` | 1a | 2a, 2b |
| 3 | Final review, readiness checklist, staging proof | all | | |

## Risks and assumptions

- **Scope.** The design plan calls this months of work. Each slice is cut to the smallest complete version of its Definition of Done line; anything cut is listed under the slice's gate record, not dropped silently.
- **Shared tree.** Other sessions commit in this repository. Each slice works in its own worktree, names its migration at write time, and never uses `git add -A`.
- **Android drift.** The main checkout holds uncommitted Android work from another session and several Android PRs are open. TM5 builds on `staging` only and adds new screens; it does not touch that work.
- **Stacked PRs.** Phase 2 branches sit on phase 1 branches. They stay drafts until their base merges.
- **Honesty.** No invented numbers on any surface. A missing value reads "not measured".
- **Assumption:** each new surface gets its own flag (`ORBIT_STAGE`, `ORBIT_TELEGRAM`, `ORBIT_RULES`), off everywhere except where a slice's own tests need it, and listed in `PREPROD_GATED_FLAGS`.
- **Assumption:** this log lives in `docs/plans/`, the repository's convention, in place of a root `PLAN.md`.

## Gate record

Filled in as each phase finishes: commands, results, reviewer verdict, fixes.

| Phase | Typecheck | Lint | Tests | Build | Review | PR |
|---|---|---|---|---|---|---|
| 1a | pass | 116 warnings, none added | 407 files, 6,258 tests pass | pass; Kotlin compiles | 10 findings (3 must fix: card ids, cost unit, null handling), all fixed in c9efbc1a; 19 break checks. CI then failed Android ktlint and detekt on the generated Kotlin; generator fixed in 54a24d36 | #518 |
| 1b | pass | 116 warnings, none added | 406 files, 6,205 tests pass | pass; Orbit chunk 16.2 to 35.6 kB | 14 review findings (2 must fix: approve without seeing details, double tap skipping confirm) and 5 visual findings (horizon gone on wide screens, command bar over content, phone layout), all fixed; 28 break checks. Seen in a local preview only | #520 |
| 1c | pass | 117 warnings, none in touched files | 406 files, 6,190 tests pass | pass | 10 findings (3 must fix: re-send on every render, navigation reset, macOS closed window), all fixed in a3fe6695; 31 break checks. App never launched | #519 |
| 2a | pass | 116 warnings, none added | 413 files, 6,461 tests pass | pass | No blocker; 7 findings (push rate cap, old design flashing before Orbit, auto-links in card text, one decline path, opt-in clean-up), all fixed; 59 guards break-checked. Never opened in a Telegram client | #524 |
| 2b | pass | 116 warnings, none added | 412 files, 6,377 tests pass | pass | Two security review rounds; the second found no way around a rule. All findings fixed, then 9 maintainability items (gate moved to its own file, one audit insert, one rules-map type); each new guard break-checked. Switch is off everywhere and migration 0073 has not been run, so never exercised against a real database | #525 |
| 2c | n/a (Android) | ktlintCheck, detekt, lintRelease pass | 169 Android unit tests, 0 failed; web pre-push 407 files, 6,258 tests | assembleDebug and assembleDebugAndroidTest pass | 15 findings (2 must fix: CI style checks red, no way to Settings or sign-out from Orbit), all fixed; each new guard break-checked. Never run on a device | #523 |
| 2d | pass | 116 warnings, none added | 408 files, 6,288 tests pass | pass | 12 findings (no cross-account leak; fixes for same-domain projects, text safety, per-account rate limit, one failing source), all fixed; every guard break-checked. Not run against real D1 | #522 |
| 3 | pass | 116 warnings, none added | 429 files, 6,814 tests pass | pass | Four reviews of the whole change set (see Final gate). All must-fix items fixed; clean-up in #526 | #526 |

## Final gate (2026-12-11)

### The stack

Staging moved during the run (#521 merged), so every branch was brought up to date and stacked in one line. Each PR targets `staging` and contains the ones before it, so they merge cleanly in this order and in no other:

#518 shared tokens and cards → #522 activity feed → #520 web stage → #524 Telegram → #519 desktop → #523 Android → #525 approval rules → #526 clean-up.

All eight were drafts when this was written. They were merged into `staging` on 2026-12-11 and released; see "After the final gate" below.

### Reviews of the whole change set

| Review | By | Result |
|---|---|---|
| Strict maintainability review, web and Worker | A reviewer who wrote none of it | 20 findings. Per-slice items fixed on #519 and #525; cross-slice items fixed in #526 |
| Strict maintainability review, Android | A reviewer who wrote none of it | 18 findings, 16 fix items, all done on #523 (`aeb838c8`); Android unit tests 169 to 188 |
| Code review of the clean-up (#526) | A reviewer who wrote none of it | One must-fix: the confirm-step change was described as stricter only, and it is not (some draft actions lost the second step, the paid lookups gained it). The description was corrected and the result is now pinned for every mapped tool. One should-fix (the denied-attempt log limiter now skips the log when its store is unavailable), fixed |
| Principles check (pstack: smallest change, delete before adding, reader load, validate at boundaries, types, behaviour tests, domain model) | A reviewer who wrote none of it | Nothing blocking. Fixed in #526: unchecked server data on the web, a loose type, a misnamed field, a component holding two layouts, two duplicated lookups. Left as is: three text cleaners that differ on purpose, and generated-Kotlin text checks that duplicate a Kotlin test |

### Gate on the top of the stack (#526, `58cea030`)

| Check | Result |
|---|---|
| `npm run typecheck` | pass |
| `npm run lint` | 0 errors, 116 warnings (the base count) |
| `npm test` | 429 files, 6,814 tests pass, 3 skipped, 1 todo |
| `npm run build` | pass; main chunk 741.71 kB (227 kB gzip) |
| Pre-push smoke check | pass |
| Android (`apps/android`, on #523) | ktlintCheck, detekt, lintRelease pass; 188 unit tests; assembleDebug and assembleDebugAndroidTest pass |
| GitHub checks | green on #518, #519, #520, #522, #523, #524, #525 |

### Readiness checklist

| Item | State | Evidence |
|---|---|---|
| Clean build | yes | Gate table above |
| No secrets in the change | yes | Pre-commit and pre-push secret scans pass on every branch; the three env example files list the seven switches with no values |
| Dependencies | yes | `npm audit --omit=dev`: 0 vulnerabilities. No new packages |
| Input validation | yes | New routes check ids, body size and field values; Telegram button data is parsed against a fixed shape; the desktop bridge accepts messages only from the app's own window and validates them; the web checks what it reads from the approval routes |
| Authorisation | yes | Only the account owner writes rules; agent tokens cannot write rules or decide a request; another account's request reads as missing. Two security review rounds on the rules slice, the second with no way found around a rule |
| Error and empty states | yes | A missing value reads "not measured"; a failed rules read refuses the call with a retryable answer; a bad server row is dropped, a bad detail shows the error state |
| Performance | partly | Bundle sizes recorded; the feed is rate limited per account. No load test was run |
| Accessibility and small screens | partly | Reduced-motion and Calm mode, labelled controls and keyboard paths are covered by tests and by a local preview at phone and desktop widths. No screen-reader pass, no real phone |
| Config and CI | yes | Seven switches in `wrangler.jsonc`, typed in `worker/env.ts`, on the gated-flag list; no workflow or hook changed |
| Docs | yes | README Orbit section, CHANGELOG entries per slice, `docs/verify/orbit.md`, `shared/README.md`, `docs/desktop.md` |
| Rollback | yes | See below |
| Seen by a real user on staging | partly | After the merge, one signed-in audit ran end to end on staging with the stage on (2026-12-11). The 2026-12-15 clean-up has not been seen signed in; see "After the final gate" |
| Seen in a Telegram client, a launched desktop app, an Android device | **no** | Never run outside tests and a local browser preview |
| Trade-dress sign-off | **no** | A draft side-by-side is written and waits for the owner, who signs per surface |

### Rollback

Every surface has its own Worker switch, and all new ones are off in production: `ORBIT_STAGE`, `ORBIT_ACTIVITY`, `ORBIT_TELEGRAM`, `ORBIT_ANDROID`, `ORBIT_RULES`. Turning a switch off returns that surface to what it was. The switches are independent except that the Android switch also needs the feed switch.

Three changes apply with every switch off, and are undone only by reverting their PR: an approval is spent when the call actually runs (#525); tool arguments are trimmed once at the top of every call (#525, results unchanged); the approval detail carries `actionType` (#525, a label only).

Migration `0073_project_action_rules.sql` adds one table and changes no existing one. It had not been run when this was written; the production run of release #534 applied it on 2026-12-11. With `ORBIT_RULES` on and no table, calls are refused with a retryable answer, so the order is: run the migration, then turn the switch on.

### Assumptions made in this run

- "Complete everything now" lifts the plan's date gate for building only. Nothing was merged, released or switched on in production during the build run itself; what happened afterwards is under "After the final gate".
- Spend rule: "Ask" is met by the existing budget ceiling; the only new power is "Block".
- A call that names no project takes the strictest rule across the caller's projects.
- Telegram has no account-age rule: its switch moves every Mini App user at once.
- Confirm step on web and Android: one tap for read and draft actions, a second step for everything else and for anything unclassified.
- Where surfaces disagreed on wording or teammate, the activity feed's version won.

### What the owner holds

- A signed-in check of the 2026-12-15 clean-up on staging (the stack itself is merged and released).
- Trade-dress signature per surface, including the wording "Allow", "Block" and "Not now".
- Every production switch (migration 0073 is applied).
- Android release signing and brand fonts; a signed desktop build and the open desktop review items.

## After the final gate (2026-12-11 to 2026-12-15)

Everything below was done on the owner's word in chat, one decision at a time.

### What was merged and released

| Date (UTC) | What | Result |
|---|---|---|
| 2026-12-11 | #518 to #526 merged into `staging` | Staging deploys green; migration 0073 applied on staging |
| 2026-12-11 | Release #534 (`staging` to `main`) | Production run 48714708790 green: tests, migrations 0072 and 0073, deploy, smoke check. In production only `ORBIT_SHELL` is on (accounts created on or after 2026-12-10); `ORBIT_STAGE`, `ORBIT_ACTIVITY`, `ORBIT_TELEGRAM`, `ORBIT_ANDROID` and `ORBIT_RULES` are off |
| 2026-12-15 | #532: the week tiles wait for the account workspace before they refresh | Merged into `staging`; released in #549 with the memory duplicate fix #533 (production run 49442194095 green, no migrations) |
| 2026-12-15 | Clean-up #544 to #548 and review fixes #550: phone layout, one input on Home, the result brought into view, Orbit's own report screen, the Work panel told as four chapters | Merged into `staging`; released in #553 (production run 49446447267 green, no migrations). All of it needs `ORBIT_STAGE`, so nothing changes in production yet |
| 2026-12-15 | #551: the vault test's tampered Merkle leaf always differs from the real one | The suite no longer fails at random; released in #553 |

`main` was merged back into `staging` after each release (#543, #552, #554).

### Checks after the gate

| Check | Result |
|---|---|
| Signed-in audit on staging with the stage on (2026-12-11, after #531) | One real site audited end to end: 4 of 4 steps, receipt with the day and measured counts only, the report opened inside Orbit, and a reload of the report address stayed in Orbit |
| False "account history did not load" notice on a fresh load | Reproduced on staging, fixed in #532 with a test that fails without the fix |
| Clean-up gate (top of the stack, #550) | 438 files, 6,941 tests pass; type check pass; lint 0 errors; build pass |
| Clean-up browser checks | Local build with stubbed network at 375, 650 and 1400 px. Not a signed-in run |
| Independent reviews of the clean-up | Two, by reviewers who wrote none of it. First: issues found and fixed in #550. Second (whole release, stage off): nothing a user can see changes with the stage off |
| Production after #553 | `/api/health` ok, `orbit.stage` false, unsigned `/api/findings` 401, home page loads the new bundle |

### Still not proven

- The clean-up seen signed in on staging with the stage on. This comes before `ORBIT_STAGE` is turned on in production.
- A signed-in audit on production.
- A Telegram client, a launched desktop app and an Android device.
- "Share the receipt" (it creates a public link, so it waits for the owner's yes).
- Decision cards with a real agent request.
- Trade-dress sign-off per surface.

### Known gaps in the clean-up

- The written report is not drawn inside Orbit's report screen; the receipt's button reads "See what Auditor found" so no label promises it.
- With the stage on: focus falls to the page body if the window is widened past 1279px while the Work panel sheet is open, and an open report reopens when you come back to Home from another place. A follow-up change covers both.
