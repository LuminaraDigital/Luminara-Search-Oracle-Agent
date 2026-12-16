# Changelog

Notable changes, newest first. Dates are when a change reached staging; production follows
the owner's release.

## Unreleased (staging)

### Orbit clean-up (stage only, `ORBIT_STAGE`)

- Phone and mid-width layout. Below 1280px the Work panel is no longer a row under the page: a one-line strip shows while an audit runs or has a result, and opens the panel as a bottom sheet on phones and a side drawer from 640px (Esc or "Close" closes it and focus returns to the strip). On phones the top bar is one row, with Calm mode, All tools, Switch to classic and Log out behind one "Account" button; Calm mode is still a switch. From 640px to 1023px the places sit in the top bar. The command bar's chips show before the first audit and after that only while the bar has focus. With the stage off nothing changes.
- One place to type a website. With the stage on, Home no longer has its own "Give Auditor your website" form next to the command bar: before the first audit the command bar is the audit field, with that label shown, the example `yourbusiness.com`, a larger field and a "Start the audit" button. After the first audit it is the command bar again ("Send"). A site carried by a bot link lands in that field. With the stage off the Home form is unchanged.
- The result is always in view. When an audit settles with Home open, the result card scrolls to the top of the page area, clear of the command bar, and its heading takes focus (once per audit; focus is left alone while a sheet or dialog is open or while you are typing). "This week, together" is drawn once, on Home at every width, and no longer in the Work panel. While an audit runs, Home has one status line, the working teammate's line on the stage: the "Auditor is on" card and the step count under the planet are gone with the stage on, and the count stays in the Work panel and the strip. With the stage off nothing changes.
- An Orbit report screen. With the stage on, "Read the full report" opens the finished audit in Orbit's own design in place of Home, instead of showing the classic report inside Orbit: what was measured, then the findings with their evidence, then the sources. It draws only what the audit handed over as data (its measured lines, the findings on the board, its AI crawler file checks and its sources), with the classic report's own wording rules; a value the run did not measure reads "not measured", and the model's written report text is not drawn there. "Draft a fix in the classic workspace" says it leaves Orbit. The classic audit engine stays mounted and hidden for the whole run, and "See what happened" after a run with no report opens the Work panel. The Instant Audit's settle callback now also carries the run's findings, measured lines and crawler file checks. With the stage off nothing changes.
- The Work panel as a story. With the stage on, the panel's long list is told as four chapters, one per audit step: how the step stands, one sentence counted and quoted from that step's own events, one relative time in place of a clock time on every line, and the raw lines behind "Show detail". Lines carry a small still mark for who sent them. The resting "breath" now plays only on Auditor on the stage, so no screen has more than one endless animation and no log row has any. With the stage off the panel is the same flat list as before.
- Review fixes for the clean-up above. The Orbit report lists only what this audit itself found (older rows the board keeps for the site are left out; a fix marked done before and found again says so; findings that could not be read say "not measured"), a fix set aside has its own tag, and the receipt button reads "See what Auditor found". A settled result waits while someone is typing, closing the Work sheet always hands focus back, and a tap on the sheet's own padding no longer closes it. Without the stage, the audit box keeps its website after "Audit another site" again.
- Two more stage fixes. A Work sheet that is open when the window widens past 1279px hands focus back as on a close, and coming back to Home after leaving it with the report open shows the receipt, not the report. With the stage off nothing changes.

### Scoped API keys, `luminara` Edge relay, Stripe verification, Device OAuth & opt-in flywheel

- **Scoped `lm_live_*` API keys & free/paid tier quotas (`migrations/0062_api_keys_scopes_and_usage.sql`):**
  Added granular key scopes (`mcp:free`, `inference:free`, `inference:invoke`, `tools:managed`, `seo:audit`),
  optional key expiration (`expires_at`), per-key RPM overrides (`20` Free / `60` Starter / `180` Growth /
  `600` Agency), and optional monthly USD spend caps (`monthly_budget_cents`). Validated paid `lm_live_*` keys
  use `WeakMap` per-request caching (`resolveRequestApiKey`) and bypass generic IP caps while invalid/anonymous
  traffic stays locked behind Worker IP limits. Updated `/api/mcp` (`resolveMcpUser`, `mcpServer.ts`) to enforce
  `lm_live_*` scopes, per-key RPM, and monthly budget ceilings.
