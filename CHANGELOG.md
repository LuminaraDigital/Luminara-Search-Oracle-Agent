# Changelog

Notable changes, newest first. Dates are when a change reached staging; production follows
the owner's release.

## Unreleased (staging)

### Scoped API keys, `luminara` Edge relay, Stripe verification, Device OAuth & opt-in flywheel

- **Scoped `lm_live_*` API keys & free/paid tier quotas (`migrations/0062_api_keys_scopes_and_usage.sql`):**
  Added granular key scopes (`mcp:free`, `inference:free`, `inference:invoke`, `tools:managed`, `seo:audit`),
  optional key expiration (`expires_at`), per-key RPM overrides (`20` Free / `60` Starter / `180` Growth /
  `600` Agency), and optional monthly USD spend caps (`monthly_budget_cents`). Validated paid `lm_live_*` keys
  use `WeakMap` per-request caching (`resolveRequestApiKey`) and bypass generic IP caps while invalid/anonymous
  traffic stays locked behind Worker IP limits. Updated `/api/mcp` (`resolveMcpUser`, `mcpServer.ts`) to enforce
  `lm_live_*` scopes, per-key RPM, and monthly budget ceilings.
- **`luminara` Edge Gateway relay & token/SSE metering (`worker/providerRelay.ts`, `worker/budgets.ts`):**
  Added the first-class `luminara` provider target forwarding `Authorization: Bearer <LUMINARA_EDGE_SERVICE_TOKEN>`
  + `X-Luminara-Service-Caller: luminara-suite` to `LUMINARA_EDGE_URL`, injecting `stream_options.include_usage`
  on upstream streaming chat completions, metering JSON and SSE token usage + non-chat paid relays (`tavily`,
  `firecrawl`, `exa`, `dataforseo`, `gemini`, `typesafe`) into `cost_events`, summing sub-cent microcents accurately,
  and returning HTTP `402` (`PLAN_BUDGET_CAP_REACHED` / `API_KEY_BUDGET_CAP_REACHED`) when monthly hosted caps exhaust
  (Starter USD 15, Growth USD 50, Agency USD 150). BYOK (`x-provider-key`) records zero hosted spend.
- **Stripe API hardening & return verification (`worker/stripePayment.ts`, `PaymentReturnNotice.tsx`, `ApiKeysTab.tsx`):**
  Pinned `STRIPE_API_VERSION = '2024-06-20'`, added `Idempotency-Key`, `client_reference_id`,
  `allow_promotion_codes`, `invoice_creation[enabled]`, `GET /api/stripe/session-status`, and
  `GET /api/billing/summary` (protected in `PROTECTED_API_ROUTES`), plus Plan & Monthly Runway visualization,
  scope/expiry/cap controls, and reveal-once `curl` snippets in `ApiKeysTab.tsx`.
- **RFC 8628 Device Flow & CLI login (`migrations/0064_device_oauth_redemptions.sql`, `worker/deviceOAuth.ts`, `DeviceApprovePage.tsx`, `deviceAuthCli.ts`):**
  Added `/api/oauth/device/{code,lookup,approve,token}` (`XXXX-XXXX` user code, SHA-256 hashed KV records with
  `>=60s` TTL and atomic D1 single-use claim in `device_oauth_redemptions` + full grant-lifetime KV lock, App Check
  exemptions on headless `code`/`token` endpoints), `/device` React approval UI (`AppView.DEVICE_APPROVE` with
  disallowed-scope submit blocking), and `node services/harness/standaloneCli.ts login|status`.
- **Opt-in clean-room trajectory flywheel (`migrations/0063_training_consent_and_trace_refs.sql`, `worker/trainingFlywheel.ts`, `TrainingConsentCard.tsx`):**
  Strictly OFF by default (`GET`/`PUT /api/privacy/training-consent`). Blocks BYOK calls, provider fallbacks, and
  closed third-party models; canonicalizes open-teacher casing (`microsoft/Phi-4-reasoning*`), forwards redacted
  tool definitions, strips Qwen control tokens recursively across messages/tools, applies 2-pass PII + Bearer JWT +
  nested JSON (`<tool_call>`, `function.arguments`) redaction across JSON and SSE completions; emits
  `data_policy_v5.py`-compatible `provenance` rows; cascades GDPR export & deletion across D1 and
  `TRAINING_TRACES_R2` (preserving D1 refs if R2 deletion is unavailable); and hardens `/api/mcp` tiered RPM
  (`api_key` bypass of fixed 60 RPM ceiling, `mcp:free` requirement, cross-credential `checkPlanMonthlyCap`) and
  sub-cent `microcents_billed` budget reservation checks.
- **Full Archy CLI runner & staging remote verification (`scripts/run-cli.mjs`, `scripts/resolve-worker-ts.mjs`, `services/harness/standaloneCli.ts`, `package.json`, `docs/verify/unified-api-flywheel.md`):**
  Added `npm run cli -- <group|login|status>` via `scripts/run-cli.mjs` (Node `--experimental-strip-types` fast-path
  for `login`/`status`, on-the-fly `esbuild` bundling for full Archy `commandRouterService` TS enums and barrel
  exports), updated `resolve-worker-ts.mjs` to probe `.ts`/`.tsx`/`/index.ts`/`/index.tsx` cleanly, added
  headless `localStorage` shim and fail-closed flag validation in `standaloneCli.ts`, merged remote
  `origin/feat/unified-api-flywheel` cleanly (`5e59aeca` -> `tests/checkReleaseMerge.test.ts`), and confirmed
  D1 migrations (`0062`-`0064`), `/api/oauth/device/code`, `/device`, and `npm run smoke:staging` are live on
  `https://staging.luminarasuite.com`.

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
