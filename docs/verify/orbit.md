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