- **`luminara` Edge Gateway relay & token/SSE metering (`worker/providerRelay.ts`, `worker/budgets.ts`):**
  Added the first-class `luminara` provider target forwarding `Authorization: Bearer <LUMINARA_EDGE_SERVICE_TOKEN>`
  + `X-Luminara-Service-Caller: luminara-suite` to `LUMINARA_EDGE_URL`, injecting `stream_options.include_usage`
  on upstream streaming chat completions, metering JSON and SSE token usage + non-chat paid relays (`tavily`,
  `firecrawl`, `exa`, `dataforseo`, `gemini`, `typesafe`) into `cost_events`, summing sub-cent microcents accurately,
  and returning HTTP `402` (`PLAN_BUDGET_CAP_REACHED` / `API_KEY_BUDGET_CAP_REACHED`) when monthly hosted caps exhaust
  (Starter USD 15, Growth USD 50, Agency USD 150). BYOK (`x-provider-key`) records zero hosted spend.
- **Stripe API hardening & return verification (`worker/stripePayment.ts`, `PaymentReturnNotice.tsx`, `ApiKeysTab.tsx`):**
  Pinned `STRIPE_API_VERSION = '2024-06-20'`, added `Idempotency-Key`, `client_reference_id`,
  `allow_promotion_codes`, `invoice_creation[enabled]`, `GET /api/stripe/session-status`, and
  `GET /api/billing/summary` (protected in `PROTECTED_API_ROUTES`), plus Plan & Monthly Runway visualization,
  scope/expiry/cap controls, and reveal-once `curl` snippets in `ApiKeysTab.tsx`.
- **RFC 8628 Device Flow & CLI login (`migrations/0064_device_oauth_redemptions.sql`, `worker/deviceOAuth.ts`, `DeviceApprovePage.tsx`, `deviceAuthCli.ts`):**
  Added `/api/oauth/device/{code,lookup,approve,token}` (`XXXX-XXXX` user code, SHA-256 hashed KV records with
  `>=60s` TTL and atomic D1 single-use claim in `device_oauth_redemptions` + full grant-lifetime KV lock, App Check
  exemptions on headless `code`/`token` endpoints), `/device` React approval UI (`AppView.DEVICE_APPROVE` with
  disallowed-scope submit blocking), and `node services/harness/standaloneCli.ts login|status`.
- **Opt-in clean-room trajectory flywheel (`migrations/0063_training_consent_and_trace_refs.sql`, `worker/trainingFlywheel.ts`, `TrainingConsentCard.tsx`):**
  Strictly OFF by default (`GET`/`PUT /api/privacy/training-consent`). Blocks BYOK calls, provider fallbacks, and
  closed third-party models; canonicalizes open-teacher casing (`microsoft/Phi-4-reasoning*`), forwards redacted
  tool definitions, strips Qwen control tokens recursively across messages/tools, applies 2-pass PII + Bearer JWT +
  nested JSON (`<tool_call>`, `function.arguments`) redaction across JSON and SSE completions; emits
  `data_policy_v5.py`-compatible `provenance` rows; cascades GDPR export & deletion across D1 and
  `TRAINING_TRACES_R2` (preserving D1 refs if R2 deletion is unavailable); and hardens `/api/mcp` tiered RPM
  (`api_key` bypass of fixed 60 RPM ceiling, `mcp:free` requirement, cross-credential `checkPlanMonthlyCap`) and
  sub-cent `microcents_billed` budget reservation checks.
- **Full Archy CLI runner & staging remote verification (`scripts/run-cli.mjs`, `scripts/resolve-worker-ts.mjs`, `services/harness/standaloneCli.ts`, `package.json`, `docs/verify/unified-api-flywheel.md`):**
  Added `npm run cli -- <group|login|status>` via `scripts/run-cli.mjs` (Node `--experimental-strip-types` fast-path
  for `login`/`status`, on-the-fly `esbuild` bundling for full Archy `commandRouterService` TS enums and barrel
  exports), updated `resolve-worker-ts.mjs` to probe `.ts`/`.tsx`/`/index.ts`/`/index.tsx` cleanly, added
  headless `localStorage` shim and fail-closed flag validation in `standaloneCli.ts`, merged remote
  `origin/feat/unified-api-flywheel` cleanly (`5e59aeca` -> `tests/checkReleaseMerge.test.ts`), and confirmed
  D1 migrations (`0062`-`0064`), `/api/oauth/device/code`, `/device`, and `npm run smoke:staging` are live on
  https://staging.luminarasuite.com.

