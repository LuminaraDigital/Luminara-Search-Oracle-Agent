# 0035: Luminara Connector Fabric

## What

A zero-trust connector subsystem, HTTP API (`/api/mcp-connectors/*`), Settings UI tab, 7 free MCP tools, and compiled agent workflow skill (`luminara-add-connector`) that lets Luminara Suite accounts discover, inspect, authenticate, pin, and call remote MCP servers alongside built-in integrations (Google Search Console and Luminara CRM).

Reuses the existing `mcp_external_servers` D1 table (added in migration `0059`, already exported by `worker/privacyTables.ts` and erased by `worker/privacyService.ts`) with strictly additive columns in migration `0088`.

## Why

External MCP connectors create four operational hazards when installed with a prompt-only workflow:

1. **Secrets in LLM transcripts**: asking users to paste API keys into chat leaks credentials into model history and approval logs.
2. **Rug-pull tool mutation**: a remote server can silently rewrite a tool description or escalate permissions after installation.
3. **Tool poisoning and indirect prompt injection**: untrusted tool descriptions and hidden Unicode characters can hijack the calling agent.
4. **SSRF and credential-bearing redirects**: caller-supplied endpoint URLs can target private hosts or redirect an `Authorization` header cross-origin.

## Key Invariants

- **Zero secrets in agent context**: `connect_connector` accepts no tokens, headers, or passwords. Non-human agent callers (`lm_live_*`, `mcp_*`, `lm_hab_*`) are refused (`403 HUMAN_SESSION_REQUIRED`) when submitting credentials, approving drift, widening allowlists, or invoking `/api/mcp-connectors/:id/call`.
- **Encrypted at rest**: connector credentials are encrypted with AES-256-GCM (`worker/crmBridgeCrypto.ts`) using `CONNECTOR_ENCRYPTION_KEY` (plus optional `CONNECTOR_ENCRYPTION_KEY_PREVIOUS` for rotation) and per-row AAD `${accountId}:connector:${connectorId}`. Public no-auth connectors require no encryption key; storing a secret fails closed (`503`) if the key is absent.
- **SSRF and redirect defense**: endpoints must be public HTTPS URLs with no embedded credentials or secret-shaped query keys, validated via `validateCmsEndpoint` and fetched via `fetchPublicUrl` + `defaultPortFetcher` (DNS-over-HTTPS on every hop). Credentialed requests set `maxRedirects: 0`.
- **Manifest pinning and least privilege**: `initialize` + `tools/list` probes classify every tool conservatively (ignoring `readOnlyHint: true` on destructive names), scan descriptions and schemas for poisoning patterns, pin a canonical SHA-256 hash, and enable only read-only non-suspicious tools by default. Manifest changes move the connector to `drift_detected` and block calls until the owner explicitly reviews and re-pins (which automatically prunes removed, risk-escalated, and flagged tools).
- **OAuth 2.1 + PKCE**: outbound sign-in discovers RFC 9728 protected-resource metadata and RFC 8414 authorization-server metadata, registers a public PKCE (`S256`) client via RFC 7591 dynamic client registration, binds a single-use KV state token to both `accountId` and `userId`, and falls back honestly to a Bearer token when a provider does not accept dynamic registration.
- **Honest local-command handling**: hosted Luminara cannot run local `npx` or `uvx` stdio servers; `probe_connector` inspects local commands for unpinned versions and shell metacharacters and returns a desktop config snippet instead of executing them.
- **Governance and fencing**: `connect_connector`, `call_connector_tool`, and `disconnect_connector` are classified `destructive` so Luminara's single-use approval gate protects them even with `ORBIT_RULES` off, and Habitat tokens cannot run them or `probe_connector`. Remote manifests and call payloads are redacted and nonce-fenced with `wrapUntrustedContent`.

## Alternatives Considered

- **Separate D1 table**: rejected because `mcp_external_servers` already existed with privacy export and erasure wired.
- **Accepting tokens in `connect_connector`**: rejected to prevent secrets from entering LLM transcripts or `mcp_action_requests`.
- **Vendoring a full MCP client SDK**: rejected to keep Worker bundle size small and stay consistent with `worker/mcpServer.ts`'s lightweight JSON-RPC 2.0 HTTP/SSE handler.
