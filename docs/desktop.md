# Luminara Suite Desktop (Windows)

Native Electron shell for personal and multi-user Windows installs. Same product as [luminarasuite.com](https://luminarasuite.com): the window loads the live Cloudflare deployment by default, so content updates when you deploy the Worker. The installer/runtime updates separately via GitHub Releases.

## Quick start (developers)

```bash
npm ci
npm run desktop:dev
```

This starts Vite on port 3000 and opens Electron against `http://localhost:3000`.

To point the shell at production while developing:

```bash
set LUMINARA_WEBAPP_URL=https://www.luminarasuite.com/
npx electron .
```

The production and staging Firebase auth domains are built into the shell. A web app on a self-hosted Firebase project also needs its auth domain, or the Google sign-in popup opens in the system browser instead of the app:

```bash
set LUMINARA_WEBAPP_URL=https://suite.example.com/
set VITE_FIREBASE_AUTH_DOMAIN=auth.example.com
npx electron .
```

## One-click Windows installer

```bash
npm run desktop:dist:win
```

Output lands in `release/` (NSIS one-click setup). CI builds the same artifact on tags matching `desktop-v*` (example: `desktop-v1.0.0`).

## Architecture

| Layer | Responsibility |
|-------|----------------|
| `electron/main.cjs` | Window, tray, menu, single-instance lock; loads suite with `?client=desktop` |
| `electron/preload.cjs` | Narrow `window.luminaraDesktop` bridge |
| `electron/security.cjs` | Trust policy, pure and tested. The main window's top frame loads only the app's exact origins (`localhost:3000` only in dev); any other http(s), mailto or TON wallet (`tc:`, `tg:`, `tonkeeper-tc:` and the other wallet schemes in `@tonconnect/sdk`) navigation there (Stripe checkout, a plain link, a wallet deep link) opens in the system instead. `window.open` in any window gives the Firebase auth handler a sandboxed popup with no preload and no navigation guard (SSO redirects anywhere), gives `about:blank` the same popup kept on its page (print), sends the same http(s), mailto and wallet links to the system and opens nothing else. A frame or popup may launch another app only for those schemes (the `openExternal` permission); search-ms:, ms-msdt:, file: and the rest are refused. Bridge calls are refused unless they come from the app or the shell's own splash and offline pages |
| `electron/tray.cjs`, `electron/needsYou.cjs`, `electron/desktopIntegration.cjs` | Tray factory plus pure, tested logic for notifications, the global shortcut and launch at login (see "Tray, notifications and shortcut") |
| `services/desktop/desktopShell.ts` | Detect shell; App skips marketing landing (same as Telegram) |
| Cloudflare Worker | API, auth, TON, static web app |
| GitHub Releases | Shell installer + `electron-updater` feed |

## Tray, notifications and shortcut (Orbit)

The desktop app stays a wrapper around the web app and adds what an agent app needs. None of this sits behind a server switch: every desktop user gets the tray count, notifications, the shortcut and the (off by default) launch-at-login item, and macOS users get the tray, with the next desktop build.

- **Tray (Windows and macOS).** The tooltip and menu show how many approvals wait ("Needs you"), with Open Luminara, a "Launch at login" checkbox and Quit. macOS also shows the count as the dock badge. On macOS, closing the window leaves the app running; the tray, the shortcut or a notification click opens a fresh window.
- **Notifications.** One native notification per new approval request, naming only the teammate and the action in Orbit's own wording (never the request's arguments or content). At most three per update; any more become one line ("N more approvals need you"). Approvals that already exist when the app loads, or that slide into view later, are not announced. Clicking one opens the app on that approval (queued until the page has loaded if the window had to be reopened).
- **Reset.** A real page load, sign-out or the Inbox leaving its loaded state empties the tray and badge and starts notifications over, so a stale count never lingers and a second account's existing approvals are not announced. A route change inside the page does not reset anything.
- **Global shortcut.** `Ctrl+Shift+Space` (`Cmd+Shift+Space` on macOS) shows the window from any app and puts the cursor in Orbit's first text field (nothing happens if the page has none). If another app already owns the shortcut it is skipped silently. Released on quit.
- **Launch at login.** Off by default; stored in `desktop-prefs.json` and read once at startup. The OS login item is written only when the user toggles the checkbox (or re-asserted at start when it is on), and only by a packaged app. If saving fails the checkbox keeps showing what is stored.
- **Bridge.** Orbit calls `window.luminaraDesktop.setNeedsYou({ count, items, ids })` and `clearNeedsYou()` (`services/orbit/desktopBridge.ts`; no-ops in a browser). `items` carries labels for the newest 20 requests (id, teammate, action) and `ids` every open id. The main process accepts these only from the main window on the app's origin and re-validates them: count an integer 0 to 999, at most 20 items and no more items or ids than the count, short plain-text strings, unknown fields dropped.

## Why not a separate repo?

A second repository would duplicate auth, TON Connect domain binding, and UI. Keep the shell here so web, Telegram, and desktop stay one codebase.

## Code signing

Unsigned builds trigger Windows SmartScreen ("Windows protected your PC"). Full steps (PFX → `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD`) are in [`docs/desktop-distribution.md`](desktop-distribution.md). Check readiness with `npm run desktop:check-signing` (does not print secret values).

## Domain, TON, and multi-user access

Desktop users hit `https://www.luminarasuite.com`, so:

- Firebase Auth and hosted keys use the existing Worker gates
- `public/tonconnect-manifest.json` remains valid (same origin)
- `ALLOWED_ORIGINS` already includes the suite domain

Download page: `/desktop`. Installer: `/desktop/windows` (R2 when enabled, else GitHub). Status JSON: `/api/desktop/latest`.

## Shell updates

Installed Windows builds check GitHub Releases for shell updates (`electron-updater`).

- **Automatic updates (default on):** quiet check ~8s after launch; download in background; install on quit.
- **Toggle:** Settings -> Account -> "Automatic shell updates" (also Help -> Check for shell updates).
- **App content** (UI, Worker APIs, BYOK relay) updates whenever Cloudflare deploys `www.luminarasuite.com`; no installer required.
- Dev (`npx electron .`) skips update checks.

R2 mirror: `npm run desktop:mirror-r2`. Full checklist: [`docs/desktop-distribution.md`](desktop-distribution.md).

