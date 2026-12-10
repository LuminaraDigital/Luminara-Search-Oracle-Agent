# Changelog

Notable changes, newest first. Dates are when a change reached staging; production follows
the owner's release.

## Unreleased (staging)

### Approval rules per project (Track TM3)

- Behind `ORBIT_RULES` ("false" in every environment; needs migration 0073 first). Each project can set, per action type (read, draft, publish, spend, send, delete), whether a connected agent may act alone (Allow), must ask the owner (Ask) or is refused (Block). Defaults with the flag on: read and draft allow; publish, send and delete ask; spend asks when your budget is reached (calls run until the account budget ceiling, then the existing approve-once request appears; a call that bills nothing never asks; the only new power for spend is Block). Publish, spend, send and delete can be set to Ask or Block, never Allow, and a stored Allow for them is read as Ask. A rule only ever makes a decision stricter: destructive tools still ask, a paid tool without a subscription is still refused, and approvals stay single-use and bound to their arguments. If the rules cannot be read (a missing table or a database error) with the flag on, the tool call is refused with a retryable error (code `rules_unavailable`), no approval request is made and nothing runs; do not turn the flag on before migration 0073 has run. With the flag off no rule is read. A rule also covers account-wide actions of its type that name no project (for example forgetting a saved memory): the strictest rule across your projects applies. Ids in a call (project, report, domain) are trimmed once before any check, whatever the flag says; the handlers already trimmed them, so results do not change. A failed project lookup while resolving a rule is refused like a failed rules read. The approval request detail (`GET /api/mcp-action-requests/:id`) gains `actionType`, a label for clients that changes no decision and is present with the flag off too. One change applies whatever the flag says: an approval is now used up only when the call actually runs (before, a call refused by a later check still used it up). Denied rule changes are logged at most once a minute per person, project and reason.
- New map from every MCP tool to its action type (`worker/mcpActionMap.ts`, tested against the catalogue), `project_action_rules` table (`migrations/0073_project_action_rules.sql`, written but not run), `GET,PUT /api/projects/:id/action-rules` (only the account owner writes, staff and client logins read, agent tokens read only; a change and its audit entry commit together, refusals are logged; rules are deleted with their project and on account erasure) and a Rules panel above the Inbox list.
- With the flag on, an MCP approval answer also carries the validated Approval card in `structuredContent.card`, and its text is one sentence plus the one approval link. Existing fields are unchanged. `/api/health` shows `orbit.rules`.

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
