---
name: luminara-add-connector
description: Search, inspect, safely connect, and verify a remote MCP or native connector with zero secrets in chat, least-privilege defaults, and schema-drift pinning.
---

# Add a Connector

Help the user connect a new connector (such as Cloudflare Docs, Linear, Notion, GitHub, WordPress, Google Search Console, or Luminara CRM) so Luminara Suite can use it safely on their behalf.

Say "connector" to the user. Avoid plumbing words like "MCP server", "plugin id", or "JSON-RPC" unless the user asks for technical details.

## 1. Identify the service

- If the user already named a service, URL, or connector id, use it.
- Otherwise ask which service they want to connect in one short sentence and wait.

## 2. Search first (`search_connectors`)

Call `search_connectors` with the service name (read-only, no confirmation, no credits). Branch on the returned `installed` flag and `status`:

- **Already installed (`status: connected`)**: do not reinstall. Tell the user it is already connected and offer to inspect its enabled tools (`get_connector`), run a live health and drift check (`probe_connector`), or run a first task with it.
- **Already installed (`status: needs_auth`)**: do not reinstall. Send the host-authored `connectUrl` from the result so the user finishes authentication in Luminara Settings.
- **Already installed (`status: drift_detected`)**: warn the user that this connector changed its tool definitions since it was pinned. Summarize the added, removed, or risk-escalated tools from `drift` and tell them to open `connectUrl` in Settings to review and re-pin before calling it.
- **Not installed, one clear match**: proceed to step 3.
- **Several plausible matches**: list only the real matches returned by `search_connectors` and ask the user to pick. Never invent options.
- **No match**: go to step 5.

## 3. Read setup details (`get_connector`)

Call `get_connector` with the stable `catalogId` (never a display name) before connecting. Check:

- `authKind` (`none`, `bearer`, `header`, `oauth`, `native`, or `manual`)
- `requiresEndpointInput` (true for self-hosted WordPress or Webflow where you need the user's own public `https://` URL first)
- `safetyProfile` and `setupFields`

## 4. Connect safely (never ask for secrets in chat)

- **Zero-secret rule**: `connect_connector` intentionally takes no API keys, tokens, passwords, or auth headers. Never ask the user to paste a secret into chat, and never put credentials inside a URL.
- **Native or manual connectors** (`gsc_readonly`, `luminara_crm`, `squarespace_injection`, `github_pr`): follow the truthful setup path returned by `get_connector` (for example Settings -> Account -> Search Console for GSC, or `crm_activate_workspace` for Luminara CRM).
- **Remote connectors**: call `connect_connector` with the stable `catalogId` (plus `endpointUrl` when `requiresEndpointInput` is true, and `projectId` when scoping to one project).
- **If an approval card is returned** (`requiresApproval: true`): give the user the Luminara approval link and stop. Do not retry until they approve.
- **What Luminara does automatically**: validates the public HTTPS endpoint against SSRF, probes the live tool manifest, scans tool descriptions for prompt-injection patterns, pins a SHA-256 manifest hash, and enables only safe read-only tools by default. Write, destructive, and flagged tools stay off until the owner enables them in Settings.
- **If `status` is `needs_auth`**: give the user the host-authored `connectUrl` (`https://luminarasuite.com/?settings=connectors&connect=<id>`). They enter their credential directly over HTTPS into Luminara's AES-256-GCM vault. Never paste a third-party auth link into chat, and never try to reach the same service another way while auth is pending. End your turn so the user can finish in Settings.
- **Third-party OAuth**: if `authKind` is `oauth`, note that Luminara supports OAuth 2.1 + PKCE with automatic client registration (RFC 7591) from Settings for compatible servers, and falls back to a personal access token (Bearer) when a provider does not accept dynamic registration.

## 5. No catalog match

- **Custom remote HTTPS URL**: call `probe_connector` first (read-only preview, no credentials) and report the discovered tool count, read/write/destructive breakdown, and any flagged suspicious tools. Ask the user to confirm, then call `connect_connector` with `endpointUrl` and a short `name`.
- **Local command (`npx`, `uvx`, `node`, `python`)**: state plainly that hosted Luminara Suite only connects to public HTTPS endpoints and cannot run local commands on the user's computer. Call `probe_connector` with `localCommand` and `localArgs` only if you want a pinned-version check and desktop config snippet. Tell the user that a local command runs on their machine and any other local agent reading that config.
- **Website behind a login with no MCP endpoint**: say it is not available as a connector yet. Offer `luminara-browse` instead if browser tools are enabled.

## 6. Wrap up

Reply with the verdict first (connected count and that it starts read-only, or the next auth/approval step) and offer one concrete first action from the connector's `firstAction` field. Never claim a tool ran or a metric was measured unless the connector returned it.

Uses no credits.
