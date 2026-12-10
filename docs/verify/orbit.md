# Verify recipe: Orbit app shell (Track TM1)

Plan: `docs/plans/teammate-redesign.md` (draft PR #474), sections 4, 5, 7.6 and 9.

## Feature map

| Place | What it does | Where |
|---|---|---|
| Home | Crew row (Auditor, Fixer, Coach and their state in words); "Give Auditor your website" starts the Instant Audit; "Needs you" card when the Inbox has open requests; the receipt when a report is ready | `components/orbit/OrbitShell.tsx` (Home) |
| Work panel | The audit's own crew events, the four audit steps, and "N of 4 steps" | `components/orbit/WorkPanel.tsx` |
| Receipt | Date checked, pages read and sources cited (each hidden when not measured); "Share the receipt" makes the public `/share/<token>` report; "Read the full report" shows the classic report | `components/orbit/ReceiptCard.tsx` |
| Teammates | Auditor ("Audit a site"), Fixer and Coach ("Ask in chat" opens the classic chat) | `components/orbit/OrbitShell.tsx` (Teammates) |
| Inbox | Open agent action requests; "Review" opens the existing approve-or-decline dialog | `components/orbit/OrbitShell.tsx` (Inbox), `useActionRequests.ts` |
| Account links | "All tools" (classic workspace, with "Back to Orbit"), "Switch to classic" (off on this device), "Log out" | rail or phone top bar |

## Who gets it

- Worker vars `ORBIT_SHELL` (on/off, the kill switch) and `ORBIT_SHELL_SINCE` (YYYY-MM-DD, UTC). Staging: on, since 2026-12-10. Production: on since 2026-12-10 (the owner turned it on that day); set `ORBIT_SHELL` to `"false"` in `env.production` to turn it off for everyone.
- Web accounts created on or after that day get Orbit. `?orbit=1` opts any web account in, `?orbit=0` out (stored on the device). Never inside Telegram.
- `/api/health` shows `orbit: { enabled, since }`.

## Steps (staging)

1. `curl -s "https://staging.luminarasuite.com/api/health?cb=$(date +%s)"`: `orbit` is `{ "enabled": true, "since": "2026-12-10" }`.
2. Sign in on staging with the staging test account (vault name: staging test account; never paste its password). It was created before 2026-12-10, so open `https://staging.luminarasuite.com/?orbit=1`.
3. Home shows the crew row and "Give Auditor your website". Enter a real site you may audit; press "Start the audit".
4. The Work panel lists each crew step as it happens and counts "N of 4 steps". Nothing moves without an event.
5. When the report is ready: Auditor reads "done", the receipt shows the date and only measured counts. Press "Share the receipt": a `/share/…` link appears (and is copied). Open it in a private window, signed out: the report loads.
6. "Read the full report" shows the classic report below the receipt.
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
6. With an MCP host (or `curl` to `/api/mcp`) call `set_project_monitor` for that project: the answer is one sentence ("Your connected agent asks to run set project monitor on ...") with one approval link, and `structuredContent.card` is an approval card. Approve it in the app, ask again with the same details: it runs once. Ask a third time: it asks again.
7. Set Send to Block and call the same tool: "Blocked: this project's rules do not allow send actions", and no new request appears in Inbox.
7b. Account-wide: set Delete to Block on one project and call `memory_forget`: it is blocked and no request appears. A padded `projectId` (leading space, trailing newline) is blocked the same way.
7c. Spend: with the default rule a research call runs as before (no new approval); set Spend to Block and it is refused.
8. Rule writes by an agent or by workspace staff: `curl -X PUT .../api/projects/<id>/action-rules` with an API key or `lm_hab_` token as Bearer answers 403 `RULES_OWNER_ONLY` (staff get the same); the same token can `GET`. Each refusal appears as `project_action_rule_denied`.
9. Audit: `GET /api/enterprise/audit-logs` (admin) lists `project_action_rule_change` rows with the old and new mode.
10. Tests: `npx vitest run tests/orbitRules.test.ts tests/orbitRulesPanel.test.ts tests/mcpActionMap.test.ts tests/mcpGovernance.test.ts tests/orbitShell.test.ts`.
