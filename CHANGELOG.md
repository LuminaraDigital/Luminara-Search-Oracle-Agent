# Changelog

Notable changes, newest first. Dates are when a change reached staging; production follows
the owner's release.

## Unreleased (staging)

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