### Page fetch moved to the current Firecrawl API

- Audits could not fetch pages and ended with "could not finish a report", because the page-fetch provider (Firecrawl) retired the old version of its API and now answers those calls with an error. Page fetch, site mapping and crawling now use the current version (v2). Page fetches and crawls ask Firecrawl for the page as it is now, never a copy cached in the last two days, so a re-run right after a fix sees the fix. One small difference: a crawl limits how deep it goes by URL path length instead of link hops, plus a link-hop cap on hosted keys. Hosted crawls forward only the crawl options the app uses. If Firecrawl ever refuses a call again, the audit still says the page fetch did not run, and does not report an empty page as read.

### Fixes

- The Orbit receipt's "Sources cited" number, and the check count on its seal, now count only the sources the report lists (web links that name the site or brand). They counted every source the audit returned, so the receipt could state more sources than the report showed. A run with no such source states no source count.
- Home no longer says "Your account history did not load" on a fresh page load when nothing failed. The week tiles asked for the saved audits before the account's workspace was ready and never asked again; they now wait for it, then ask once.
- A tab left open across a release now reloads itself once when it next opens Orbit, instead of showing "Something went wrong". The app already did this for a missing script; it now does it for a missing stylesheet too.

### Orbit clean-up (one pass over the merged Orbit work)

- Confirm step on Home follows the action type the server sends, not the tool's name. An approval for a read or draft action is one tap; publish, spend, send and delete actions, and anything the app cannot classify, ask for the second, named confirm. As a result some draft actions (for example saving a report or creating a project) lost the second step, and the paid lookups (domain overview, SERP results, backlinks, visibility snapshot, page speed) gained it.
- One set of words for each agent action, with the same teammate everywhere. The MCP approval sentence now names the teammate (Fixer, Auditor, Coach or Luminara) and says what the action does in plain words, instead of "Your connected agent asks to run <tool name>". Telegram pushes and the "Not this one" reply read the same way. The desktop tray names Auditor for hosted-browser actions and Coach for memory proposals, as Telegram already did, and Inbox questions for six more actions read in plain words.
- A cost above 1,000,000 in a Telegram card now reads "not measured", as it already did in the card's one-sentence form.

### Approval rules per project (Track TM3)

- Behind `ORBIT_RULES` ("false" in every environment; needs migration 0073 first). Each project can set, per action type (read, draft, publish, spend, send, delete), whether a connected agent may act alone (Allow), must ask the owner (Ask) or is refused (Block). Defaults with the flag on: read and draft allow; publish, send and delete ask; spend asks when your budget is reached (calls run until the account budget ceiling, then the existing approve-once request appears; a call that bills nothing never asks; the only new power for spend is Block). Publish, spend, send and delete can be set to Ask or Block, never Allow, and a stored Allow for them is read as Ask. A rule only ever makes a decision stricter: destructive tools still ask, a paid tool without a subscription is still refused, and approvals stay single-use and bound to their arguments. If the rules cannot be read (a missing table or a database error) with the flag on, the tool call is refused with a retryable error (code `rules_unavailable`), no approval request is made and nothing runs; do not turn the flag on before migration 0073 has run. With the flag off no rule is read. A rule also covers account-wide actions of its type that name no project (for example forgetting a saved memory): the strictest rule across your projects applies. Ids in a call (project, report, domain) are trimmed once before any check, whatever the flag says; the handlers already trimmed them, so results do not change. A failed project lookup while resolving a rule is refused like a failed rules read. The approval request detail (`GET /api/mcp-action-requests/:id`) gains `actionType`, a label for clients that changes no decision and is present with the flag off too. One change applies whatever the flag says: an approval is now used up only when the call actually runs (before, a call refused by a later check still used it up). Denied rule changes are logged at most once a minute per person, project and reason.
- New map from every MCP tool to its action type (`worker/mcpActionMap.ts`, tested against the catalogue), `project_action_rules` table (`migrations/0073_project_action_rules.sql`, written but not run), `GET,PUT /api/projects/:id/action-rules` (only the account owner writes, staff and client logins read, agent tokens read only; a change and its audit entry commit together, refusals are logged; rules are deleted with their project and on account erasure) and a Rules panel above the Inbox list.
- With the flag on, an MCP approval answer also carries the validated Approval card in `structuredContent.card`, and its text is one sentence plus the one approval link. Existing fields are unchanged. `/api/health` shows `orbit.rules`.

