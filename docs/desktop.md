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
| `electron/needsYou.cjs`, `electron/desktopIntegration.cjs` | Pure, tested logic for the tray, notifications and the global shortcut (see "Tray, notifications and shortcut") |
| `services/desktop/desktopShell.ts` | Detect shell; App skips marketing landing (same as Telegram) |
| Cloudflare Worker | API, auth, TON, static web app |
| GitHub Releases | Shell installer + `electron-updater` feed |

## Tray, notifications and shortcut (Orbit)

The desktop app stays a wrapper around the web app and adds what an agent app needs:

- **Tray (Windows and macOS).** The tooltip and menu show how many approvals wait ("Needs you"), with Open Luminara, Ask Luminara, a "Launch at login" checkbox and Quit. macOS also shows the count as the dock badge.
- **Notifications.** One native notification per new approval request, naming only the teammate and the action type (never the request's arguments or content). Approvals that already exist when the app loads are not announced. Clicking one opens the app on that approval.
- **Global shortcut.** `Ctrl+Shift+Space` (`Cmd+Shift+Space` on macOS) shows and focuses the window from any app. If another app holds it, the shortcut is skipped quietly and Ask Luminara stays in the tray menu.
- **Launch at login.** Off by default; stored in `desktop-prefs.json` and applied only by a packaged app.
- **Bridge.** Orbit calls `window.luminaraDesktop.setNeedsYou({ count, items: [{ id, teammate, actionType }] })` (`services/orbit/desktopBridge.ts`; a no-op in a browser). The main process accepts it only from the main window on the app's origin and re-validates it: count an integer 0 to 999, at most 20 items, short plain-text strings, unknown fields dropped.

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

