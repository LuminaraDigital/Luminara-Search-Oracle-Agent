# Verify recipe: Unified API Keys, Stripe Return, Device OAuth & Clean-Room Flywheel

Integration contract: `luminara-code-distill/docs/LUMINARA_SUITE_INTEGRATION.md`.

## Feature map

| Place | What it does | Where |
|---|---|---|
| Pricing (`/pricing`) | Shows Free (20 RPM, daily quota + BYOK), Starter (A$79, 60 RPM, USD 15 cap), Growth (A$229, 180 RPM, USD 50 cap), and Agency (A$549, 600 RPM, USD 150 cap) with hard HTTP 402 stop | `components/PricingPage.tsx`, `services/plans/planEntitlements.ts` |
| Payment return banner (`/?payment=success\|cancelled`) | Reads session status via `GET /api/stripe/session-status`, activates subscription state, and renders recoverable retry/cancel notices | `components/paywall/PaymentReturnNotice.tsx`, `worker/stripePayment.ts` |
| Settings -> API keys (`#settings`) | Creates scoped `lm_live_*` keys (`mcp:free`, `inference:free`, `inference:invoke`, `tools:managed`, `seo:audit`), sets optional expiry/USD cap, reveals secret once with `curl` snippet, revokes keys, and displays Monthly Hosted Runway from `GET /api/billing/summary` | `components/settings/tabs/ApiKeysTab.tsx`, `worker/apiKeyService.ts` |
| Settings -> Privacy training toggle | Opt-in model training consent (strictly OFF by default) via `GET/PUT /api/privacy/training-consent` | `components/settings/tabs/TrainingConsentCard.tsx`, `worker/trainingFlywheel.ts` |
| Device authorization (`/device`) | Approves or denies RFC 8628 terminal logins, triggers Sign-In overlay when signed out, and blocks approval if requested scopes exceed active plan | `components/auth/DeviceApprovePage.tsx`, `worker/deviceOAuth.ts` |
| Standalone CLI | `npm run cli -- login` / `status [--json]` (also respects `LUMINARA_CREDENTIALS_PATH`, `0600` file permissions, `429 Retry-After` polling) | `services/harness/standaloneCli.ts`, `services/harness/deviceAuthCli.ts` |
| `luminara` Edge Gateway relay | Proxies `/api/providers/luminara/v1/chat/completions` to `LUMINARA_EDGE_URL`, buffers `stream: true` through the Edge HTTP 422 Firewall as `stream: false` and converts valid JSON responses back into OpenAI SSE chunks, recording microcent usage into `cost_events` | `worker/providerRelay.ts`, `worker/budgets.ts` |

## Who gets it

- **Free accounts:** 20 RPM API keys (`mcp:free`, `inference:free`) within daily Free quota or unlimited BYOK (`x-provider-key`, USD 0 hosted charge).
- **Starter / Growth / Agency:** 60 / 180 / 600 RPM, tiered scope unlocks (`inference:invoke`, `tools:managed`, `seo:audit`), and Starter USD 15 / Growth USD 50 / Agency USD 150 monthly hosted cost caps (HTTP 402 hard stop).
- **Clean-room flywheel:** Strictly opt-in (`opt_in = 0` default); excludes BYOK, fallbacks, and closed third-party providers before 2-pass PII/JWT/nested-JSON redaction and R2 persistence.

## Repeatable verification steps (local & staging)

1. Run local quality & unit gates:
   - `npm run typecheck && npm run lint && npm run secrets:check && npm run build && npm test`
2. Run local CLI smoke check:
   - `npm run cli -- status --json` -> exits `0` cleanly and prints `{ "authenticated": false, ... }`.
3. Exercise staging after D1 migrations (`0062`, `0063`, `0064`) and staging Worker deploy:
   - Open `https://staging.luminarasuite.com/pricing` -> confirm 4 tiers, AUD card prices, and USD hosted cap lines with zero console errors.
   - Open `https://staging.luminarasuite.com/device?user_code=ABCD-EFGH` while signed out -> confirm Sign-in modal opens when clicking **Sign in to continue**.
   - Run `npm run cli -- login --url https://staging.luminarasuite.com`, approve `/device`, and verify `npm run cli -- status`.
   - Call `POST /api/providers/luminara/v1/chat/completions` with the issued `lm_live_*` key (`stream: false` and `stream: true`) -> confirm `200`, matching `cost_events` row in D1, `401` when revoked, `402` when monthly cap reached, `403` on missing scope, and `422` when Edge Firewall blocks a destructive command.

## Rollback

- Checkout emergency kill-switch: set `STRIPE_CHECKOUT_LIVE="false"` in Worker env (`503` on new checkout creation without touching webhooks/passes).
- Worker rollback: `npx wrangler rollback --env staging` or `--env production` (migrations `0062`-`0064` are additive/NULLable and backwards-compatible).
- Flywheel pause: gate `PUT /privacy/training-consent` / capture without detaching `TRAINING_TRACES_R2` while `training_trace_refs` rows exist so GDPR erasure can still purge blobs cleanly.
