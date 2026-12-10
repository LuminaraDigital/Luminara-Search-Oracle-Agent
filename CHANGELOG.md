# Changelog

Notable changes, newest first. Dates are when a change reached staging; production follows
the owner's release.

## Unreleased (staging)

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