### Android Orbit screens (Track TM5)

- A new Android UI in Compose: Home (needs you, working now, done, suggested), Teammates (Auditor,
  Fixer, Coach as drawn gold characters with four states) and an Inbox that shows approval requests
  as a deck. Swiping a card only skips it; approving needs the full redacted details on screen, and
  publish, spend, send and delete need a second, named confirm. It is off by default: the app reads
  an `android` flag inside `orbit` on `/api/health` and keeps today's screens when it is missing,
  false or unreachable. "Tell me when something needs my OK" in the Inbox turns on a periodic
  check and a private notification (teammate and action type only; nothing on the lock screen);
  notification permission is asked only from that switch. The Worker does not send the `android`
  flag or `/api/activity` yet, so nothing changes for anyone until it does.
- Review fixes: a "You" entry opens Settings (sign out, privacy, keys, plan) from Orbit, with
  "Use the classic app" and a way back ("Try the new look"); shared links, Profile, Memory and
  Enquiries open from Orbit. A signed-in cold start shows a plain black screen until the switch is
  known (4 seconds at most, then the last known value). Signing out ends approval checks. Requests
  already decided or expired leave the deck with "Already handled or expired." Swiping sideways no
  longer blocks scrolling, the keyboard no longer covers fields, and the Inbox switch, errors and
  disabled Approve button are read out by screen readers. Requests to override a spend budget are
  decided on the web, not in the app.
- Structure review: one mode decision (`OrbitGate`), a plain navigator with tests, the approval
  type now comes from an optional `actionType` on the request details (no tool names in the app;
  until the Worker sends it every approval needs the confirm), one place ends approval checks when
  the session ends, sealed states for the Inbox, and screens split into smaller files. Evidence
  links are checked with OkHttp. The Kotlin token and card outputs lost unused aliases; the web and
  Telegram outputs are unchanged.

### Orbit on the desktop: tray, notifications, shortcut (Track TM4)

- Every desktop user gets this with the next desktop build; no server switch controls it.
- The Windows and macOS app shows a tray icon with the number of approvals waiting, "Open
  Luminara", a "Launch at login" checkbox (off by default) and Quit. A new approval
  raises one native notification naming only the teammate and the action (at most three at a time,
  then one summary line); clicking it opens the approval. Approvals that existed on load are never
  announced, and sign-out or a reload empties the tray and badge. `Ctrl+Shift+Space`
  (`Cmd+Shift+Space` on macOS) brings the window forward and focuses Orbit's first text field; it is
  skipped silently if another app owns it. On macOS the tray or shortcut reopens a closed window. The web app reports waiting approvals through a validated
  `window.luminaraDesktop.setNeedsYou` bridge that does nothing in a browser. The shell's security
  checks are unchanged. Guide: `docs/desktop.md`.

### Orbit in Telegram (Track TM2)

- The Orbit phone layout inside the Telegram Mini App, and the bot sending cards, behind the new Worker flag
  `ORBIT_TELEGRAM` (on in staging, off in production and by default; `/api/health` `orbit.telegram`, true only
  while the shell is on too). Off, the Mini App and the bot behave exactly as before.
  Account age cannot be read in a Telegram session, so inside the Mini App the flags alone decide (no
  `ORBIT_SHELL_SINCE` rule); `?orbit=0` and `?orbit=1` still work. Inside Orbit the classic header and bottom nav
  do not render. Telegram's safe areas are respected, the chrome colours come from the shared tokens, only one
  character moves at a time, and upgrade prompts open the Stars-only paywall.
