# Verify recipe: Orbit app shell (Track TM1), stage (TM1.5) and Telegram (TM2)

Plan: `docs/plans/teammate-redesign.md` (draft PR #474), sections 4, 5, 7.6 and 9.

## Feature map

| Place | What it does | Where |
|---|---|---|
| Home | Crew row (Auditor, Fixer, Coach and their state in words); "Give Auditor your website" starts the Instant Audit (with the stage off it is a form on Home; with the stage on it is the command bar, so there is one field either way); "Needs you" card when the Inbox has open requests; the receipt when a report is ready | `components/orbit/OrbitShell.tsx` (Home), `ClassicHome.tsx` (`StartForm`) |
| Work panel | The audit's own crew events, the four audit steps, and "N of 4 steps" | `components/orbit/WorkPanel.tsx` |
| Receipt | Date checked, pages read and sources cited (each hidden when not measured); "Share the receipt" makes the public `/share/<token>` report; "Read the full report" shows the classic report under the receipt (stage off) or opens Orbit's own report screen (stage on) | `components/orbit/ReceiptCard.tsx` |
| Teammates | Auditor ("Audit a site"), Fixer and Coach ("Ask in chat" opens the classic chat) | `components/orbit/OrbitShell.tsx` (Teammates) |
| Inbox | Open agent action requests; "Review" opens the existing approve-or-decline dialog | `components/orbit/OrbitShell.tsx` (Inbox), `useActionRequests.ts` |
| Account links | "All tools" (classic workspace, with "Back to Orbit"), "Switch to classic" (off on this device), "Log out" | rail or phone top bar (with the stage on: behind the "Account" button in the top bar, see Layout below) |

## Who gets it

- Worker vars `ORBIT_SHELL` (on/off, the kill switch) and `ORBIT_SHELL_SINCE` (YYYY-MM-DD, UTC). Staging: on, since 2026-12-10. Production: on since 2026-12-10 (the owner turned it on that day); set `ORBIT_SHELL` to `"false"` in `env.production` to turn it off for everyone.
- Web accounts created on or after that day get Orbit. `?orbit=1` opts any web account in, `?orbit=0` out (stored on the device). Inside Telegram only with `ORBIT_TELEGRAM` (see Telegram, TM2, below).
- `/api/health` shows `orbit: { enabled, since }`.

## Steps (staging)

1. `curl -s "https://staging.luminarasuite.com/api/health?cb=$(date +%s)"`: `orbit` is `{ "enabled": true, "since": "2026-12-10" }`.
2. Sign in on staging with the staging test account (vault name: staging test account; never paste its password). It was created before 2026-12-10, so open `https://staging.luminarasuite.com/?orbit=1`.
3. Home shows the crew row and "Give Auditor your website". Enter a real site you may audit; press "Start the audit".
4. The Work panel lists each crew step as it happens and counts "N of 4 steps". Nothing moves without an event.
5. When the report is ready: Auditor reads "done", the receipt shows the date and only measured counts. Press "Share the receipt": a `/share/…` link appears (and is copied). Open it in a private window, signed out: the report loads.
6. "Read the full report" shows the classic report below the receipt (stage off; with the stage on see the stage steps below).
7. Teammates and Inbox open from the rail (desktop) or the tab bar (phone width). Inbox shows "Inbox zero" or the open requests; "Review" opens the approve-or-decline dialog.
8. "All tools" opens the classic workspace with a "Back to Orbit" button; "Switch to classic" turns Orbit off on this device (`?orbit=1` brings it back).
9. Production check: `/api/health` there has `orbit: {enabled: true, since: "2026-12-10"}`. An account created before that day keeps the classic app unless it opens `?orbit=1`; a guest sees the landing page.

## Approval rules (Track TM3, `ORBIT_RULES`)

Off everywhere until the owner turns it on, after migration 0073 is applied to that environment (the slice writes the migration; it does not run it).

1. Flag off: `/api/health` has `orbit.rules: false`. `GET /api/projects/<id>/action-rules` answers exactly as a path with no route (401 signed out) and Inbox has no Rules panel. Agent approvals behave as before (only destructive tools ask).
2. Apply `migrations/0073_project_action_rules.sql` to staging (the flag must never be on before this has run: tool calls are refused with `rules_unavailable` while the table is missing), set `ORBIT_RULES` to "true" for that deploy only, and check `/api/health` shows `orbit.rules: true`.
3. Sign in, open Inbox: the Rules panel lists six rows (Read and audit, Draft a fix, Publish to your website, Spend paid credits or ad money, Send email or messages, Delete anything). Read and draft offer Allow, Ask me first and Block; publish, send and delete offer only Ask me first and Block, and spend offers "Ask when your budget is reached" and Block. Tab to a row and use the arrow keys: the choice changes and "Saving…" appears.
4. Set "Send email or messages" to Block, reload: it stays. Set it back to Ask me first.
5. Go offline and change a row: the control goes back and a message says the rule is back to its old choice.
6. With an MCP host (or `curl` to `/api/mcp`) call `set_project_monitor` for that project: the answer is one sentence ("Luminara asks to change your project checks and email digest on ...") with one approval link, and `structuredContent.card` is an approval card. Approve it in the app, ask again with the same details: it runs once. Ask a third time: it asks again.
7. Set Send to Block and call the same tool: "Blocked: this project's rules do not allow send actions", and no new request appears in Inbox.
7b. Account-wide: set Delete to Block on one project and call `memory_forget`: it is blocked and no request appears. A padded `projectId` (leading space, trailing newline) is blocked the same way.
7c. Spend: with the default rule a research call runs as before (no new approval); set Spend to Block and it is refused.
8. Rule writes by an agent or by workspace staff: `curl -X PUT .../api/projects/<id>/action-rules` with an API key or `lm_hab_` token as Bearer answers 403 `RULES_OWNER_ONLY` (staff get the same); the same token can `GET`. Each refusal appears as `project_action_rule_denied`.
9. Audit: `GET /api/enterprise/audit-logs` (admin) lists `project_action_rule_change` rows with the old and new mode.
10. Tests: `npx vitest run tests/orbitRules.test.ts tests/orbitRulesPanel.test.ts tests/mcpActionMap.test.ts tests/mcpGovernance.test.ts tests/orbitShell.test.ts`.

## Orbit stage (TM1.5)

Worker var `ORBIT_STAGE` (`"true"`/`"false"`). Staging: on. Top level and production: off. It is in `PREPROD_GATED_FLAGS`, so turning it on in production is its own change. `/api/health` shows `orbit: { enabled, since, stage }`; `stage` is true only when the shell is on too. Off: Orbit is exactly TM1.

| Piece | What it does | Where |
|---|---|---|
| Stage | Planet horizon, crew in orbit, one speech line per teammate from real audit events or open requests (Coach has no source, so no line). While an audit runs the working teammate's line is Home's one status line; the step count is the Work panel's (or the strip's below 1280px), not the stage's | `Stage.tsx`, `orbitStage.ts` |
| Comet | Plays once when the audit's events move from Auditor to Fixer; nothing else triggers it; not drawn in Calm mode | `Stage.tsx` (`Comet`), `liveHandoff` |
| Command bar | Pill with the answering teammate's face; chips `/audit a competitor` (audits the pasted site), `/fix the top issue` (All tools), `/plan my week` (classic chat), `/watch live` (opens and focuses the Work panel). Before the first audit the bar is the audit field: a visible "Give Auditor your website" label with one sentence on what the audit does (Home only; on Teammates and Inbox the bar stays the small command bar), the placeholder `yourbusiness.com`, a larger field and a "Start the audit" button, with the chips under it. After the first audit the label is for screen readers only, the button reads "Send", and the chips sit above the field and show only while the bar has focus. A site carried by a bot link is already in the field. No voice (D6), no `@teammate` (no threads yet) | `CommandBar.tsx`, `orbitCommands.ts` |
| Live panel | Big numeral and the current step typed with a caret. Under it the run is told as four chapters, one per audit step: a still dot for how the step stands (done, in progress, stopped here, not started), one sentence counted and quoted from that step's own events (who sent them, how many, how many failed or carried evidence, and the latest message word for word), one relative time ("just now", "3 min ago") in place of a clock time on every line, and the raw lines behind "Show detail". A step with no events says so. Lines carry a small still mark for who sent them | `WorkPanel.tsx`, `WorkStory.tsx`, `orbitStory.ts` |
| Week tiles | "This week, together", drawn once, on Home at every width (never in the Work panel): fixes marked done (ticked in this browser only), audits run and AI answers checked in the last seven days, from the audit history and findings board already on the account. No rows: "not measured"; with the history synced and no audit this week, audits and answers say "none yet" | `OrbitStageHome.tsx`, `WeekTiles.tsx` |
| Report screen | "Read the full report" opens Orbit's own report in place of Home: what was measured (the run's citation and page health lines and pages read; a value the run did not measure reads "not measured"), then the findings with the evidence sentence and where it came from ("Your next fix" first, five shown and the rest behind "Show N more findings", then a fix for each AI crawler file whose check failed, and checks the evidence review could not support named as not measured), then the sources that name the audited site. It draws only data the audit handed over when it settled: the model's written report text is not drawn here. "Draft a fix in the classic workspace" says it leaves Orbit. "Back to Home" returns focus to "Read the full report". The classic audit engine stays mounted and hidden (`data-classic="engine"`) and is never shown with the stage on; "See what happened" on a run with no report opens the Work panel | `ReportView.tsx`, `orbitReport.ts`, `orbitReport.css`, `OrbitShell.tsx` |
| Result in view | When an audit settles with Home open, the result card (the receipt, or "could not finish a report") scrolls to the top of the page area, clear of the command bar, and its heading takes focus. Once per audit. Focus is left alone while the Work panel sheet or a review dialog is open, or while you are typing in a field; the card still scrolls into view. If another place was open, it happens when you come back to Home. "Audit another site" and then a second audit does it again for the new result. With the stage on the result area is not a second live region: the stage's own line says "The report is ready." | `OrbitShell.tsx`, `orbitLayout.ts` (`showResult`, `mayTakeFocus`) |
| Motion | Auditor at rest on the stage breathes (the only endless animation, one element; every other resting mark is still, and nothing in the Work panel's chapters or lines moves); working gestures; needs you bobs 3 times then a still ring and count; done glows twice. Calm mode switch in the rail, or behind "Account" in the top bar (stored in `lx_orbit_calm`); `prefers-reduced-motion` does the same | `orbitStage.css`, `orbitMotion.ts` |
| Layout below 1280px | The Work panel is not part of the page. While an audit runs or has a result, a one-line strip under the top bar says how it stands ("Auditing acme.com · 2 of 4 steps") and opens the panel: a bottom sheet on phones, a side drawer from 640px (always a bottom sheet inside Telegram). Esc, "Close" or a press outside closes it and focus returns to the strip. Below 1024px the top bar is one row: the brand and an "Account" button that lists Calm mode (a switch), All tools, Switch to classic and Log out. From 640px to 1023px the places sit in the top bar and there is no tab bar (not inside Telegram). From 1280px the panel is docked beside the page and the account actions are listed in the rail | `WorkSheet.tsx`, `AccountMenu.tsx`, `orbitLayout.ts`, `orbitStage.css` |
| Seal | Draws once on the receipt: the day and the checks (pages read plus sources cited), only when measured | `ReceiptCard.tsx` |
| Decision cards | Open requests on Home. Details load first (the Worker's own wording, the site and the details the agent sent, in a bounded scrollable block); "Ship it" is disabled until they are on screen and for a request too long to show in full (Show me first or Not this one only); "Ship it" approves, "Show me first" opens the approval dialog, "Not this one" denies. Publish, spend, send, delete and anything that acts on a site: a button naming the target, then a confirm step. No swipe. The confirm step is its own block that takes focus and ignores taps for 600 ms, so a double tap cannot skip it. A decided card stays until "Got it" | `DecisionCard.tsx`, `orbitDecisions.ts` |

Steps (staging, signed in with Orbit on):

1. `curl -s "https://staging.luminarasuite.com/api/health?cb=$(date +%s)"`: `orbit.stage` is `true`. On production it is `false`.
2. Home shows the stage with Auditor saying "Give me your website and I will start." Home has one text field and no separate form: the command bar reads "Give Auditor your website" with the example `yourbusiness.com`. Press "Start the audit" with the field empty: one line under the field says what to do and nothing starts. Paste a site and press "Start the audit": on Home the only sign of the run is the working teammate's line on the stage (no status card, no step count under the planet); the numeral counts and the current step types in the Work panel. When the events move to Fixer, one comet crosses.
3. While the audit runs, the Work panel (or its sheet on a phone) shows four chapters. Each started chapter has one sentence, one relative time and a "Show detail" control; open one: the raw lines are there with a small still mark each and no clock times, and the control reads "Hide detail". Check a sentence against its lines: the count, any "failed" and the quoted latest message match. Nothing in the panel loops; the only thing on any screen that moves without end is Auditor breathing on the stage while at rest. "This week, together" is on Home once, at every width, and not in the Work panel. Its tiles read "not measured" on a fresh account, and numbers once audits or done fixes exist.
4. Press "Calm mode" in the rail (below 1024px: "Account", then "Calm mode"): nothing moves. Reload: it is still on. With the OS "reduce motion" on, nothing moves either.
5. When the report is ready the receipt scrolls to the top of the page area, above the command bar, and its heading has focus (press Tab: the next stop is "Share the receipt"). The seal on the receipt draws once and shows the day. Repeat with the Work panel sheet open on a phone: the receipt is in view behind the sheet and focus stays in the sheet. Press "Read the full report": Home is replaced by the Orbit report (black and gold, no classic report anywhere on the screen), focus is on "What Auditor found on <site>", and the order is What was measured, Top findings, Sources. Compare each measured value and finding with the classic workspace's report for the same audit: same words, and anything not measured says "not measured" (a measured line the run marked not measured shows only "not measured" here, without the count the classic card prints beside it). Press "Back to Home": the receipt is back and focus is on "Read the full report". In the browser's inspector the element with `data-classic="engine"` keeps its `hidden` attribute the whole time.
6. With an open agent request, Fixer shows "needs you" with the count and a card appears. "Ship it" is disabled until the details load. For a site-changing tool it asks again naming the site. A failed send shows the error and keeps the buttons.
7. Phone width (375 by 812): the top bar is one row. Start an audit: a one-line strip appears under the top bar and the page keeps most of the screen (measured in a local build with no network: 597 of 812 px, 74%). Press the strip: the Work panel opens as a bottom sheet; Esc or "Close" closes it and focus is back on the strip. The command bar's chips are hidden until you focus the bar.
8. About 650px wide: Home, Teammates and Inbox are in the top bar, there is no tab bar, and the strip opens the panel as a drawer from the right. At 1100px the rail is back on the left and the strip sits above the page. From 1280px the panel is docked and there is no strip.
9. Set `ORBIT_STAGE` to `"false"` (or open production): Home is the TM1 crew row, no command bar, no tiles, and the layout is the TM1 layout at every width.

Notes:

- Fixer shows "needs you" (with the count) for any pending agent request, whatever tool it came from, and a request outranks whatever Fixer is doing in an audit.
- The live line for screen readers changes only when a teammate's state, the count waiting, a hand-off or the run's ending changes; step text is never announced.

## Telegram (TM2)

Worker var `ORBIT_TELEGRAM` (`"true"`/`"false"`). Top level and production: `"false"`. Staging: `"true"`. It is in `PREPROD_GATED_FLAGS`. `/api/health` shows `orbit: { enabled, since, stage, telegram, android }`; `telegram` is true only when the shell is on too. Off: the Mini App and the bot behave exactly as before (a callback tap is ignored; `/home` and `/approvals` answer "Unknown command").

**Account age (decision).** On the web Orbit goes to accounts created on or after `ORBIT_SHELL_SINCE`. A Telegram session does not carry the account's creation time (the signed session holds the Telegram id, name and expiry only), so inside the Mini App the two flags alone decide and `since` does not apply: with `ORBIT_SHELL` and `ORBIT_TELEGRAM` on, every signed-in Mini App user gets Orbit. `?orbit=0` opts a device out and `?orbit=1` opts in (never past the flags). Turning `ORBIT_TELEGRAM` on in production therefore moves existing Mini App users too: Telegram has no account-age rule, so every signed-in Mini App user changes to Orbit at the same moment, not only new accounts. Plan that release for the whole Mini App audience.

`/home` and `/approvals` are not in the bot's command menu (the list Telegram shows when you type a slash). They are listed in `/help` only while the flag is on, and answer "Unknown command" while it is off.

### Mini App

| Piece | What it does | Where |
|---|---|---|
| Orbit in the Mini App | The Orbit phone layout (top bar, page, tab bar). The classic header and `TelegramBottomNav` do not render inside Orbit; outside Orbit nothing changes | `App.tsx` (Orbit branch), `services/orbit/orbitFlag.ts` |
| Safe areas | Top, sides and bottom use Telegram's `--tg-viewport-safe-area-inset-*` plus `--tg-viewport-content-safe-area-inset-*`, falling back to `env()`; the tab bar (and so the command bar above it) clears the home indicator. The Work panel sheet is drawn above the page, so it clears Telegram's bars, the sides and the home indicator with the same insets | `components/orbit/orbitTelegram.css` |
| Colours | Header, background and bottom bar colours come from `TELEGRAM_THEME_FALLBACK` (shared tokens). Orbit stays black and gold whatever the Telegram theme is | `services/telegram/tma.ts` |
| Motion | At most one character moves: the one working, else the one that needs you; the rest are still. Calm mode (behind "Account" in the top bar) stills that one too | `orbitTelegram.ts`, `orbitTelegram.css` |
| Stars only | Upgrade prompts open the same paywall as the classic Mini App (Stars, no card or TON tab); the receipt's public report link opens through the SDK's link API; no Orbit file links to a checkout | `App.tsx`, `ReceiptCard.tsx`, `tma.ts` |
| Bot buttons | `?orbit_open=work` (Watch) opens the Work panel; `inbox` and `home` open those places; `classic` opens the classic workspace (with `startapp=dashboard`). `?mcp_approval=<id>` opens the approval view as before | `useOrbitShell.ts`, `orbitTelegram.ts` |
| Switch to classic | Turns Orbit off on this device and returns to today's Mini App with its bottom nav; `?orbit=1` brings Orbit back | `OrbitShell.tsx` |

### Bot

| Piece | What it does | Where |
|---|---|---|
| Cards | Each card kind as one HTML message with an inline keyboard. Approval: "Show me" (opens the Mini App on that request) and "Not this one" (decline). **There is no approve button**: approving happens in the signed-in approval view. Progress: "Watch". Result: "Open" and "Share" (only when the card holds a luminarasuite.com link). Suggestion: "Do it" and "Not now". Question: a sentence, no buttons (no answer route yet) | `worker/telegramCards.ts` |
| `/home` | The account's current cards from the same reader as `GET /api/activity`, at most five messages (with more than five: four cards and a note), six a ten minutes per person. A Telegram user the app has never seen is asked to open the app first | `worker/telegramOrbit.ts`, `worker/orbitActivity.ts` |
| `/approvals on` or `off` | Opt in to one message when an agent asks for your OK. Default off, stored in KV (`orbit:tgpush:<accountId>`). One account has one opted-in Telegram login at a time: turning it on from another login replaces the first. The key lasts 90 days, renewed each time a push is delivered or `/approvals on` is sent, and is removed when Telegram answers that the bot was blocked (403) or the chat was not found (400). At most 5 pushes per account per hour; over that, one note an hour ("More requests are waiting. Open the app to see them.") and nothing more; creating the request is never held back. The push names the teammate and the kind of action only; the details are behind "Show me" | `worker/telegramApprovalPush.ts` |
| Text safety | Every dynamic string on a card, a push and a decline outcome has a zero-width space inserted after a full stop between two letters or digits, after `@` and `#`, and after a `/` that starts a word, so Telegram does not turn card text into a link, a mention, a hashtag or a command. Sentences that end in a full stop are unchanged; button labels and button URLs are untouched. A message is cut at 4096 characters with an ellipsis, and each `/home` card is sent on its own so one bad card cannot hide the rest | `worker/telegramCards.ts`, `worker/telegramOrbit.ts` |
| Decline | "Not this one" declines only when the tapping Telegram user is linked to the account that owns the request, the request is pending and it has not expired. Anyone else, a replay, an expired or an already decided request changes nothing and the answer says so; a success edits the message to the outcome and writes the `mcp_action_deny` audit row | `worker/telegramOrbit.ts` |

Steps (staging, a Telegram test account you own; none of this was run in a real Telegram client when it was built):

1. `curl -s "https://staging.luminarasuite.com/api/health?cb=$(date +%s)"`: `orbit.telegram` is `true`; on production `false`.
2. Open the staging bot's Mini App, signed in. You get Orbit's phone layout: no classic bottom nav, no classic header; the tab bar clears the home indicator. In fullscreen the top bar clears Telegram's own header.
3. Start an audit from Home. At most one character moves. Press "Account" in the top bar, then "Calm mode": nothing moves. Press the strip under the top bar: the Work panel sheet stays clear of Telegram's header and the home indicator.
4. Finish an audit and press "Share the receipt": the link opens through Telegram's link API. There is no checkout, card or TON link anywhere in Orbit; hit a free-plan limit and "See plans" opens the Stars paywall.
5. "Switch to classic": today's Mini App with its bottom nav. Open the app with `?orbit=1` to return.
6. In the bot send `/home`: your open requests, running audit and latest finished audit as cards (or "Nothing needs you right now"). "Show me" on a request opens the approval view in the Mini App; approve or decline there.
7. Send `/approvals on`, then have an agent call a tool that needs approval (the MCP `prepare_cms_mcp_call`): one message arrives naming the teammate and the action only. "Not this one" declines it and edits the message; tap it again: "Already decided. Nothing changed." Send `/approvals off`: the next request sends nothing.
8. Link check (needs a real Telegram client, not run when this was built): have an agent request an action on a project whose domain is `example.com`, and a card text with `@name`, `#tag` or `/start`. Look at the message: none of them should be underlined or tappable, and the text should read normally (the zero-width space is invisible). The decline tap works only in the private chat with the bot; a tap in any other chat changes nothing.
9. Cap check: create six different requests within an hour with `/approvals on`: five pushes and then one "More requests are waiting" note; the seventh sends nothing. The requests themselves are all in the app.
10. Set `ORBIT_TELEGRAM` to `"false"`: the Mini App is classic again, `/home` is an unknown command, a button tap does nothing.

## Android switch (`orbit.android`)

Worker var `ORBIT_ANDROID` (`"true"`/`"false"`). Staging: `"true"`. Top level and production: `"false"`. It is in `PREPROD_GATED_FLAGS`, so turning it on in production is its own change. `/api/health` shows `orbit.android`: true only when `ORBIT_ANDROID` and `ORBIT_ACTIVITY` are both on (the app draws the activity feed, so it needs the route). It does not depend on `ORBIT_SHELL` and there is no account-age day. The Android app is not wired to read it in this change.

1. `curl -s "https://staging.luminarasuite.com/api/health?cb=$(date +%s)"`: `orbit.android` is `true`; on production `false`.
2. Set `ORBIT_ACTIVITY` to `"false"` on staging: `orbit.android` is `false` again. Set it back.
