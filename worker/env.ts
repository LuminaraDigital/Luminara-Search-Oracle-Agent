/**
 * Cloudflare Worker environment bindings for Luminara Suite.
 */
import type {
  DurableObjectNamespace,
  Fetcher,
  KVNamespace,
  Queue,
  R2Bucket,
} from '@cloudflare/workers-types';
import type { DataPlaneEnv } from './dataPlaneDocs';

export interface Env extends DataPlaneEnv {
  ASSETS: Fetcher;
  LUMINARA_KV?: KVNamespace;
  /**
   * Optional R2 bucket for Windows installer mirrors (`windows/latest.exe`, `windows/manifest.json`).
   * When unset or empty, `/desktop/windows` redirects to GitHub Releases.
   */
  DESKTOP_RELEASES?: R2Bucket;
  /** Optional R2 bucket for strictly opt-in, redacted Apache-2.0 model trajectories. */
  TRAINING_TRACES_R2?: R2Bucket;
  /** Override GitHub repo slug for desktop download fallback (owner/name). */
  DESKTOP_GITHUB_REPO?: string;
  BOT_TOKEN?: string;
  /** Optional Telegram bot token alias used for alert dispatches. */
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  /**
   * Dedicated secret for admin API routes (/admin/users, /admin/license/generate,
   * /admin/license/seed, /telegram/refund), sent as the x-admin-secret header.
   * Deliberately separate from TELEGRAM_WEBHOOK_SECRET, which must never authorize
   * admin actions. Unset means the admin API fails closed with 503.
   */
  ADMIN_SECRET?: string;
  AUTH_WEBHOOK_SECRET?: string;
  /**
   * "true" makes POST /webhooks/auth require HMAC request signing
   * (x-luminara-key-id, timestamp, nonce, signature). Unset and any other value
   * keep the existing x-auth-signature check. Default "false" in wrangler vars.
   */
  REQUEST_SIGNING_REQUIRED?: string;
  /**
   * Secret. JSON object of key id to HMAC secret for request signing.
   * Set with `wrangler secret put REQUEST_SIGNING_KEYS` only. Not a wrangler var.
   * Add a new key id to rotate. Remove the old id after the replay window.
   */
  REQUEST_SIGNING_KEYS?: string;
  TELEGRAM_ADMIN_ID?: string;
  WEBAPP_URL: string;
  /** "production" | "staging" | unset (local dev). */
  ENVIRONMENT?: string;
  ALLOWED_ORIGINS?: string;
  /** "true": app use needs a signed-in Telegram or Firebase user (hosted keys and BYOK relays). */
  REQUIRE_TG_AUTH?: string;
  /** "true": hosted provider keys additionally need an active paid plan. */
  REQUIRE_SUBSCRIPTION?: string;
  /** Requests per user per UTC day on hosted keys without a paid plan (0 = unlimited). Audits. */
  FREE_DAILY_LIMIT?: string;
  /** Ask and hosted search calls per user per UTC day. Separate from FREE_DAILY_LIMIT. Default 10. 0 = unlimited. */
  ASK_DAILY_LIMIT?: string;
  /** Firebase / GCP project id used to verify Auth ID tokens (public; not a secret). */
  FIREBASE_PROJECT_ID?: string;
  /**
   * Numeric Firebase project number (public). Required to verify App Check JWTs
   * (issuer/audience are `projects/{number}`). Same digits as Messaging Sender ID.
   */
  FIREBASE_PROJECT_NUMBER?: string;
  /**
   * When "true", Worker-mediated sign-up / sign-in require a valid App Check JWT
   * (header X-Firebase-AppCheck or body.appCheckToken). Enable only after the
   * client has VITE_FIREBASE_APPCHECK_SITE_KEY and console registration is live.
   */
  REQUIRE_APP_CHECK?: string;
  /**
   * API-wide App Check gate: "off" | "log" | "enforce". Unset is off.
   * log records a bad or missing token and still serves the request.
   * enforce returns 401. Health, robots.txt, llms.txt, llm.txt, ai.txt, and webhook routes are exempt.
   * Production stays "off" until a log soak is clean.
   */
  APPCHECK_ENFORCE?: string;
  /**
   * Firebase web API key (same public value as VITE_FIREBASE_API_KEY).
   * Used by the Worker to call Identity Toolkit for password-reset OOB codes
   * behind IP rate limits. Not a secret; still keep it out of commit diffs when rotated.
   */
  FIREBASE_WEB_API_KEY?: string;
  /** Comma-separated SHA-256 app signing fingerprints served in assetlinks.json. */
  ANDROID_APP_CERT_SHA256?: string;
  /** Soft daily cap on outbound password-reset / OTP emails (default 200). */
  OUTBOUND_EMAIL_DAILY_LIMIT?: string;
  /** Resend API key (Worker secret). Welcome mail is skipped when it is unset. */
  RESEND_API_KEY?: string;
  /**
   * When "true" and Twilio secrets are set, POST /api/auth/request-otp sends SMS.
   * Default off: route stays a rate-limited stub (501 OTP_NOT_ENABLED).
   */
  OTP_SMS_ENABLED?: string;
  /** Twilio Account SID (secret). Required with AUTH token + from-number when OTP SMS is on. */
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  /** E.164 Twilio sender, e.g. +15551234567 */
  TWILIO_FROM_NUMBER?: string;
  GROQ_API_KEY?: string;
  GROQ_API_KEY_FALLBACK?: string;
  NVIDIA_API_KEY?: string;
  NVIDIA_ORG_ID?: string;
  /** Free-tier NVIDIA fallback calls per UTC day, all free accounts. Default 200. 0 skips NVIDIA. */
  NVIDIA_FALLBACK_DAILY_CAP?: string;
  /** Free-tier NVIDIA fallback calls per UTC day for one account. Default 5. 0 skips NVIDIA. */
  NVIDIA_FALLBACK_USER_DAILY_CAP?: string;
  OPENROUTER_API_KEY?: string;
  GEMINI_API_KEY?: string;
  OLLAMA_API_KEY?: string;
  /** Sovereign Ollama endpoint override (e.g. https://my-ollama.internal:11434). Defaults to https://ollama.com */
  OLLAMA_BASE_URL?: string;
  /** Hardened Luminara Edge Gateway URL (luminara-code-distill Worker), e.g. https://edge.luminara.digital */
  LUMINARA_EDGE_URL?: string;
  /** Internal service Bearer token shared with LUMINARA_EDGE_URL (wrangler secret put). */
  LUMINARA_EDGE_SERVICE_TOKEN?: string;
  TAVILY_API_KEY?: string;
  /**
   * Free-check live answer samples (Tavily include_answer) per UTC day, all callers.
   * Default 30. 0 pauses live calls. The key is the existing TAVILY_API_KEY secret.
   */
  FREE_AI_SAMPLE_DAILY_BUDGET?: string;
  FIRECRAWL_API_KEY?: string;
  EXA_API_KEY?: string;
  /** Free hosted Exa calls per account per UTC day. Default 15. Paid plans are not counted. */
  EXA_FREE_DAILY_CAP?: string;
  /** TypeSafe Jev (System One). Worker secret. The browser never receives it. */
  TYPESAFE_API_KEY?: string;
  /** Free hosted Jev calls per account per UTC day. Default 6. Paid plans are not counted. */
  TYPESAFE_FREE_DAILY_CAP?: string;
  /** Self-hosted LanguageTool server, e.g. https://writing.example.com (no trailing path). */
  LANGUAGETOOL_URL?: string;
  /** Self-hosted Umami (https://stats.example.com) or Umami Cloud (https://api.umami.is). */
  UMAMI_URL?: string;
  /** Umami API key (secret). Preferred over username/password. */
  UMAMI_API_KEY?: string;
  /** Self-hosted Umami login used to mint a bearer token when no API key is set (secrets). */
  UMAMI_USERNAME?: string;
  UMAMI_PASSWORD?: string;
  /**
   * Stripe API secret key for card checkouts. Must be a live key (sk_live_...) when
   * ENVIRONMENT=production and a test key (sk_test_...) everywhere else; any other pairing
   * keeps the card rail closed (worker/stripePayment.ts, diagnoseStripeConfig).
   */
  STRIPE_SECRET_KEY?: string;
  /** Stripe webhook endpoint secret (whsec_...). */
  STRIPE_WEBHOOK_SECRET?: string;
  /**
   * "true" opens card checkout after diagnoseStripeConfig accepts the key mode.
   * Anything else keeps the rail closed. Staging sets "true". Production stays "false".
   */
  STRIPE_CHECKOUT_LIVE?: string;
  TON_RECEIVING_ADDRESS?: string;
  /**
   * The TON address the owner has confirmed, in their own wallet app, to be theirs. TON checkout
   * is open only while this equals TON_RECEIVING_ADDRESS exactly. Empty, or different, keeps it
   * closed: no invoice is issued and public health reports `ton: false`.
   */
  TON_CONFIRMED_ADDRESS?: string;
  /**
   * Mini App link of this environment's bot, for links the Worker writes (invites, share teasers).
   * Empty means the production bot's published link. Staging sets its own bot's link.
   */
  TELEGRAM_MINI_APP_URL?: string;
  /**
   * "true" turns the community idea feed on (GET /idea-scout/feed, POST /idea-scout/vote,
   * POST /idea-scout/share). Anything else: those three routes serve nothing. The sign-in guard
   * (worker/authMiddleware.ts) runs before the handler on every /idea-scout route, so a guest gets
   * 401 from the guard and a signed-in caller gets 404 from the handler. The feed lives in D1
   * (migrations/0033_community_feed.sql). Off until the chat rules and a named moderator exist
   * (Track SW, SW0a-9 and plan section 14.6).
   */
  COMMUNITY_FEED_ENABLED?: string;
  /**
   * "true" turns points on: the daily check-in route, and the points total and rank in the
   * referral summary. Anything else: the check-in answers 404 before any sign-in check, to a
   * guest and a signed-in caller alike, and writes nothing, and the summary leaves the points
   * out. Rows already written stay. Off until decision 9 (Track SW, SW0a-10).
   */
  LUMENS_ENABLED?: string;
  /**
   * Allora fix retest, Phase 1: "true" creates check rows and runs the baseline when a weekly
   * decision is committed. Anything else, or KV `decision_checks:off`, keeps it off
   * (worker/decisionCheckFlags.ts).
   */
  DECISION_CHECKS_ENABLED?: string;
  /** Allora fix retest, Phase 2: "true" lets the daily job and manual retest fetch. Same off-switch. */
  DECISION_RETEST_ENABLED?: string;
  TON_API_KEY?: string;
  /**
   * Hard network gate for chain payments and proof anchors: `testnet` | `mainnet`.
   * Must match TON merchant address testnet flag and CHAIN_TON_* / CHAIN_XDC_* hosts.
   */
  CHAIN_NETWORK?: string;
  /** Toncenter Index API base (v3), e.g. https://toncenter.com/api/v3 or testnet equivalent. */
  CHAIN_TON_API_BASE?: string;
  /** TonAPI base for the same network, e.g. https://tonapi.io or https://testnet.tonapi.io. */
  CHAIN_TON_API_FALLBACK_BASE?: string;
  /** XDC JSON-RPC URL (Apothem or mainnet). */
  CHAIN_XDC_RPC_URL?: string;
  /** Feature flag: enable audit citation anchoring writers (`true` / `false`). */
  PROOF_ANCHOR_ENABLED?: string;
  /** Optional TON CitationRegistry contract address override. */
  TON_CITATION_CONTRACT_ADDRESS?: string;
  /** Feature flag: enable XDC weekly re-check path (`true` / `false`). */
  PROOF_XDC_ENABLED?: string;
  /**
   * Feature flag: SMB Launchpad routes (`true` / `false`). Required in staging and production;
   * routes return 404 without it. Unset in local dev (ENVIRONMENT unset) is on; explicit `false` always disables.
   */
  LAUNCHPAD_ENABLED?: string;
  /** Feature flag: allow mainnet contract registration (`true` / `false`). Off until contract audit + legal sign-off. */
  LAUNCHPAD_MAINNET_ENABLED?: string;
  /** Launchpad RPC endpoints (https). Fall back to public RPCs; set a provider with an SLA in production. */
  LAUNCHPAD_RPC_XDC_TESTNET?: string;
  LAUNCHPAD_RPC_XDC_MAINNET?: string;
  LAUNCHPAD_RPC_POLYGON_TESTNET?: string;
  LAUNCHPAD_RPC_POLYGON_MAINNET?: string;
  /** Testnet-only factory address overrides (mainnet addresses must be committed in services/launchpad/contracts.ts). */
  LAUNCHPAD_FACTORY_XDC_TESTNET?: string;
  LAUNCHPAD_FACTORY_POLYGON_TESTNET?: string;
  /** Testnet-only dev escape hatch: skip the on-chain deployment check at registration (`true`). Ignored on mainnet. */
  LAUNCHPAD_SKIP_CHAIN_VERIFY?: string;
  /**
   * Trust Network (docs/plans/trust-network-additive-plan.md). Flags follow the
   * Launchpad rule: `true` / `false`; unset is on in local dev only.
   */
  TRUST_RECEIPTS_ENABLED?: string;
  DOMAIN_VERIFY_ENABLED?: string;
  /** Brand kit and asset check routes (Track MK-1). Off unless "true". */
  MK_ASSET_CHECK_ENABLED?: string;
  /** "true" turns on the MK-1b guided brand essence interview. Needs MK_ASSET_CHECK_ENABLED too. */
  MK_BRAND_INTERVIEW_ENABLED?: string;
  /** Model-written marketing drafts as prepared assets (Track MK-2). Off unless "true". */
  MK_DRAFTS_ENABLED?: string;
  /** Free drafts per UTC day (default 1, never unlimited). */
  DRAFT_DAILY_LIMIT?: string;
  /** Paid plans: drafts per UTC month (default 30, never unlimited). */
  DRAFT_MONTHLY_BUNDLES?: string;
  /** Paid plans: model tokens per UTC month across drafts (default 400000, never unlimited). */
  DRAFT_MONTHLY_TOKENS?: string;
  /** Secret. Ed25519 private JWK (JSON) that signs Trust Receipts and Signed Audit Receipts. Generate with `npm run keys:receipt`. */
  RECEIPT_SIGNING_KEY?: string;
  /** JSON array of retired Ed25519 public JWKs still published so old receipts verify. */
  RECEIPT_RETIRED_PUBLIC_KEYS?: string;
  /**
   * "true" lets the daily Citation Watch cron record runs.
   * The built-in probe records not_measured until a product per-prompt adapter is connected.
   */
  CITATION_WATCH_LIVE?: string;
  /** Optional JSON override of per-engine Citation Watch thresholds. A bad field keeps the default. */
  CITATION_WATCH_THRESHOLDS?: string;
  /**
   * "true" runs the daily Visibility Watch for enrolled sites. Absent and any other off value skip the tick
   * and answer 404 on /visibility-watches. Default "false" in wrangler vars.
   */
  VISIBILITY_WATCH_ENABLED?: string;
  /** Per-agency UTC-month cap, in cents, for Visibility Watch model calls. Unset uses 200. */
  VISIBILITY_WATCH_BUDGET_CENTS?: string;
  /** Estimated cents charged to the cap for one Visibility Watch model call. Unset uses 5. */
  VISIBILITY_WATCH_LLM_CENTS?: string;
  /**
   * "true" accepts signed lsi.listing_created posts and sends Suite events to SUITE_LSI_WEBHOOK_URL.
   * Absent and any other off value answer 404 on /lsi/events and send nothing. Default "false".
   */
  SUITE_LSI_BRIDGE_ENABLED?: string;
  /**
   * "true" opens the opt-in Suite workspace to LSI org link, the revocable MCP credential,
   * and v2 handoff events. Absent and any other off value answer 404. Default "false".
   */
  SUITE_LSI_LINK_ENABLED?: string;
  /**
   * Secret. HTTPS URL Suite posts signed events to. Set with `wrangler secret put SUITE_LSI_WEBHOOK_URL`.
   * Not a wrangler var. Query strings are refused.
   */
  SUITE_LSI_WEBHOOK_URL?: string;
  /**
   * Secret. HMAC for posts Suite sends to LSI. Same bytes as LSI SUITE_BRIDGE_INBOUND_SECRET.
   * At least 32 characters. `wrangler secret put SUITE_LSI_OUTBOUND_SECRET`.
   */
  SUITE_LSI_OUTBOUND_SECRET?: string;
  /**
   * Secret. HMAC for posts LSI sends to Suite. Same bytes as LSI SUITE_BRIDGE_OUTBOUND_SECRET.
   * At least 32 characters. `wrangler secret put SUITE_LSI_INBOUND_SECRET`.
   */
  SUITE_LSI_INBOUND_SECRET?: string;
  /** Optional previous inbound secret, accepted during a rotation. */
  SUITE_LSI_INBOUND_SECRET_PREVIOUS?: string;
  /**
   * Secret. Older single secret. Used for a direction when that direction's secret is unset.
   * At least 32 characters. Prefer the two secrets above, matching LSI.
   */
  SUITE_LSI_WEBHOOK_SECRET?: string;
  /**
   * "true" opens the crew board and the Fixer publish step. Absent and any other off value answer 404.
   * Default "false". Publish still requires an approved inbox item.
   */
  VISIBILITY_CREW_ENABLED?: string;
  /** Secret. Google Business Profile OAuth client id. `wrangler secret put GBP_OAUTH_CLIENT_ID`. */
  GBP_OAUTH_CLIENT_ID?: string;
  /** Secret. Google Business Profile OAuth client secret. `wrangler secret put GBP_OAUTH_CLIENT_SECRET`. */
  GBP_OAUTH_CLIENT_SECRET?: string;
  /** Secret. Google Business Profile refresh token. `wrangler secret put GBP_OAUTH_REFRESH_TOKEN`. */
  GBP_OAUTH_REFRESH_TOKEN?: string;
  /**
   * "true" opens the white-label console, public scorecards, referrals and listing drafts.
   * Absent and any other off value answer 404. Default "false".
   */
  VISIBILITY_GROWTH_ENABLED?: string;
  /** Daily Signed Audit Receipt cap per account. Unset uses 10. Integer 1 to 1000. The day starts at 00:00 UTC (11:00 in Sydney during AEDT). */
  AUDIT_RECEIPT_DAILY_QUOTA?: string;
  /**
   * "true" allows minting Signed Audit Receipts. Unset and any other value refuse minting.
   * Owner revoke and operator revoke stay available. Public verify stays available.
   * Default "false" in wrangler vars.
   */
  AUDIT_RECEIPTS_ENABLED?: string;
  /**
   * Secret. HMAC-SHA256 key for the account hash on a Signed Audit Receipt.
   * Set with `wrangler secret put AUDIT_RECEIPT_ACCOUNT_HMAC_KEY` only. Not a wrangler var.
   * At least 32 bytes, and it must not equal RECEIPT_SIGNING_KEY. Minting returns 503
   * and signs nothing when it is missing, too short, or the same as the signing key.
   * Rotating it changes account hashes on receipts signed after the rotation.
   */
  AUDIT_RECEIPT_ACCOUNT_HMAC_KEY?: string;
  /** Days since last_proved_at that a verified domain with no failures may still be signed. Unset uses 10. Integer 1 to 365. */
  AUDIT_RECEIPT_DOMAIN_FRESH_DAYS?: string;
  /** DNS-over-HTTPS JSON endpoint for domain verification. Default https://cloudflare-dns.com/dns-query. */
  DOMAIN_VERIFY_DOH_URL?: string;
  /** DataForSEO API login (hosted LLM Mentions / SERP). Pair with DATAFORSEO_PASSWORD. */
  DATAFORSEO_LOGIN?: string;
  DATAFORSEO_PASSWORD?: string;
  /**
   * Budget hard-stop kill-switch: `off` (never halt), `soft` (alerts only),
   * `hard` (policy-driven). Unset defaults to hard. Soft-alert era should set
   * `soft` or leave policies with hard_stop_enabled=0 until invoice validation.
   */
  BUDGET_ENFORCEMENT?: string;
  /** Feature flags (string "true" / "false"). */
  ORACLE_SERVER_ENABLED?: string;
  /**
   * When "true", Oracle SSE may auto-invoke research_keywords via message regex.
   * Default off: require invokeTool + confirmTool for paid tool side effects.
   */
  ORACLE_AUTO_TOOLS?: string;
  /** Oracle chat tool loop for every signed-in plan (docs/rea/agentic-oracle/Blueprint.md). Off by default. */
  ORACLE_AGENT_ENABLED?: string;
  /** Change-only Oracle notes on citation watch runs. Needs CITATION_WATCH_LIVE. Off by default. */
  WATCH_AGENT_ENABLED?: string;
  /** Optional JSON override of per-plan Oracle tool-loop limits (worker/oracleAgent/limits.ts). */
  ORACLE_AGENT_LIMITS?: string;
  /** Optional cap on Oracle agent turns per UTC day across all accounts. */
  ORACLE_AGENT_GLOBAL_TURNS?: string;
  /** Optional cap on Oracle agent turns per UTC day per client IP. */
  ORACLE_AGENT_IP_TURNS?: string;
  /** When "true", account memory recall uses the full-text index with RRF and recall budgets (worker/memoryRecall.ts). */
  MEMORY_RECALL_V2?: string;
  /** When "true", chat facts are extracted by a model into typed kinds (worker/memoryExtract.ts); the regex stays as fallback. */
  MEMORY_LLM_EXTRACT?: string;
  /** When "true", memory writes respect trust tiers: a lower source cannot change, confirm or delete a higher one (worker/memoryTrust.ts). */
  MEMORY_TRUST_WRITES?: string;
  /** When "true", recalled memory is labelled by where it came from and the honesty check trusts only the owner's facts (worker/memoryTrust.ts). */
  MEMORY_TRUST_LABELS?: string;
  AUDIT_QUEUE_ENABLED?: string;
  /** Google PageSpeed Insights API key (optional hosted). */
  PAGESPEED_API_KEY?: string;
  /** Patchright / local crawler base URL for browse_* MCP tools (optional). */
  PATCHRIGHT_URL?: string;
  /** Shared secret for the crawler sidecar (optional; maps to x-crawler-token). */
  CRAWLER_TOKEN?: string;
  /** Cloudflare Service Binding to the luminara-browser edge Worker & BrowserNodeRelay DO. */
  LUMINARA_BROWSER?: Fetcher;
  /** Public base URL of the Luminara Browser Mesh relay (default https://browser.luminarasuite.com). */
  BROWSER_MESH_URL?: string;
  /** Shared Worker-to-Worker secret for LUMINARA_BROWSER Service Binding (wrangler secret put). */
  LUMINARA_MESH_SECRET?: string;
  /**
   * "true" lets rendered audits, browse_observe and crew read-back use the hosted
   * Luminara Browser /v1 API when no desktop node is paired. Default "false".
   */
  LUMINARA_BROWSER_RUNS_ENABLED?: string;
  /** Secret. Bearer token for the hosted browser API. `wrangler secret put LUMINARA_BROWSER_API_KEY`. */
  LUMINARA_BROWSER_API_KEY?: string;
  /** Optional secret. Shared LUM-SIG-V2 citation HMAC key matching Browser LUMINARA_CITATION_SECRET. */
  LUMINARA_BROWSER_SOURCE_SECRET?: string;
  /**
   * Optional https origin for POST /v1/contents.
   * Unset uses https://browser.luminarasuite.com, except when ENVIRONMENT is staging.
   * Staging must set this to a non-production https origin. The production host is refused.
   */
  LUMINARA_BROWSER_API_URL?: string;
  /**
   * Search Console OAuth. Off until Google verifies the read-only scope.
   * Absent and "false" both stay off. Do not set this true in production before verification.
   */
  GSC_OAUTH_ENABLED?: string;
  /** Client proof report routes (MK-P). Absent and "false" return a disabled response and read nothing. */
  MK_PROOF_REPORT_ENABLED?: string;
  /** Server-side Search Console read (searchanalytics.query, webmasters.readonly only). Absent and "false" fetch nothing. */
  GSC_READ_ENABLED?: string;
  /**
   * "true" sends Suite SEO and AEO research through the staging tool gateway.
   * Absent and "false" keep the existing provider path. Staging wrangler sets this true.
   * Default and production stay false.
   */
  TOOL_GATEWAY_ENABLED?: string;
  /**
   * Supervised SEO, AEO, and GEO actions. Staging and test only.
   * Staging wrangler sets this true. Default and production stay false.
   * Production refuses the routes even if this is flipped.
   */
  SUPERVISED_ACTION_ENABLED?: string;
  /** Cancel window in seconds for approved sends and publishes. Default 30. */
  SUPERVISED_CANCEL_WINDOW_SEC?: string;
  /**
   * Gateway origin. Empty disables calls. Staging accepts only
   * https://luminara-gateway-staging.<account>.workers.dev; production accepts only
   * https://luminara-gateway.<account>.workers.dev or https://gateway.luminarasuite.com.
   */
  TOOL_GATEWAY_URL?: string;
  /**
   * Secret. HMAC key for Suite requests to the gateway (header X-Luminara-Signature).
   * Set with `wrangler secret put LUMINARA_GATEWAY_HMAC_SUITE` only. Not a wrangler var.
   */
  LUMINARA_GATEWAY_HMAC_SUITE?: string;
  /**
   * Secret. HMAC key that verifies gateway quotes and receipts.
   * Set with `wrangler secret put LUMINARA_GATEWAY_SIGNING_SECRET` only. Not a wrangler var.
   * It must match the gateway's LUMINARA_GATEWAY_SIGNING_SECRET. Never log it.
   */
  LUMINARA_GATEWAY_SIGNING_SECRET?: string;
  /**
   * Track MK-3 approved publish. Absent and "false" both stay off. Off refuses new publishes and
   * moves handed-off scheduled posts back to draft on the next publish-route hit.
   */
  MK_PUBLISH_ENABLED?: string;
  /**
   * Track MK-4 agency approvals and portfolio. Absent and "false" both stay off. Off refuses the
   * /agency routes; a saved client sign-off rule still stops staff approving alone on the publish route.
   */
  MK_AGENCY_ENABLED?: string;
  /** Secret that AES-GCM encrypts connector credentials in D1 (`connector_connections` and `mcp_external_servers`). Worker secret. */
  CONNECTOR_ENCRYPTION_KEY?: string;
  /** Optional previous secret accepted for decryption during key rotation. */
  CONNECTOR_ENCRYPTION_KEY_PREVIOUS?: string;
  /**
   * Homepage hero experiment. "true" assigns lx_hero on the first HTML response for /.
   * Anything else serves the employee headline and does not write the cookie.
   * Staging is "true". Production stays "false" until the owner turns it on.
   */
  HERO_AB_ENABLED?: string;
  /**
   * "true" lets hosted chat answer a social-post request as Luminara Social.
   * Absent and anything other than an on value keep the Oracle prompt.
   * Social drafts only: it does not publish, schedule or send.
   */
  CREW_SOCIAL_ENABLED?: string;
  /**
   * "true" offers the Orbit app shell to web accounts created on or after
   * ORBIT_SHELL_SINCE. Off, absent or any other value: everyone keeps the current app.
   * Staging is "true". Production stays "false" until the owner turns it on.
   */
  ORBIT_SHELL?: string;
  /** First day (YYYY-MM-DD, UTC) of account creation that gets Orbit. Empty: no account by age. */
  ORBIT_SHELL_SINCE?: string;
  /**
   * "true" adds the mission-control stage, command bar, week tiles, character motion, receipt seal and
   * decision cards to Home. Only matters while the shell is on. Off, absent or any other value: Home
   * has none of them. Staging is "true".
   */
  ORBIT_STAGE?: string;
  /**
   * "true" turns on GET /api/activity, the Orbit Home feed. Off, absent or any other value:
   * the route answers 404 like an unknown route. Staging is "true". Production stays "false".
   */
  ORBIT_ACTIVITY?: string;
  /**
   * "true" puts the Orbit shell inside the Telegram Mini App and lets the bot send Orbit cards
   * (/home and the approval push). Only matters while ORBIT_SHELL is on. Off, absent or any other
   * value: the Mini App and the bot behave as before. Staging is "true". Production stays "false".
   */
  ORBIT_TELEGRAM?: string;
  /**
   * "true" lets the Android app show Orbit. /api/health reports `orbit.android` as true only
   * when this and ORBIT_ACTIVITY are both on; it does not depend on ORBIT_SHELL or the web's account-age day.
   * Staging is "true". Production stays "false".
   */
  ORBIT_ANDROID?: string;
  /**
   * "true" turns on per-project approval rules: publish, spend, send and delete ask by
   * default, and the Rules API and panel work. It changes what connected agents may do and needs
   * migration 0073 first. Off, absent or any other value: governance is exactly as before.
   */
  ORBIT_RULES?: string;
  /**
   * "true" lets an approved post be sent through Buffer, or handed back to open on X.
   * Absent and anything other than an on value refuse the route. Replies and direct messages stay refused.
   */
  CREW_SOCIAL_PUBLISH_ENABLED?: string;
  /**
   * "true" writes an opt-in idea brief at local 08:00 and a Monday review in that hour.
   * Absent and anything other than an on value skip the sweep.
   */
  CREW_SOCIAL_BRIEF_ENABLED?: string;
  /** Encrypts the per-account Buffer token. `wrangler secret put SOCIAL_TOKEN_KEY`. Not a wrangler var. */
  SOCIAL_TOKEN_KEY?: string;
  /** Google OAuth client id for the read-only Search Console scope (Worker secret). */
  GOOGLE_OAUTH_CLIENT_ID?: string;
  /** Google OAuth client secret (Worker secret). */
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  /** Encrypts the Search Console refresh token at rest. `wrangler secret put GSC_TOKEN_KEY`. */
  GSC_TOKEN_KEY?: string;
  /** MCP OAuth signing secret. Required in production; staging/local may fall back to AUTH_WEBHOOK_SECRET / BOT_TOKEN. */
  MCP_OAUTH_SECRET?: string;
  /** Challenge body for https://<host>/.well-known/mcp-registry-auth. Unset until the owner publishes. */
  MCP_REGISTRY_AUTH_TOKEN?: string;
  /**
   * Optional Cloudflare Workers Rate Limiting bindings (edge-local within a colo).
   * Configured via wrangler `ratelimits`. Absent in unit tests / older deploys.
   */
  API_RATE_LIMITER?: { limit: (opts: { key: string }) => Promise<{ success: boolean }> };
  HIGH_COST_RATE_LIMITER?: { limit: (opts: { key: string }) => Promise<{ success: boolean }> };
  /** Atomic per-colo backstop for public auth messaging (password reset / OTP). */
  AUTH_MESSAGING_LIMITER?: { limit: (opts: { key: string }) => Promise<{ success: boolean }> };
  /** Durable Object namespace for Oracle chat sessions. */
  ORACLE_SESSION?: DurableObjectNamespace;
  /** Free daily meter. One SQLite object per account per UTC day. */
  DAILY_QUOTA?: DurableObjectNamespace;
  /** Queue producer for long-running audits. */
  AUDIT_JOBS?: Queue;
  /** Optional Sentry DSN (wrangler secret). Unset disables the Worker SDK. */
  SENTRY_DSN?: string;
  /** Optional Sentry release tag. Defaults to luminara-suite. */
  SENTRY_RELEASE?: string;
  /**
   * Optional Cloudflare Vectorize index for account memory RAG.
   * Provision index then bind in wrangler; code falls back to D1 keyword search.
   */
  MEMORY_VECTORS?: VectorizeIndex;
  /**
   * Optional Workers AI binding. Bound for the hosted chat fallback and crew drafts
   * (worker/workersAiFallback.ts). Memory embeddings stay off while no vector index is
   * configured: worker/memoryRag.ts embeds nothing then.
   */
  AI?: Ai;
  /** Azure AI Search (vector memory). */
  AZURE_AI_SEARCH_ENDPOINT?: string;
  AZURE_AI_SEARCH_KEY?: string;
  AZURE_AI_SEARCH_INDEX?: string;
  /** Google Vertex Vector Search REST endpoint + bearer token. */
  GCP_VERTEX_VECTOR_ENDPOINT?: string;
  GCP_VERTEX_ACCESS_TOKEN?: string;
  /** Optional IPFS HTTP/Pinata pinning endpoint and JWT for encrypted Memory Vault snapshots. */
  IPFS_PINNING_URL?: string;
  IPFS_PINNING_JWT?: string;
  /**
   * Dark-launch switch for Luminara CRM Agentic Middle Layer bridge (0060).
   * Must be "true" alongside CRM_BASE_URL; unset/false keeps all /api/crm/* routes and CRM MCP tools inert.
   */
  CRM_BRIDGE_ENABLED?: string;
  /**
   * MK-2b: turns AI answer samples into competitor_gap findings (POST /projects/:id/competitor-gaps/refresh).
   * Default "false": the route answers 404 and the dashboard panel stays hidden.
   */
  MK_COMPETITOR_GAPS_ENABLED?: string;
  /** Canonical Luminara CRM origin (e.g. https://crm.luminarasuite.com). */
  CRM_BASE_URL?: string;
  /** Base64 32-byte Ed25519 private seed (or PKCS8 DER) used to sign 60s single-use CRM launch assertions. */
  CRM_BRIDGE_SIGNING_KEY_B64?: string;
  /** Shared HMAC-SHA256 secret for server-to-server Suite <-> CRM provisioning and outcome webhooks. */
  CRM_BRIDGE_SHARED_SECRET?: string;
  /** Optional previous shared HMAC-SHA256 secret accepted during zero-downtime secret rotation. */
  CRM_BRIDGE_SHARED_SECRET_PREVIOUS?: string;
  /** Secret used to AES-256-GCM encrypt CRM Service Passport tokens stored in D1 (`suite_crm_links`). */
  CRM_BRIDGE_ENCRYPTION_KEY?: string;
  /** Optional previous AES-256-GCM encryption secret for zero-downtime key rotation. */
  CRM_BRIDGE_ENCRYPTION_KEY_PREVIOUS?: string;
}

/** Minimal Vectorize binding shape (Cloudflare runtime). */
export interface VectorizeIndex {
  upsert(
    vectors: Array<{ id: string; values: number[]; metadata?: Record<string, unknown> }>,
  ): Promise<unknown>;
  query(
    vector: number[],
    options: { topK: number; returnMetadata?: string; filter?: Record<string, unknown> },
  ): Promise<{ matches: Array<{ id: string; score: number; metadata?: Record<string, unknown> }> }>;
  deleteByIds?(ids: string[]): Promise<unknown>;
}

/** Minimal Workers AI binding. */
export interface Ai {
  run(
    model: string,
    input: {
      chat_template_kwargs?: { enable_thinking: boolean };
      messages?: Array<{ role: string; content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> }>;
      prompt?: string;
      stream?: boolean;
      max_tokens?: number;
      temperature?: number;
      /** Declared by the binding's text-generation input in `@cloudflare/workers-types`. */
      top_p?: number;
      seed?: number;
    } | { text: string[] },
  ): Promise<any>;
}