- Bot: `/home` sends the account's current cards (the same reader as `/api/activity`, at most five messages);
  `/approvals on|off` opts in to one message when an agent asks for your OK (default off; it names the teammate
  and the action only). Approval cards have "Show me" (opens the signed-in approval view) and "Not this one"
  (declines, only for the linked owner of a pending request). There is no approve button in the bot. No
  migration. Verify: `docs/verify/orbit.md`.
- Review fixes: approval pushes are capped at 5 per account per hour (then one "More requests are waiting" note
  an hour); the Mini App waits for the health answer instead of flashing the classic app; card text cannot turn
  into links, mentions, hashtags or commands in Telegram; the bot's decline and the web's deny share one rule
  step (`worker/denialRule.ts`); the push opt-in lasts 90 days and is removed when the bot is blocked or the
  chat is gone; a decline tap needs a private chat; messages are cut at 4096 characters and each `/home` card is
  sent on its own.
- New Worker flag `ORBIT_ANDROID` (staging on, production and default off): `/api/health` `orbit.android` is true
  only with `ORBIT_ACTIVITY` on too. The Android app does not read it yet.

### Orbit stage (Track TM1.5)

- The rest of the Orbit design on web, behind the new Worker flag `ORBIT_STAGE` (on in staging, off in
  production and by default; shown only while Orbit itself is active, `/api/health` `orbit.stage`):
  a mission-control Home (planet horizon, the crew in orbit, one speech line each from real audit
  events and open requests), a command bar with the moves that work today, "This week, together"
  tiles in the Work panel (a tile with no stored rows reads "not measured"), character motion with
  a Calm mode switch, a receipt seal that draws once, and decision cards on Home ("Ship it", "Show
  me first", "Not this one"; anything that publishes, spends, sends, deletes or acts on a site asks
  twice). The comet fires on a real Auditor to Fixer hand-off in the audit's events. With the flag
  off Orbit is exactly as before. Verify: `docs/verify/orbit.md`.

### Orbit activity feed (Track TM)

- New `GET /api/activity?project=&limit=`: the cards Orbit Home shows, built only from rows that
  already exist (no new table, no migration, read-only). Approval cards come from pending
  requests, Progress and Result cards from audit runs, Suggestion cards (at most three) from this
  week's open decision and unshipped prepared drafts. A value that is not stored is `null`
  (read as "not measured"), never 0. Question cards have no stored source yet, so none are sent.
  Behind `ORBIT_ACTIVITY`: on in staging, off in production; off answers 404. Android, the
  Telegram bot and the Mini App render what it returns in later slices.

### Shared tokens and cards (Track TM0b)

- New top-level `shared/`: one `tokens.json` now generates the web colour and radius custom
  properties (`tokens.css` imports them; every value is unchanged), a Kotlin `OrbitTokens.kt`
  for the coming Orbit Android screens, and Telegram theme fallbacks. `shared/cards/` holds the
  five Orbit cards (Progress, Approval, Result, Suggestion, Question) as a versioned JSON Schema
  with generated TypeScript and Kotlin types, fixtures, `validateCard` and `cardToSentence` (one
  sentence and one `luminarasuite.com` link; a missing number reads "not measured"). Every card
  has an id and a creation time; the Worker builds cards and clients answer by id. Also the Orbit
  radii as shared tokens. Nothing user-visible changes. Regenerate with `npm run tokens:generate`
  and `npm run cards:generate`; tests fail when a generated file is stale. See `shared/README.md`.

### Memory trust tiers (Track MT, MT2 to MT5)

- Every saved memory fact and link records who saved it (`trust_tier`, `origin`; migration
  `0072_memory_trust_tiers.sql`, which fills in existing rows). The owner's memory list shows
  it, marks replaced and expired facts, and pages past 100 facts.
- The owner can Confirm a fact or rule an agent saved, from the Brand Memory panel or the rule
  list (`POST /api/memory/facts/:id/confirm`).
- `MEMORY_TRUST_WRITES` (staging on, production off): an agent can no longer change or delete
  a fact the owner saved, and text pasted or forwarded into chat is not stored as the owner's
  own words.
- `MEMORY_TRUST_LABELS` (staging on, production off): recalled facts tell the AI who saved them,
  web and audit text stays out of chat unless asked for, the owner's facts get reserved room,
  and only the owner's rules reach the prompt. With it off the prompts are unchanged.
