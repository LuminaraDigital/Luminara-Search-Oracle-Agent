# Verify recipe: Orbit app shell (Track TM1) and stage (TM1.5)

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

## Orbit stage (TM1.5)

Worker var `ORBIT_STAGE` (`"true"`/`"false"`). Staging: on. Top level and production: off. It is in `PREPROD_GATED_FLAGS`, so turning it on in production is its own change. `/api/health` shows `orbit: { enabled, since, stage }`; `stage` is true only when the shell is on too. Off: Orbit is exactly TM1.

| Piece | What it does | Where |
|---|---|---|
| Stage | Planet horizon, crew in orbit, one speech line per teammate from real audit events or open requests (Coach has no source, so no line), the progress numeral | `Stage.tsx`, `orbitStage.ts` |
| Comet | Plays once when the audit's events move from Auditor to Fixer; nothing else triggers it; not drawn in Calm mode | `Stage.tsx` (`Comet`), `liveHandoff` |
| Command bar | Pill with the answering teammate's face; chips `/audit a competitor` (audits the pasted site), `/fix the top issue` (All tools), `/plan my week` (classic chat), `/watch live` (opens and focuses the Work panel). No voice (D6), no `@teammate` (no threads yet) | `CommandBar.tsx`, `orbitCommands.ts` |
| Live panel | Big numeral, the current step typed with a caret, "This week, together" tiles: fixes marked done (ticked in this browser only), audits run and AI answers checked in the last seven days, from the audit history and findings board already on the account. No rows: "not measured"; with the history synced and no audit this week, audits and answers say "none yet". Below 1280px the tiles show on Home too | `WorkPanel.tsx`, `WeekTiles.tsx` |
| Motion | Resting breathes; working gestures; needs you bobs 3 times then a still ring and count; done glows twice. Calm mode switch in the rail (stored in `lx_orbit_calm`); `prefers-reduced-motion` does the same | `orbitStage.css`, `orbitMotion.ts` |
| Seal | Draws once on the receipt: the day and the checks (pages read plus sources cited), only when measured | `ReceiptCard.tsx` |
| Decision cards | Open requests on Home. Details load first (the Worker's own wording, the site and the details the agent sent, in a bounded scrollable block); "Ship it" is disabled until they are on screen and for a request too long to show in full (Show me first or Not this one only); "Ship it" approves, "Show me first" opens the approval dialog, "Not this one" denies. Publish, spend, send, delete and anything that acts on a site: a button naming the target, then a confirm step. No swipe. The confirm step is its own block that takes focus and ignores taps for 600 ms, so a double tap cannot skip it. A decided card stays until "Got it" | `DecisionCard.tsx`, `orbitDecisions.ts` |

Steps (staging, signed in with Orbit on):

1. `curl -s "https://staging.luminarasuite.com/api/health?cb=$(date +%s)"`: `orbit.stage` is `true`. On production it is `false`.
2. Home shows the stage with Auditor saying "Give me your website and I will start." Start an audit from the command bar (paste a site, press Send): the numeral counts and the current step types in the Work panel. When the events move to Fixer, one comet crosses.
3. The Work panel's tiles read "not measured" on a fresh account, and numbers once audits or done fixes exist.
4. Press "Calm mode" in the rail: nothing moves. Reload: it is still on. With the OS "reduce motion" on, nothing moves either.
5. When the report is ready the seal on the receipt draws once and shows the day.
6. With an open agent request, Fixer shows "needs you" with the count and a card appears. "Ship it" is disabled until the details load. For a site-changing tool it asks again naming the site. A failed send shows the error and keeps the buttons.
7. Set `ORBIT_STAGE` to `"false"` (or open production): Home is the TM1 crew row, no command bar, no tiles.

Notes:

- Fixer shows "needs you" (with the count) for any pending agent request, whatever tool it came from, and a request outranks whatever Fixer is doing in an audit.
- The live line for screen readers changes only when a teammate's state, the count waiting, a hand-off or the run's ending changes; step text is never announced.