- A saved fact is written before its search vector in both switch states, so a vector index
  error no longer loses the fact. Facts and links share one write path, and recall picks one
  style per request, so retiring either switch is a small deletion.
- Confirming or removing a rule finds its never-bring-up link by a shared key, including when
  the rule's target contains a bracket (rules saved earlier with a bracket in the target keep
  the old behaviour).
- With both switches off, a replace that loses a race with another replace of the same fact or
  link now returns an error instead of leaving two current rows.
- Staging only (`MEMORY_TRUST_LABELS` on, `MEMORY_RECALL_V2` off): keyword recall filters before
  taking its five lines, so left-out web lines no longer shrink the block.
- The Brand Memory panel reloads when you come back to its tab, so facts an agent saved from
  another app appear without a page reload.
- Two saves of the same memory at the same moment now leave one row (MT3b). The duplicate check
  sits inside each INSERT for facts, links, owner rules and chat-extracted facts; a save that
  meets a twin retries once and is treated as a duplicate under the usual tier rules. On staging,
  19 of 50 same-moment tries had made two rows (MT3-0).
- A planted-fact test (`evals/memory-trust/`, `scripts/memory-trust-eval.mjs`) measures the
  labels before production; its dry run is free and a paid run needs a spending cap.
  Verify: `docs/verify/memory-trust.md`.

### Orbit on in production

- `ORBIT_SHELL` is on in production for web accounts created on or after 2026-12-10. Older
  accounts keep the classic app (`?orbit=1` opts a device in). It leaves the preprod gate list;
  `tests/orbitShell.test.ts` pins the production value instead.

### Orbit app shell, first slice (Track TM1)

- A new signed-in web shell with three places (Home, Teammates, Inbox) and a Work panel that
  shows the Instant Audit's own steps as they happen. An audit ends in a receipt that becomes a
  public report link anyone can open. Behind `ORBIT_SHELL`: on in staging for web accounts
  created from 2026-12-10 (`?orbit=1` to try it), off in production. The audit engine is
  unchanged; the classic app is unchanged for everyone else. Verify: `docs/verify/orbit.md`.

### Luminara Suite crew prompts (spec 0034)

- Every model-facing prompt (web and desktop Oracle, Telegram bot, connector, Android) is built
  from one prompt pack in `services/prompts/crew/` and names only Luminara Suite. Tests fail if
  any prompt names another company. (PR #475, staging 2026-12-09)
- Prompt changes from the admin route and the self-improvement gate are refused when they name
  another company; a stored role that does is ignored at chat time and reported in provenance.
- The Oracle's reply monitor flags a reply that names another AI company, assistant or model
  unless tool evidence named it.
- Owner corrections reach the prompt as quoted data: the newest eight, and only the chat
  project's site when a project is in scope.
- The Oracle rules stay after the playbook, nearest the conversation: a live check followed them more reliably there than in the cached prefix (8 of 8 runs against 5 of 8).
- The crew prompts list what Luminara Suite can do today and what it cannot do yet (for example tracking keyword positions over time). A live staging chat had invented a "Rankings Tracker"; a new frozen probe now fails on that, and a test ties each listed feature to a shipped tool. Live check with the new probe: old prompts 8 of 24, crew prompts 24 of 24 (`evals/crew/results/2026-12-09-features.md`).
- Teammates never point the owner to an outside tool or service, even an unnamed one ("a dedicated rank-tracking service"), and offer the nearest Luminara Suite feature even when asked what to use instead. New frozen probe `rank-tracking-instead` checks it.
- The web Oracle's honesty filter no longer rewrites an offer to show checks ("I can show you exactly what I checked and why", the crew's own identity answer) as a claim that a check ran, or adds a "Not measured" warning to it. A claim that a check ran is still replaced. Found on staging.
- The live-check scorer accepts curly apostrophes and ignores negated mentions ("no outside services are needed"); its checks are now unit-tested on real staging replies (`tests/crewLiveEvalChecks.test.ts`).
- Android uses a generated copy of the same prompts; `npm run android:crew-prompts` now works
  in every shell, Windows included.
- Live check against a proxy model: the old prompts passed 8 and 9 of 22 runs, the crew prompts
  22 of 22 both times (`evals/crew/results/2026-12-08.md`, `2026-12-09.md`).
