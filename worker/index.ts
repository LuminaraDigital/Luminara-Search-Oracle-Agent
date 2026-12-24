/**
 * Luminara Suite - Cloudflare Worker
 *
 * Serves the built Vite app as static assets and exposes a small API:
 *   GET  /api/health                      which providers are configured server-side
 *   GET  /api/auth/session                current Telegram or Firebase identity (if signed in)
 *   GET  /api/boot                        signed-in workspace, quota, and session cookie
 *   POST /api/auth/reset-password         IP-throttled password reset (anti-enumeration)
 *   POST /api/auth/sign-up                IP-throttled Identity Toolkit sign-up, then verification mail
 *   POST /api/auth/sign-in                IP-throttled Identity Toolkit sign-in
 *   POST /api/auth/refresh                IP-throttled ID token renewal for native clients
 *   POST /api/auth/google                 IP-throttled Google ID token exchange for native clients
 *   POST /api/auth/request-otp            IP-throttled OTP (Twilio when enabled; else 501)
 *   POST /api/auth/verify-otp             IP-throttled OTP verify (when SMS enabled)
 *   POST /api/auth/send-verification      Dual-key email verification trigger (neutral body)
 *   POST /api/auth/link                   explicit Telegram + Firebase link ({ confirm: true })
 *   GET  /api/enrichment/entity           signed-in Wikidata & Wayback Machine edge resolution with KV cache
 *   POST /api/providers/:id/<path>        authenticated proxy to LLM / search / scrape vendors
 *   *    /api/sidecars/:id/<path>         relay to self-hosted helpers: "languagetool" (Writing check)
 *                                         and "umami" (Results tracking); allow-listed, not metered
 *   POST /api/telegram/webhook            Telegram bot updates (secret-token protected)
 *   POST /api/telegram/auth               validates Mini App initData, returns user + plan
 *   POST /api/telegram/invoice            creates a Telegram Stars invoice link for a plan
 *   GET  /api/findings?domain=            signed-in Instant Audit findings board (D1)
 *   POST /api/findings/bulk               upsert crew findings by stable_key (never Oracle validators)
 *   PATCH /api/findings/:id               status / owner / due_at (:id may be a stable key with body.domain)
 *   GET/PUT /api/audits/history           signed-in Instant Audit history (D1); the browser list is a cache
 *   POST /api/privacy/export|delete       self-serve GDPR export / soft-delete
 *   GET/POST /api/email/unsubscribe       one-click welcome-mail opt-out (D1)
 *
 * Provider keys and the bot token live only here (wrangler secrets), never in the client bundle.
 * Firebase ID tokens are verified with Google JWKS (FIREBASE_PROJECT_ID); no Admin private key needed.
 */

import type { Env } from './env';
import { orbitShellHealth } from './orbitShell';
import { handleActivityRoute } from './orbitActivity';
import type { HostedIdentity } from './userTypes';
import { validateInitData, createTelegramSessionToken } from './telegramAuth';
import { bearerFromAuthorization, verifyFirebaseIdToken } from './firebaseAuth';
import { handleAccountBoot } from './accountBoot';
import { withStageTiming } from './serverTiming';
import { canonicalPublicFile, decoratePublicHtml, LONG_PUBLIC_CACHE } from './staticPublicCache';
import {
  handleTelegramUpdate,
  handleTelegramPaymentUpdate,
  isTelegramPaymentUpdate,
  createInvoiceLink,
  refundStarsCharge,
  runStarsChargeSweep,
  runPaymentSupportSweep,
  normalizePlanId,
  PLANS,
  planCapsFor,
  publicPlanCatalogue,
} from './telegramBot';
import { createTonInvoice, verifyTonPayment, sweepTonPendingOrders, isTonPaymentConfigured, isTonAddressConfirmed, isTonCheckoutOpen, TON_IN_TELEGRAM_ERROR, TON_PRICING, JETTON_PRICING, JETTON_CHECKOUT_LIVE } from './tonPayment';
import { listSupportRequests } from './paymentSupport';
import { resolveChainNetwork } from './chainNetwork';
import { probeXdcRpcCached } from './chain/xdcRpc';
import { activateLicenseKey, generateLicenseKeys, importLicenseKeys } from './licenseService';
import { TERMS_HTML, buildTermsHtml } from './termsPolicy';
import { trustPageResponse } from './trustPages';
import { DELETE_ACCOUNT_HTML, maybeServeAndroidLegalHtml } from './androidLegalHtml';
import { isAndroidPlayClientSearch } from '../services/legal/playClient';
import { markdownForPath } from '../services/marketing/agentMarkdown';
import { AI_TXT, LLMS_TXT, SITEMAP_XML, applyHostRobots, buildSitemapXml, robotsTxtForHost } from './crawlDocuments';
import { heroAbEnabled } from '../services/marketing/heroExperiment';
import { maybeServeMarketingHtml, maybeServeReceiptHtml, maybeServeShareHtml, withHeroAbFlag, withSkippedBootSplash } from './marketingShell';
import { desktopLatestJson, desktopWindowsDownload } from './desktopDownloads';
import { resolveAppView } from '../utils/marketingRoutes';
import { AppView } from '../types';
import {
  MAX_BODY_BYTES,
  MAX_SMALL_BODY_BYTES,
  RateLimiter,
  clientIp,
  readBody,
  withAssetCache,
  withSecurityHeaders,
} from './security';
import {
  AccountLinkRefusedError,
  linkTelegramAndFirebase,
  getWorkspace,
  putWorkspace,
  listAllUsers,
  withAccountId,
  upsertAppUser,
} from './userStore';
import { getOrCreateUserOrg, hasPermission } from './enterpriseStore';
import { auditOrgIdFor, recordAuditLog, getAuditLogs, recordAuditLogBestEffort, getAuditChainEntries, verifyAuditChain } from './auditLog';
import { isAdminAuthorized } from './adminAuth';

import { applyCorsHeaders, corsHeaders, getSessionCookieToken, identify, json, secretEquals, billingId, sha256Hex, sessionIsTelegramUser } from './workerUtils';
import { getActiveSubscription, mapHostedEntitlement, readQuotaSnapshot } from './quotaMiddleware';
import { handleReferralRoute } from './referrals';
import { handleIdeaScoutRoute } from './ideaScout';
import { proxySidecar, isSidecarConfigured, type SidecarId } from './sidecarRelay';
import { handleBrowserMeshRoute, isBrowserMeshConfigured } from './browserMeshRoute';
import { proxyProvider, PROVIDERS } from './providerRelay';
import { runSentinelScan, handleSentinelRoute } from './sentinel';
import { handleEntityEnrichment } from './enrichmentService';
import { handleAgentAttestation } from './attestationService';
import { recordAuditProof, verifyAuditProof, generateBadgeResponse } from './proofService';
import { checkTelegramUpdateThrottle } from './webhookThrottle';
import {
  guardApiRoute,
  identifiedForRequest,
  buildSessionCookie,
  buildLogoutCookie,
  refuseCrossSiteSessionWrite,
  mintOpaqueSession,
  revokeOpaqueSession,
  revokeSessionsForDeletedUser,
  isOpaqueSessionId,
  looksLikeJwt,
} from './authMiddleware';
import { guardApiAccessRoute, resolveMcpUser } from './apiAccess';
import { isOracleAgentEnabled } from './oracleAgent/admission';
import { handleShareRoute } from './shareService';
import { handleFindingsRoute } from './findingsService';
import { handleCompetitorGapRoute } from './competitorGaps';
import { handleAuditHistoryRoute } from './auditHistoryRoute';
import { handleGcpOidcRoute } from './gcpOidc';
import { handleWifSmokeRoute } from './wifSmoke';
import { handleLlmCrawlerRoute } from './llmCrawlerRoute';
import { handleProbeCrawlRoute } from './probeCrawlRoute';
import { declaredKeysOf, handleMcpRequest, listMcpToolCatalogue } from './mcpServer';
import { actionTypeForRequest } from './mcpActionMap';
import { crewRoute, runCrewTick } from './crewProfiles';
import { getBudgetStatus, upsertBudgetPolicy, approveBudgetResume } from './budgets';
import {
  listActionRequests,
  getOwnedToolRequest,
  approvalConsequence,
  approveActionRequest,
  denyActionRequest,
} from './mcpGovernance';
import {
  handleOracleChatSse,
  handleOracleSessionControlRoute,
  isOracleServerEnabled,
} from './oracleChat';
export { OracleSession } from './oracleSession';
import { handlePagespeedRoute } from './pagespeedRoute';
import { handleDeployReadbackRoute } from './deployReadback';
import {
  enqueueAuditRun,
  getAuditRun,
  isAuditQueueEnabled,
} from './auditQueue';
import { handleAuditScoutRun } from './auditScoutRun';
import { dispatchQueueBatch } from './queueDispatch';
import { MCP_OAUTH_PUBLIC_CORS, handleMcpOAuthRoute, listAgentConnections, revokeAgentConnection } from './mcpOAuth';
import { handleDeviceOAuthRoute } from './deviceOAuth';
import { handleMcpRegistryAuth, handleOAuthDiscovery } from './mcpOAuthDiscovery';
import { pruneMcpOAuthRefreshRows } from './mcpOAuthRefresh';
import { enforceMcpOauthIpLimit, MCP_OAUTH_REGISTER_PER_MIN, MCP_OAUTH_TOKEN_PER_MIN } from './mcpLimits';
import { executeOracleGatewayTask, type OracleGatewayRequest } from './oracleGateway';
import { confirmMemoryFact, createMemoryFact, listMemoryFacts } from './memoryService';
import { handleUnifiedMemoryRoute } from './unifiedMemoryRouter';
import { handleMemoryVaultRoute } from './memoryVaultService';
import { handleAgentHabitatRoute } from './selfDrivingHabitat';
import { compileDenialRule } from './denialRule';
import { deepHealth, handleCspReport, handleSecurityTxt } from './trustEndpoints';
import { handleFirebaseAuthProxy } from './firebaseAuthProxy';
import { handleMicrosoftIdentityAssociation } from './microsoftIdentityAssociation';
import { handlePrivacyRoute, purgeExpiredPrivacyDeletes, purgeExpiredPrivacyExports } from './privacyService';
import { isCronMapped, jobsForCron, shouldRunScheduledJob } from './scheduledJobs';
import { ingestProductAnalytics } from './productAnalytics';
import { handleWeeklyDecisionsRoute, sendWeeklyDecisionDigest } from './weeklyDecisionService';
import { handlePublishRoute, isPublishPath } from './publishRoutes';
import { handleAgencyRoute, isAgencyPath } from './agencyRoutes';
import { handleWeeklyReportRoute, sendWeeklyVisibilityEmails } from './weeklyVisibilityEmail';
import { handleFixDraftRoute } from './fixDraftRoute';
import { handleGscRoute } from './gscOAuth';
import { handleToolGatewayRoute } from './toolGatewayRoute';
import { handleSupervisedActionRoute } from './supervisedActionRoute';
import { handleSocialPublishRoute } from './socialPublish';
import { handleSocialBriefRoute, runSocialBriefTick } from './socialBrief';
import { handleDreamingRoute } from './dreamingService';
import { handleRsiRoute } from './rsiRoutes';
import { handleEnquiryDeskRoute } from './enquiryDeskService';
import { handleRecoveryRoute, sweepDueRecoveryRuns } from './recoveryCampaignService';
import { handleCmsMcpRoute } from './cmsMcpRelay';
import { handleConnectorsRoute } from './connectorsRoutes';
import { handleCrmBridgeRoute, handleCrmOutcomeWebhook } from './crmRoutes';
import { crmBridgeOrigin, isCrmBridgeEnabled } from './crmBridgeClient';
import { runRsiSkillCurator } from './rsiCurator';
import { runPostingReflection } from './rsiPosting';
import { handleLaunchpadRoute } from './launchpadService';
import { handleTrustReceiptsRoute, isTrustReceiptsEnabled, revokeGatewayIssuedReceipts, TrustReceiptsTableMissing } from './trustReceipts';
import { decisionChecksHealth } from './decisionCheckFlags';
import { handleCitationWatchRoute, runCitationWatchTick } from './citationWatch';
import { handleLsiInbound } from './suiteLsiBridge';
import { handleSuiteLsiLinkRoute } from './suiteLsiLink';
import { handleVisibilityWatchRoute, runVisibilityWatchTick, visibilityApiEnabled } from './visibilityWatch';
import { handleVisibilityCrewRoute, visibilityCrewEnabled } from './visibilityCrew';
import { handlePublicScorecard, handleVisibilityGrowthRoute, visibilityGrowthEnabled } from './visibilityGrowth';
import { handleAuditReceiptRoute, revokeSignedAuditReceipt } from './auditReceipts';
import { own } from '../services/own';
import { enforceRequestSigning, isRequestSigningRequired, verifyAuthWebhookFallback } from './requestSigning';
import { handleDomainVerificationRoute, isDomainVerifyEnabled, recheckVerifiedDomains } from './domainVerification';
import { isReceiptSigningConfigured } from './receiptSigning';
import { handleMemoryRagRoute } from './memoryRag';
import { handleBudgetReconcileRoute } from './invoiceReconcile';
import { handleCreateStripeCheckoutSession, handleStripeSessionStatus, handleBillingSummary, handleStripeWebhook, isStripeCheckoutLive } from './stripePayment';
import { enforceAppCheckRequest } from './appCheck';
import { bindWorkerSentry, reportWorkerException } from './sentry';
import {
  enforceDualRateLimit,
  enforceDualKeySlidingLimit,
  enforceEdgeBindingLimit,
  projectAdminUser,
  rateLimitedResponse,
  sanitizeWorkspaceWrite,
  withRateLimitHeaders,
} from './securityHardening';
import { handlePasswordResetRequest, handleSendVerification } from './authTollFraud';
import { handleRequestOtp, handleVerifyOtp } from './authOtpSms';
import { handleAssetLinks } from './assetLinks';
import { handleSignIn, handleGoogleSignIn, handleTokenRefresh, handleSignUp } from './authCredentialGateway';
import { settleFirebaseErase } from './accountDeletion';
import { handleEmailUnsubscribe, runWithWaitUntil } from './welcomeEmail';

export { DailyQuota } from './dailyQuota';
import { createProject, deleteProject, getProject, setProjectIndustry } from './projectService';
import { handleIndustryWorkspaceRoute } from './workspaceRoutes';
import { handleBrandKitRoute, isBrandKitPath } from './brandKitRoutes';
import { handleMarketingDraftsRoute, isMarketingDraftsPath } from './marketingDrafts';
import { accountForProjectPath, accountForReportId, createTargetAccount, listVisibleProjects } from './tenantGate';
import { assertNewClientAllowed } from './clientWorkspace';
import { parseIndustryId, readOptionalIndustry } from '../services/industries/industryProfiles';
import { handleProjectHistoryRoute } from './projectHistoryRoute';
import { handleProofReportRoute } from './proofReportRoute';
import { handleProjectMonitorRoute, runProjectMonitorTick } from './projectMonitor';
import { handleProjectActionRulesRoute } from './projectActionRulesRoute';
import { runOutcomeFollowUpTick } from './outcomeFollowups';
import { getProjectContext, updateProjectContext, seedContextFromDna } from './projectContextService';
import { getAgentReport, listAgentReports, saveAgentReport, getAgentReportHtmlForAccount } from './agentReportService';
import { reportBrandForAccount } from './reportBrand';
import { createApiKey, listApiKeys, resolveRequestApiKey, revokeApiKey } from './apiKeyService';
import { normalizePlanId as normalizeEntitlementPlanId, entitlementsFor } from '../services/plans/planEntitlements';
import { loadAgentSkill, readAgentSkillVersion, setAgentSkillEnabled, upsertAgentSkillVersion, type AgentSkill } from './agentSkills';
import { findForeignBrands } from '../services/prompts/crew/brandGuard';
import type { ProjectContextPatch } from '../services/projects/types';
import type { BusinessDNA } from '../types';

// Re-exports for consumers and unit tests
export type { HostedIdentity } from './userTypes';
export type { Env } from './env';
export { isPathAllowed, proxyProvider, PROVIDERS } from './providerRelay';
export type { ProviderSpec } from './providerRelay';
export { isSidecarPathAllowed, umamiUpstreamPath, isSidecarConfigured } from './sidecarRelay';
export type { SidecarId } from './sidecarRelay';
export { getActiveSubscription, isUserSubscribed, checkHostedQuota } from './quotaMiddleware';
export type { QuotaStatus, SubRow } from './quotaMiddleware';
export { runSentinelScan, auditSecurityOnEdge } from './sentinel';
export type { SentinelTarget } from './sentinel';
export { guardApiRoute, buildSessionCookie, buildLogoutCookie } from './authMiddleware';
export { requireApiAccess, isApiAccessRoute, guardApiAccessRoute, requireMcpAccess, isMcpAccessRoute } from './apiAccess';

/** Best-effort per-isolate limits (see security.ts). Authenticated hosted-key use is also metered in KV. */
const limiter = new RateLimiter();
const telegramLimiter = new RateLimiter();
const RATE_API_PER_MIN = 120; // any /api/* call, per IP
const RATE_PROVIDER_PER_MIN = 60; // provider / sidecar relays, per IP
const RATE_AUTH_PER_MIN = 20; // initData validation endpoints, per IP
const RATE_MCP_PER_MIN = 60;
const RATE_ORACLE_PER_MIN = 10;
const RATE_AUDIT_PER_MIN = 5;
const RATE_ENRICHMENT_PER_MIN = 20;
const RATE_SHARE_PUBLIC_PER_MIN = 30;
const RATE_HIGH_COST_EDGE = 20;

/** Known static public HTML documents served directly from the asset bucket. */
const STATIC_PUBLIC_HTML_PATHS = new Set([
  '/desktop',
  '/desktop/',
  '/desktop/index.html',
  '/docs/mcp',
  '/docs/mcp/',
  '/docs/mcp.html',
  '/docs/what-is-aeo',
  '/docs/what-is-aeo/',
  '/docs/what-is-aeo.html',
  '/googlea4923385090ac2c5.html',
]);

/**
 * System org bucket for admin-actor audit events (key mint/seed, user dump, refunds).
 * There is no real organization behind operator actions, but the hash-chained log
 * requires an org_id; this sentinel keeps money/admin events in one reviewable chain.
 */
const ADMIN_SYSTEM_ORG = 'org_system_admin';

/** Structured console line plus the hash-chained audit row (D1 when bound). */
async function auditAccountLink(
  env: Env,
  request: Request,
  entry: {
    action: 'account.link' | 'account.link.refused';
    actorId: string;
    targetId?: string;
    details: Record<string, unknown>;
  },
): Promise<void> {
  console.info(JSON.stringify({
    audit: entry.action,
    actorId: entry.actorId,
    targetId: entry.targetId,
    ...entry.details,
  }));
  await recordAuditLogBestEffort(env, {
    org_id: `org_${entry.actorId.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
    actor_id: entry.actorId,
    action: entry.action,
    target_id: entry.targetId,
    details: entry.details,
    ip_address: clientIp(request),
    user_agent: request.headers.get('user-agent') || undefined,
  });
}

/** Reads the owner's reason from the deny request, then hands plain values to the shared helper (worker/denialRule.ts). */
async function compileDenialIntoRule(
  request: Request,
  env: Env,
  denial: {
    accountId: string;
    userId: string;
    requestId: string;
    toolName: string;
    projectId: string | null;
    argsJson: string | null;
  },
): Promise<{ ruleText: string; factId: string } | null> {
  const read = await readBody(request, MAX_SMALL_BODY_BYTES);
  const body = (read.ok && read.value ? read.value : {}) as { reason?: unknown; domain?: unknown };
  return compileDenialRule(env, { ...denial, reason: body.reason, screenDomain: body.domain });
}

/** Public MCP OAuth posts. Separate buckets: hosted agents share egress IPs. */
const MCP_OAUTH_PUBLIC_POST_LIMITS: Record<string, { action: string; limitPerKey: number }> = {
  '/oauth/mcp/token': { action: 'mcp_oauth_token', limitPerKey: MCP_OAUTH_TOKEN_PER_MIN },
  '/oauth/mcp/register': { action: 'mcp_oauth_register', limitPerKey: MCP_OAUTH_REGISTER_PER_MIN },
  '/oauth/mcp/revoke': { action: 'mcp_oauth_revoke', limitPerKey: 60 },
};

async function handleApi(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, '');
  // MCP clients run on any origin. These routes never read a cookie, so a wildcard is safe.
  const cors = MCP_OAUTH_PUBLIC_POST_LIMITS[path] ? MCP_OAUTH_PUBLIC_CORS : corsHeaders(env, request);

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  const withCors = async (p: Promise<Response> | Response) => {
    const r = await p;
    return applyCorsHeaders(r, cors);
  };

  const appCheckDenied = await enforceAppCheckRequest(request, env);
  if (appCheckDenied) return withCors(appCheckDenied);

  // Best-effort per-IP throttling. Telegram's webhook skips it (shared Telegram IPs); it is secret-checked and soft-throttled per chat below.
  const ip = clientIp(request);
  const limited = (bucket: string, perMin: number) => {
    const r = limiter.check(`${bucket}:${ip}`, perMin, 60_000);
    if (r.allowed) return null;
    return withCors(
      rateLimitedResponse({
        limit: perMin,
        remaining: 0,
        windowSec: 60,
        retryAfterSec: r.retryAfterSec,
      }),
    );
  };
  const bearerTok = bearerFromAuthorization(request.headers.get('authorization'));
  const isApiKeySurface =
    path.startsWith('/providers/') || path === '/mcp' || path.startsWith('/mcp/');
  const skipKeyResolve = path.startsWith('/providers/') && Boolean(request.headers.get('x-provider-key')?.trim());
  const validApiKey =
    isApiKeySurface && !skipKeyResolve && bearerTok?.startsWith('lm_live_')
      ? await resolveRequestApiKey(request, env, bearerTok)
      : null;

  if (path !== '/telegram/webhook' && !validApiKey) {
    const hit = limited('api', RATE_API_PER_MIN);
    if (hit) return hit;

    // Edge binding (Workers Rate Limiting GA): multi-isolate within a colo.
    const edge = await enforceEdgeBindingLimit(env.API_RATE_LIMITER, `api:${ip}`, {
      action: 'api_edge',
      limit: RATE_API_PER_MIN,
      windowSec: 60,
    });
    if (!edge.ok) return withCors(edge.response);
  }

  const isHighCostPath =
    path.startsWith('/providers/') ||
    path === '/mcp' ||
    path.startsWith('/mcp/') ||
    path === '/oracle/chat' ||
    path === '/dreaming/run' ||
    path === '/audit/run' ||
    path === '/enrichment/entity' ||
    path === '/pagespeed';
  if (isHighCostPath && !validApiKey) {
    const edgeHigh = await enforceEdgeBindingLimit(env.HIGH_COST_RATE_LIMITER, `hc:${ip}:${path.split('/')[1] || 'root'}`, {
      action: 'high_cost_edge',
      limit: RATE_HIGH_COST_EDGE,
      windowSec: 60,
    });
    if (!edgeHigh.ok) return withCors(edgeHigh.response);
  }

  // Per-project approval rules (Track TM3, ORBIT_RULES). Runs before the guard because it has its own auth:
  // agent tokens may read the rules, never write them.
  const actionRules = await handleProjectActionRulesRoute(request, env, path);
  if (actionRules) return withCors(actionRules);

  // Universal Edge Route Guard: intercepts unauthenticated requests to protected endpoints
  const guard = await guardApiRoute(request, env, path);
  if (guard) return withCors(guard);

  // Agency API surfaces require apiAccess (Agency) after authentication
  const apiAccessGuard = await guardApiAccessRoute(request, env, path);
  if (apiAccessGuard) return withCors(apiAccessGuard);

  const weeklyMail = await handleWeeklyReportRoute(request, env, path);
  if (weeklyMail) return withCors(weeklyMail);
  const fixDraft = await handleFixDraftRoute(request, env, path);
  if (fixDraft) return withCors(fixDraft);
  const gscConnect = await handleGscRoute(request, env, path);
  if (gscConnect) return withCors(gscConnect);
  const gatewayApproval = await handleToolGatewayRoute(request, env, path);
  if (gatewayApproval) return withCors(gatewayApproval);
  const supervisedAction = await handleSupervisedActionRoute(request, env, path);
  if (supervisedAction) return withCors(supervisedAction);
  const socialPublish = await handleSocialPublishRoute(request, env, path);
  if (socialPublish) return withCors(socialPublish);
  const socialBrief = await handleSocialBriefRoute(request, env, path);
  if (socialBrief) return withCors(socialBrief);

  const oidc = handleGcpOidcRoute(request, env, path);
  if (oidc) return withCors(oidc);

  if (path === '/admin/wif-smoke' && request.method === 'POST' && (env.ENVIRONMENT ?? '').trim() === 'staging') {
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;
  }
  const wifSmoke = await handleWifSmokeRoute(request, env, path);
  if (wifSmoke) return withCors(wifSmoke);

  if (path === '/health/deep') {
    if (request.method !== 'GET') return withCors(json({ error: 'Method not allowed' }, 405));
    return withCors(await deepHealth(env));
  }

  if (path === '/csp-report') return handleCspReport(request);

  if (path === '/health') {
    if (request.method !== 'GET') return withCors(json({ error: 'Method not allowed' }, 405));
    // Allora fix retest: vars, effective state and last run, from KV only.
    const decisionChecks = await decisionChecksHealth(env);
    const adminCheck = isAdminAuthorized(env, request);
    if (!adminCheck.ok) {
      return withCors(json({
        ok: true,
        hostedGemini: Boolean(String(env.GEMINI_API_KEY || '').trim()),
        // A signed-in account with no keys of its own needs one of these to read a site.
        hostedAudit: Boolean(env.FIRECRAWL_API_KEY || env.TAVILY_API_KEY),
        // ton is true only when the config is valid AND the owner has confirmed the merchant address.
        ton: isTonCheckoutOpen(env),
        jettonCheckout: JETTON_CHECKOUT_LIVE && isTonCheckoutOpen(env),
        // The public Stars catalogue. The account panel in the Mini App builds its plan buttons
        // from this; without it the panel has nothing to list.
        plans: publicPlanCatalogue(),
        stripeCheckout: isStripeCheckoutLive(env), lumens: env.LUMENS_ENABLED === 'true', orbit: orbitShellHealth(env),
        // Oracle chat runs its tool loop for every signed-in plan (worker/oracleAgent).
        oracleAgent: isOracleServerEnabled(env) && isOracleAgentEnabled(env),
        trust: { receiptsEnabled: isTrustReceiptsEnabled(env), domainVerifyEnabled: isDomainVerifyEnabled(env) },
        decisionChecks,
      }));
    }

    // Full provider inventory and pricing internals available only to authorized admin requests.
    const configured = Object.fromEntries(Object.keys(PROVIDERS).map(id => [id, PROVIDERS[id].auth(env, new Headers(), {}).ok]));
    const chainNetwork = resolveChainNetwork(env);
    let xdcRpcOk: boolean | null = null;
    if (chainNetwork && String(env.CHAIN_XDC_RPC_URL || '').trim()) {
      // 3 s timeout + 60 s KV cache: a slow or dead RPC must not hang the health check.
      const probe = await probeXdcRpcCached(env);
      xdcRpcOk = probe.ok;
    }
    return withCors(json({
      ok: true,
      providers: configured,
      byok: Object.keys(PROVIDERS),
      tiers: {
        free: ['groq'],
        paid: ['nim', 'ollama', 'openrouter', 'dataforseo'],
      },
      sidecars: {
        languagetool: isSidecarConfigured(env, 'languagetool'),
        umami: isSidecarConfigured(env, 'umami'),
      },
      browserMesh: isBrowserMeshConfigured(env),
      browserMeshUrl: (env.BROWSER_MESH_URL || 'https://browser.luminarasuite.com').replace(/\/+$/, ''),
      telegram: Boolean(env.BOT_TOKEN),
      firebase: Boolean(env.FIREBASE_PROJECT_ID),
      appCheckRequired: String(env.REQUIRE_APP_CHECK || '').toLowerCase() === 'true',
      mcpOAuthConfigured: Boolean(String(env.MCP_OAUTH_SECRET || '').trim()),
      pagespeedHosted: Boolean(String(env.PAGESPEED_API_KEY || '').trim()),
      // Same meaning as the public field: TON checkout is open. tonConfigured says only that the
      // address and network settings are valid.
      ton: isTonCheckoutOpen(env),
      tonConfigured: isTonPaymentConfigured(env),
      tonAddressConfirmed: isTonAddressConfirmed(env),
      tonPricing: TON_PRICING,
      jettonPricing: JETTON_PRICING,
      jettonCheckout: JETTON_CHECKOUT_LIVE,
      stripeCheckout: isStripeCheckoutLive(env), lumens: env.LUMENS_ENABLED === 'true', orbit: orbitShellHealth(env),
      chainNetwork,
      xdcRpcOk,
      proofAnchorEnabled: String(env.PROOF_ANCHOR_ENABLED || '').toLowerCase() === 'true',
      proofXdcEnabled: String(env.PROOF_XDC_ENABLED || '').toLowerCase() === 'true',
      trust: {
        receiptsEnabled: isTrustReceiptsEnabled(env),
        receiptSigningConfigured: isReceiptSigningConfigured(env),
        domainVerifyEnabled: isDomainVerifyEnabled(env),
      },
      decisionChecks,
      requireAuth: env.REQUIRE_TG_AUTH === 'true',
      requireSubscription: env.REQUIRE_SUBSCRIPTION === 'true',
      freeDailyLimit: Number(env.FREE_DAILY_LIMIT || 3),
      plans: PLANS,
    }));
  }

  if (path === '/desktop/latest') {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return withCors(json({ error: 'Method not allowed' }, 405));
    }
    return withCors(desktopLatestJson(env));
  }

  if (path === '/auth/session') {
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;

    if (request.method === 'GET') {
      const who = await identify(request, env);
      if (who.error) return withCors(json({ ok: false, error: who.error }, 401));
      if (!who.user) return withCors(json({ ok: false, error: 'Not signed in' }, 401));
      const { org, membership } = await getOrCreateUserOrg(env, who.user);
      return withCors(json({
        ok: true,
        user: who.user,
        accountId: billingId(who.user),
        linked: Boolean(who.user.accountId && who.user.accountId !== who.user.id),
        org: {
          id: org.id,
          name: org.name,
          slug: org.slug,
          tier: org.tier,
          role: membership.role,
        },
      }));
    }

    if (request.method === 'POST') {
      const csrf = refuseCrossSiteSessionWrite(request, env);
      if (csrf) return withCors(csrf);
      const read = await readBody(request, MAX_SMALL_BODY_BYTES);
      if (!read.ok) return withCors(json({ error: read.error }, read.status));
      const body = (read.value || {}) as { idToken?: string; initData?: string };
      const rawInitData = typeof body.initData === 'string' ? body.initData.trim() : '';

      if (rawInitData) {
        if (!env.BOT_TOKEN) return withCors(json({ ok: false, error: 'BOT_TOKEN not configured' }, 503));
        const v = await validateInitData(rawInitData, env.BOT_TOKEN);
        if (!v.ok) return withCors(json({ ok: false, error: v.reason }, 401));
        const fullName = [v.user.first_name, v.user.last_name].filter(Boolean).join(' ') || v.user.username;
        const tgIdentity: HostedIdentity = {
          id: String(v.user.id),
          source: 'telegram',
          name: fullName,
        };
        const stored = await withAccountId(env, tgIdentity);
        const { org, membership } = await getOrCreateUserOrg(env, stored);
        const opaqueId = await mintOpaqueSession(env, {
          uid: `tg:${v.user.id}`,
          name: fullName,
        });
        const sessionToken = opaqueId || (await createTelegramSessionToken(v.user, env.BOT_TOKEN));
        const cookieHeader = buildSessionCookie(sessionToken);
        const res = json(
          {
            ok: true,
            user: stored,
            accountId: billingId(stored),
            token: sessionToken,
            org: {
              id: org.id,
              name: org.name,
              slug: org.slug,
              tier: org.tier,
              role: membership.role,
            },
          },
          200,
          { 'Set-Cookie': cookieHeader },
        );
        return withCors(res);
      }

      const bearer = bearerFromAuthorization(request.headers.get('authorization'));
      const idToken = String(body.idToken || bearer || '').trim();
      if (!idToken) {
        return withCors(json({ ok: false, error: 'idToken or initData is required' }, 400));
      }
      if (!env.FIREBASE_PROJECT_ID) {
        return withCors(json({ ok: false, error: 'FIREBASE_PROJECT_ID not configured' }, 503));
      }
      const verified = await verifyFirebaseIdToken(idToken, env.FIREBASE_PROJECT_ID);
      if (!verified.ok) {
        return withCors(json({ ok: false, error: verified.reason }, 401));
      }
      const erased = await settleFirebaseErase(env, verified.user.uid, idToken, {
        appCheckToken: request.headers.get('X-Firebase-AppCheck')?.trim() || undefined,
        healDone: true,
      });
      if (erased.kind === 'reject') {
        return withCors(json({ ok: false, error: erased.error, code: erased.code }, erased.status));
      }
      const fbIdentity: HostedIdentity = {
        id: `fb:${verified.user.uid}`,
        source: 'firebase',
        email: verified.user.email,
        name: verified.user.name,
        emailVerified: verified.user.emailVerified === true,
      };
      const stored = await withAccountId(env, fbIdentity);
      const { org, membership } = await getOrCreateUserOrg(env, stored);

      const opaqueId = await mintOpaqueSession(env, {
        uid: verified.user.uid,
        email: verified.user.email,
        name: verified.user.name,
      });
      const res = json({
        ok: true,
        user: stored,
        accountId: billingId(stored),
        org: {
          id: org.id,
          name: org.name,
          slug: org.slug,
          tier: org.tier,
          role: membership.role,
        },
      }, 200, opaqueId ? { 'Set-Cookie': buildSessionCookie(opaqueId) } : {});
      return withCors(res);
    }

    return withCors(json({ error: 'Method not allowed' }, 405));
  }

  if (path === '/auth/logout') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const csrf = refuseCrossSiteSessionWrite(request, env);
    if (csrf) return withCors(csrf);
    const sessionToken = getSessionCookieToken(request);
    if (sessionToken && isOpaqueSessionId(sessionToken)) {
      await revokeOpaqueSession(env, sessionToken);
    }
    const cookieHeader = buildLogoutCookie();
    return withCors(json({ ok: true, message: 'Signed out successfully' }, 200, { 'Set-Cookie': cookieHeader }));
  }

  // Public password reset: IP sliding window + burst + outbound killswitch before Identity Toolkit.
  if (path === '/auth/reset-password') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;
    return withCors(handlePasswordResetRequest(request, env, ip));
  }

  // Worker-mediated email/password (credential stuffing defense + anti-enumeration).
  if (path === '/auth/sign-up') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;
    return withCors(handleSignUp(request, env, ip));
  }
  if (path === '/auth/sign-in') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth_signin', 5);
    if (hit) return hit;
    return withCors(handleSignIn(request, env, ip));
  }

  if (path === '/auth/google') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth_signin', 5);
    if (hit) return hit;
    return withCors(handleGoogleSignIn(request, env, ip));
  }

  if (path === '/auth/refresh') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;
    return withCors(handleTokenRefresh(request, env));
  }

  // Public OTP: rate-gated; Twilio SMS only when OTP_SMS_ENABLED + secrets are set.
  if (path === '/auth/request-otp') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;
    return withCors(handleRequestOtp(request, env, ip));
  }
  if (path === '/auth/verify-otp') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;
    return withCors(handleVerifyOtp(request, env, ip));
  }

  // Authenticated email verification: dual-key uid+ip + outbound killswitch.
  if (path === '/auth/send-verification') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    const bearer = bearerFromAuthorization(request.headers.get('authorization'));
    const cookieTok = getSessionCookieToken(request);
    const jwtCookie = cookieTok && !isOpaqueSessionId(cookieTok) && looksLikeJwt(cookieTok) ? cookieTok : '';
    let bodyToken = '';
    if (!bearer && !jwtCookie) {
      try {
        const parsed = (await request.clone().json()) as { idToken?: unknown };
        if (typeof parsed?.idToken === 'string') bodyToken = parsed.idToken.trim();
      } catch {
        /* ignore non-JSON body */
      }
    }
    const idToken = String(bearer || bodyToken || jwtCookie || '').trim();
    return withCors(
      handleSendVerification(request, env, ip, billingId(who.user), idToken),
    );
  }

  if (path === '/webhooks/auth') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const read = await readBody(request, MAX_SMALL_BODY_BYTES, false);
    if (!read.ok) return withCors(json({ error: read.error }, read.status));
    if (isRequestSigningRequired(env)) {
      const refused = await enforceRequestSigning(env, request, path, read.text);
      if (refused) return withCors(refused);
    } else {
      const refused = await verifyAuthWebhookFallback(env, request, read.text);
      if (refused) return withCors(refused);
    }
    let payload: any = {};
    try {
      // The signature covers the raw text, so this route parses it itself.
      payload = JSON.parse(read.text) || {};
    } catch {
      return withCors(json({ ok: false, error: 'Malformed JSON payload' }, 400));
    }

    const event = payload.type || payload.event;
    const data = payload.data || payload.user || {};
    if (event === 'user.deleted' && data.id) {
      const targetId = String(data.id);
      const rawUid = targetId.replace(/^fb:/, '');
      const accountIds = new Set<string>([targetId, `fb:${rawUid}`]);
      if (env.DB) {
        const existing = await env.DB.prepare(`SELECT account_id FROM users WHERE id = ? OR firebase_uid = ?`)
          .bind(targetId, rawUid)
          .all<{ account_id: string | null }>()
          .catch(() => ({ results: [] as Array<{ account_id: string | null }> }));
        for (const row of existing.results ?? []) {
          if (row.account_id) accountIds.add(row.account_id);
        }
        await env.DB.prepare(`DELETE FROM users WHERE id = ? OR firebase_uid = ?`).bind(targetId, rawUid).run();
      }
      const { revokeAllApiKeys } = await import('./apiKeyService');
      const { revokeAccountOAuthKvTokens } = await import('./opaqueSession');
      for (const acctId of accountIds) {
        await revokeAllApiKeys(env, acctId).catch(() => undefined);
        await revokeAccountOAuthKvTokens(env, acctId).catch(() => undefined);
      }
      if (env.LUMINARA_KV) {
        await env.LUMINARA_KV.delete(`user:${targetId}`);
        // Without this the user's sessions stay valid and the next request re-creates the users row.
        await revokeSessionsForDeletedUser(env, rawUid);
      }
    } else if ((event === 'user.created' || event === 'user.updated') && (data.uid || data.id)) {
      const uid = String(data.uid || data.id).replace(/^fb:/, '');
      const verifiedFlag = data.emailVerified ?? data.email_verified;
      const userObj: HostedIdentity = {
        id: `fb:${uid}`,
        source: 'firebase',
        email: data.email,
        name: data.displayName || data.name,
        ...(typeof verifiedFlag === 'boolean' ? { emailVerified: verifiedFlag } : {}),
      };
      await withAccountId(env, userObj);
    }

    return withCors(json({ ok: true, processed: event || 'unknown' }));
  }

  // Explicit link: both Telegram initData and Firebase Bearer, plus { confirm: true }.
  // identify() does not merge accounts. This route is the only merge path.
  if (path === '/auth/link') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;
    const initData = request.headers.get('x-telegram-init-data');
    const bearer = bearerFromAuthorization(request.headers.get('authorization'));
    if (!initData || !bearer) {
      return withCors(json({
        ok: false,
        error: 'Open the Mini App in Telegram, sign in with email/Google there, then try Link again. Both Telegram and Firebase must be present.',
      }, 400));
    }
    if (!env.BOT_TOKEN || !env.FIREBASE_PROJECT_ID) {
      return withCors(json({ ok: false, error: 'Server linking is not configured' }, 503));
    }
    const read = await readBody(request, MAX_SMALL_BODY_BYTES);
    if (!read.ok) return withCors(json({ ok: false, error: read.error }, read.status));
    const body = read.value;
    const confirm = body && typeof body === 'object' && !Array.isArray(body)
      ? (body as { confirm?: unknown }).confirm
      : undefined;
    if (confirm !== true) {
      return withCors(json({
        ok: false,
        error: 'Linking needs an explicit confirmation. Send JSON { "confirm": true }.',
        code: 'CONFIRM_REQUIRED',
      }, 400));
    }
    const tg = await validateInitData(initData, env.BOT_TOKEN);
    if (!tg.ok) return withCors(json({ ok: false, error: tg.reason }, 401));
    const fb = await verifyFirebaseIdToken(bearer, env.FIREBASE_PROJECT_ID);
    if (!fb.ok) return withCors(json({ ok: false, error: fb.reason }, 401));
    const telegramUserId = String(tg.user.id);
    const tgName = [tg.user.first_name, tg.user.last_name].filter(Boolean).join(' ') || tg.user.username;
    try {
      const linked = await linkTelegramAndFirebase(
        env,
        telegramUserId,
        fb.user.uid,
        { email: fb.user.email, name: fb.user.name, tgName },
      );
      await auditAccountLink(env, request, {
        action: 'account.link',
        actorId: telegramUserId,
        targetId: linked.accountId,
        details: {
          accountId: linked.accountId,
          telegramUserId: linked.telegramUserId,
          firebaseUserId: linked.firebaseUserId,
        },
      });
      return withCors(json({ ok: true, ...linked }));
    } catch (err) {
      if (err instanceof AccountLinkRefusedError) {
        await auditAccountLink(env, request, {
          action: 'account.link.refused',
          actorId: telegramUserId,
          details: {
            code: err.code,
            reason: 'dual_paid',
            telegramAccountId: err.telegramAccountId,
            firebaseAccountId: err.firebaseAccountId,
          },
        });
        return withCors(json({ ok: false, error: err.message, code: err.code }, err.status));
      }
      throw err;
    }
  }

  if (path === '/boot') {
    if (request.method !== 'GET') return withCors(json({ error: 'Method not allowed' }, 405));
    return withCors(handleAccountBoot(request, env));
  }

  // Per-account workspace (DNA, VFS, audits, chat, optional BYOK keys).
  if (path === '/workspace') {
    const started = performance.now();
    const who = identifiedForRequest(request) ?? await identify(request, env);
    if (who.error || !who.user) {
      return withStageTiming(
        await withCors(json({ ok: false, error: who.error || 'Sign in required' }, 401)),
        env.ENVIRONMENT,
        started,
        who.authTiming,
      );
    }
    const accountId = billingId(who.user);

    if (request.method === 'GET') {
      const record = await getWorkspace(env, accountId);
      return withStageTiming(await withCors(json({
        ok: true,
        accountId,
        updatedAt: record?.updatedAt ?? 0,
        payload: record?.payload ?? {},
      })), env.ENVIRONMENT, started, who.authTiming);
    }

    if (request.method === 'PUT') {
      const writeLimit = await enforceDualRateLimit(env, {
        action: 'workspace_put',
        accountId,
        ip,
        limitPerKey: 90,
        windowSec: 60,
      });
      if (!writeLimit.ok) return withCors(writeLimit.response);

      const read = await readBody(request, MAX_BODY_BYTES);
      if (!read.ok) return withCors(json({ error: read.error }, read.status));
      const body = (read.value || {}) as { baseVersion?: unknown; payload?: unknown };
      const sanitized = sanitizeWorkspaceWrite(body.payload ?? {});
      if (!sanitized.ok) return withCors(json({ ok: false, error: sanitized.error, code: 'INVALID_PAYLOAD' }, 400));
      const payload = sanitized.payload;
      const conflict = (stored: Awaited<ReturnType<typeof getWorkspace>>) => withCors(json({
        ok: false,
        conflict: true,
        accountId,
        updatedAt: stored?.updatedAt ?? 0,
        payload: stored?.payload ?? {},
      }, 409));
      // The stored updatedAt is the version. A write names the version it was based on and is
      // refused unless that is still the stored one, so a stale device takes the stored copy
      // instead of replacing it. Older bundles send no baseVersion (and a `force` that is
      // ignored), so once a row exists their writes are refused too.
      const existing = await getWorkspace(env, accountId);
      if (existing && body.baseVersion !== existing.updatedAt) return conflict(existing);
      const updatedAt = Math.max(Date.now(), (existing?.updatedAt ?? 0) + 1);
      const saved = await putWorkspace(env, accountId, payload, updatedAt, existing?.updatedAt ?? null);
      // Another write landed between the read and this one.
      if (!saved) return conflict(await getWorkspace(env, accountId));

      // Enterprise Audit Log: record sync event asynchronously
      try {
        const { org } = await getOrCreateUserOrg(env, who.user);
        await recordAuditLog(env, {
          org_id: org.id,
          actor_id: who.user.id,
          action: 'workspace.sync',
          details: {
            hasEncryptedKeys: Boolean(payload.encryptedKeys),
            storageItemCount: Object.keys(payload.storage || {}).length,
          },
          ip_address: clientIp(request),
          user_agent: request.headers.get('user-agent') || undefined,
        });
      } catch {
        /* ignore audit log recording errors in request path */
      }

      return withCors(json({ ok: true, accountId, updatedAt: saved.updatedAt }));
    }

    return withCors(json({ error: 'Method not allowed' }, 405));
  }

  if (path === '/enterprise/audit-logs') {
    if (request.method !== 'GET') return withCors(json({ error: 'Method not allowed' }, 405));
    const who = await identify(request, env);
    if (who.error || !who.user) return withCors(json({ ok: false, error: who.error || 'Sign in required' }, 401));

    const { org, membership } = await getOrCreateUserOrg(env, who.user);
    if (!hasPermission(membership.role, 'canViewLogs')) {
      return withCors(json({ ok: false, error: 'Forbidden: Auditor or Admin role required' }, 403));
    }

    const url = new URL(request.url);
    const limit = Math.min(Number(url.searchParams.get('limit') || 50), 200);
    const offset = Math.max(Number(url.searchParams.get('offset') || 0), 0);

    const accountIdForLegacy = billingId(who.user);
    const legacyOrgIds = org.id === auditOrgIdFor(accountIdForLegacy) ? [accountIdForLegacy] : [];
    const logs = await getAuditLogs(env, org.id, { limit, offset, legacyOrgIds });
    return withCors(json({
      ok: true,
      orgId: org.id,
      orgName: org.name,
      role: membership.role,
      total: logs.total,
      entries: logs.entries,
    }));
  }

  // Trust Network TN0-2: verify the account's hash-chained audit log end to end.
  if (path === '/trust/audit-chain/verify') {
    if (request.method !== 'GET') return withCors(json({ error: 'Method not allowed' }, 405));
    const who = await identify(request, env);
    if (who.error || !who.user) return withCors(json({ ok: false, error: who.error || 'Sign in required' }, 401));
    const { org, membership } = await getOrCreateUserOrg(env, who.user);
    if (!hasPermission(membership.role, 'canViewLogs')) {
      return withCors(json({ ok: false, error: 'Forbidden: Auditor or Admin role required' }, 403));
    }
    const accountIdForLegacy = billingId(who.user);
    // Legacy rows keyed by the raw accountId form their own chain; verify each chain separately.
    const chainIds = org.id === auditOrgIdFor(accountIdForLegacy) ? [org.id, accountIdForLegacy] : [org.id];
    const chains = [];
    for (const chainId of chainIds) {
      const { entries, truncated } = await getAuditChainEntries(env, chainId);
      if (entries.length === 0 && chainId !== org.id) continue;
      const result = await verifyAuditChain(entries);
      chains.push({ chainId, legacy: chainId !== org.id, truncated, ...result });
    }
    return withCors(json({ ok: chains.every((c) => c.verified && !c.truncated), orgId: org.id, chains }));
  }

  if (path === '/auth/quota') {
    if (request.method !== 'GET') return withCors(json({ error: 'Method not allowed' }, 405));
    const started = performance.now();
    const who = identifiedForRequest(request) ?? await identify(request, env);
    const stamp = (res: Response) => withStageTiming(res, env.ENVIRONMENT, started, who.authTiming);
    const limit = Number(env.FREE_DAILY_LIMIT || 3);
    const now = new Date();
    const midnightUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    const resetSec = Math.max(0, Math.floor((midnightUtc.getTime() - now.getTime()) / 1000));

    if (!who.user) {
      return stamp(await withCors(json({
        ok: true,
        authenticated: false,
        limit,
        used: 0,
        remaining: limit,
        resetSec,
        isUnlimited: false,
        entitlement: mapHostedEntitlement({ signedIn: false, active: null, records: [], now: Date.now() }),
      })));
    }

    const snapshot = await readQuotaSnapshot(env, who.user);
    if (!snapshot.ok) {
      return stamp(await withCors(json({ ok: false, error: snapshot.error, code: snapshot.code }, 503)));
    }
    return stamp(await withCors(json(snapshot)));
  }

  const m = path.match(/^\/providers\/([a-z]+)(\/.*)$/);
  if (m) {
    if (!validApiKey) {
      const hit = limited('relay', RATE_PROVIDER_PER_MIN);
      if (hit) return hit;
      const who = await identify(request, env);
      const dual = await enforceDualRateLimit(env, {
        action: 'provider_relay',
        accountId: who.user ? billingId(who.user) : null,
        ip,
        limitPerKey: RATE_PROVIDER_PER_MIN,
        windowSec: 60,
      });
      if (!dual.ok) return withCors(dual.response);
    }
    return withCors(proxyProvider(request, env, m[1], m[2]));
  }

  const s = path.match(/^\/sidecars\/([a-z]+)(\/.*)$/);
  if (s) {
    if (s[1] !== 'languagetool' && s[1] !== 'umami') return withCors(json({ error: `Unknown sidecar "${s[1]}"` }, 404));
    const hit = limited('relay', RATE_PROVIDER_PER_MIN);
    if (hit) return hit;
    return withCors(proxySidecar(request, env, s[1] as SidecarId, s[2]));
  }

  if (path === '/browser' || path.startsWith('/browser/')) {
    const res = await handleBrowserMeshRoute(request, env, path);
    return res.status === 101 ? res : withCors(res);
  }

  if (path === '/telegram/webhook') {
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    if (!env.BOT_TOKEN) return json({ error: 'BOT_TOKEN not configured' }, 503);
    if (!env.TELEGRAM_WEBHOOK_SECRET) return json({ error: 'TELEGRAM_WEBHOOK_SECRET not configured' }, 503);
    const secret = request.headers.get('x-telegram-bot-api-secret-token') || '';
    if (!secretEquals(secret, env.TELEGRAM_WEBHOOK_SECRET)) return json({ error: 'bad secret' }, 401);
    const read = await readBody(request, MAX_SMALL_BODY_BYTES);
    // Telegram sends a refused update again, and one too large to read stays too large.
    if (!read.ok && read.status === 413) {
      console.warn(JSON.stringify({ event: 'telegram_body_too_large' }));
      return json({ ok: true });
    }
    if (!read.ok) return json({ error: read.error }, read.status);
    // A payment update is handled before the webhook answers, and is never throttled. Telegram
    // does not send an update again once it has a 200, so a paid charge must be on record
    // first. A 503 here, and only here, asks Telegram to send it again.
    if (isTelegramPaymentUpdate(read.value)) {
      const outcome = await handleTelegramPaymentUpdate(read.value, env);
      return json({ ok: outcome.status === 200 }, outcome.status);
    }
    const throttle = checkTelegramUpdateThrottle(read.value, telegramLimiter);
    if (!throttle.allowed) {
      console.warn('[telegram] webhook update throttled', throttle.key);
      return json({ ok: true });
    }
    ctx.waitUntil(handleTelegramUpdate(read.value, env));
    return json({ ok: true });
  }

  if (path === '/telegram/auth' || path === '/telegram/invoice') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;
    const read = await readBody(request, MAX_SMALL_BODY_BYTES);
    if (!read.ok) return withCors(json({ error: read.error }, read.status));
    const { initData, plan } = (read.value || {}) as { initData?: unknown; plan?: unknown };
    if (typeof initData !== 'string' || !initData) return withCors(json({ error: 'initData required' }, 400));
    if (!env.BOT_TOKEN) return withCors(json({ error: 'BOT_TOKEN not configured' }, 503));
    const v = await validateInitData(initData, env.BOT_TOKEN);
    // Stars from a Mini App open over an hour: the initData is stale but Telegram's signature still
    // names the buyer, so the session the app holds may stand in when it is that same user.
    // Signing in again (/telegram/auth) stays strict.
    const buyerId = v.ok
      ? v.user.id
      : path === '/telegram/invoice' && (await sessionIsTelegramUser(request, env, v.staleUserId))
        ? (v.staleUserId as number)
        : null;
    if (!v.ok && buyerId === null) return withCors(json({ error: v.reason }, 401));

    if (path === '/telegram/auth' && v.ok) {
      const csrf = refuseCrossSiteSessionWrite(request, env);
      if (csrf) return withCors(csrf);
      const tgIdentity: HostedIdentity = { id: String(v.user.id), source: 'telegram' };
      const sub = await getActiveSubscription(env, tgIdentity);
      const resolvedSub = sub || (env.LUMINARA_KV ? await env.LUMINARA_KV.get(`sub:${v.user.id}`, 'json') : null);
      const fullName = [v.user.first_name, v.user.last_name].filter(Boolean).join(' ') || v.user.username;
      const opaqueId = await mintOpaqueSession(env, {
        uid: `tg:${v.user.id}`,
        name: fullName,
      });
      const sessionToken = opaqueId || (await createTelegramSessionToken(v.user, env.BOT_TOKEN));
      const cookieHeader = buildSessionCookie(sessionToken);
      const res = json(
        { ok: true, user: v.user, subscription: resolvedSub, startParam: v.startParam, token: sessionToken },
        200,
        { 'Set-Cookie': cookieHeader },
      );
      return withCors(res);
    }
    if (typeof plan !== 'string' || !plan || buyerId === null) return withCors(json({ error: 'initData and plan required' }, 400));
    const link = await createInvoiceLink(env, buyerId, normalizePlanId(plan));
    return withCors(link.ok ? json({ ok: true, url: link.url }) : json({ error: link.error }, 400));
  }

  if (path === '/telegram/refund') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;

    // Admin route: requires the dedicated ADMIN_SECRET. The Telegram webhook secret
    // and Telegram admin ids no longer authorize HTTP refunds; in-bot /refund keeps
    // its own TELEGRAM_ADMIN_ID gate inside handleTelegramUpdate.
    const admin = isAdminAuthorized(env, request);
    if (!admin.ok) return withCors(admin.response);

    const read = await readBody(request, MAX_SMALL_BODY_BYTES);
    if (!read.ok) return withCors(json({ error: read.error }, read.status));
    const { userId, chargeId } = (read.value || {}) as { userId?: number | string; chargeId?: string };
    if (!userId || !chargeId) return withCors(json({ error: 'userId and chargeId are required' }, 400));

    const result = await refundStarsCharge(env, Number(userId), String(chargeId), 'admin_http_refund');
    return withCors(json(result, result.ok ? 200 : 400));
  }

  if (path === '/admin/users') {
    if (request.method !== 'GET') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;

    // Admin route: ADMIN_SECRET only (never Telegram user id, never the webhook secret).
    const admin = isAdminAuthorized(env, request);
    if (!admin.ok) return withCors(admin.response);

    const users = await listAllUsers(env, 200);

    // PII dump surface: record that an operator pulled the user list, not the rows.
    await recordAuditLogBestEffort(env, {
      org_id: ADMIN_SYSTEM_ORG,
      actor_id: 'admin',
      action: 'admin.users.dump',
      details: { count: users.length },
      ip_address: clientIp(request),
      user_agent: request.headers.get('user-agent') || undefined,
    });

    return withCors(json({
      ok: true,
      total: users.length,
      users: users.map(projectAdminUser),
    }));
  }

  if (path === '/admin/payment-support') {
    if (request.method !== 'GET') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;

    // Admin route: ADMIN_SECRET only. What buyers wrote to payment support, for a person to read.
    const admin = isAdminAuthorized(env, request);
    if (!admin.ok) return withCors(admin.response);

    const asked = url.searchParams.get('status') || 'open';
    if (asked !== 'open' && asked !== 'answered' && asked !== 'closed') {
      return withCors(json({ error: 'status must be open, answered or closed' }, 400));
    }
    let requests;
    try {
      requests = await listSupportRequests(env, { status: asked, limit: Number(url.searchParams.get('limit')) || 50 });
    } catch (err) {
      console.error(`[Support] admin list failed: ${err instanceof Error ? err.message : err}`);
      return withCors(json({ error: 'Payment support requests could not be read.' }, 503));
    }

    // Buyers' own words leave the database here: record that an operator read them, not the rows.
    await recordAuditLogBestEffort(env, {
      org_id: ADMIN_SYSTEM_ORG,
      actor_id: 'admin',
      action: 'admin.payment_support.list',
      details: { status: asked, count: requests.length },
      ip_address: clientIp(request),
      user_agent: request.headers.get('user-agent') || undefined,
    });

    return withCors(json({ ok: true, status: asked, total: requests.length, requests }));
  }

  if (path === '/ton/invoice' || path === '/ton/verify') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;
    const read = await readBody(request, MAX_SMALL_BODY_BYTES);
    if (!read.ok) return withCors(json({ error: read.error }, read.status));

    if (path === '/ton/invoice') {
      const { planId, asset, userWalletAddress } = (read.value || {}) as {
        planId?: string;
        asset?: 'TON' | 'USDT' | 'LORA';
        userWalletAddress?: string;
      };
      if (!planId) return withCors(json({ error: 'planId required' }, 400));
      // Telegram requires digital goods inside a bot or Mini App to be sold for Stars. A request that
      // reaches here with init data has already passed the sign-in guard, so it is a Mini App user.
      if (request.headers.get('x-telegram-init-data')) {
        return withCors(json({ error: TON_IN_TELEGRAM_ERROR, code: 'TON_NOT_IN_TELEGRAM' }, 400));
      }
      const who = await identify(request, env);
      if (!who.user) return withCors(json({ error: who.error || 'Sign in required' }, 401));
      // A Telegram identity is only ever minted from Mini App init data, so a Telegram session
      // cookie or bearer without the header is still a Telegram surface.
      if (who.user.source === 'telegram') {
        return withCors(json({ error: TON_IN_TELEGRAM_ERROR, code: 'TON_NOT_IN_TELEGRAM' }, 400));
      }
      const result = await createTonInvoice(env, who.user.id, planId, { asset, userWalletAddress });
      return withCors(result.ok ? json(result) : json({ error: result.error }, 400));
    }

    if (path === '/ton/verify') {
      const { orderId } = (read.value || {}) as { orderId?: string };
      if (!orderId) return withCors(json({ error: 'orderId required' }, 400));
      const who = await identify(request, env);
      if (!who.user) return withCors(json({ error: who.error || 'Sign in required' }, 401));
      const result = await verifyTonPayment(env, orderId, { expectedUserId: who.user.id });
      return withCors(result.ok ? json(result) : json({ error: result.error }, 400));
    }
  }

  if (path === '/stripe/create-checkout-session') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;
    return withCors(handleCreateStripeCheckoutSession(request, env));
  }

  if (path === '/stripe/webhook') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    return withCors(handleStripeWebhook(request, env));
  }

  if (path === '/stripe/session-status') {
    if (request.method !== 'GET') return withCors(json({ error: 'Method not allowed' }, 405));
    return withCors(handleStripeSessionStatus(request, env));
  }

  if (path === '/billing/summary') {
    if (request.method !== 'GET') return withCors(json({ error: 'Method not allowed' }, 405));
    return withCors(handleBillingSummary(request, env));
  }

  // Temporary License Key Activation (growth trial passes & enterprise licenses)
  if (path === '/license/activate') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;
    const who = await identify(request, env);
    if (!who.user) return withCors(json({ error: who.error || 'Sign in required' }, 401));
    const accountId = billingId(who.user);
    const dual = await enforceDualRateLimit(env, {
      action: 'license_activate',
      accountId,
      ip,
      limitPerKey: 5,
      windowSec: 60,
    });
    if (!dual.ok) return withCors(dual.response);
    const read = await readBody(request, MAX_SMALL_BODY_BYTES);
    if (!read.ok) return withCors(json({ error: read.error }, read.status));
    const { key } = (read.value || {}) as { key?: string };
    if (!key) return withCors(json({ error: 'License key is required' }, 400));
    const result = await activateLicenseKey(env, who.user.id, key, { identity: who.user });
    const { status, ...payload } = result;
    return withCors(json(payload, result.ok ? 200 : (status ?? 400)));
  }

  // Admin License Key Generation
  if (path === '/admin/license/generate') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;

    // Admin route: ADMIN_SECRET only.
    const admin = isAdminAuthorized(env, request);
    if (!admin.ok) return withCors(admin.response);

    const read = await readBody(request, MAX_SMALL_BODY_BYTES);
    if (!read.ok) return withCors(json({ error: read.error }, read.status));
    const body = (read.value || {}) as {
      plan?: string;
      durationDays?: number;
      count?: number;
      campaign?: string;
      isTrial?: boolean;
    };
    if (!body.plan) return withCors(json({ error: 'plan is required' }, 400));
    const keys = await generateLicenseKeys(env, {
      plan: body.plan,
      durationDays: body.durationDays || 3,
      count: body.count || 1,
      campaign: body.campaign,
      isTrial: body.isTrial,
    });

    // Money event: keys were minted. Log count and plan only; the key material is
    // returned to the caller once and never written to the audit chain.
    await recordAuditLogBestEffort(env, {
      org_id: ADMIN_SYSTEM_ORG,
      actor_id: 'admin',
      action: 'admin.license.generate',
      details: { plan: normalizePlanId(body.plan), count: keys.length, isTrial: Boolean(body.isTrial) },
      ip_address: clientIp(request),
      user_agent: request.headers.get('user-agent') || undefined,
    });

    return withCors(json({ ok: true, count: keys.length, keys }));
  }

  // Admin: seed known serial keys into KV (idempotent; does not overwrite redeemed keys)
  if (path === '/admin/license/seed') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hitSeed = limited('auth', RATE_AUTH_PER_MIN);
    if (hitSeed) return hitSeed;

    // Admin route: ADMIN_SECRET only.
    const seedAdmin = isAdminAuthorized(env, request);
    if (!seedAdmin.ok) return withCors(seedAdmin.response);

    const seedRead = await readBody(request, MAX_SMALL_BODY_BYTES);
    if (!seedRead.ok) return withCors(json({ error: seedRead.error }, seedRead.status));
    const seedBody = (seedRead.value || {}) as {
      keys?: Array<{
        key?: string;
        plan?: string;
        durationDays?: number;
        isTrial?: boolean;
        campaign?: string;
        maxRedemptions?: number;
      }>;
    };
    if (!Array.isArray(seedBody.keys) || seedBody.keys.length === 0) {
      return withCors(json({ error: 'keys array is required' }, 400));
    }
    if (seedBody.keys.length > 200) {
      return withCors(json({ error: 'At most 200 keys per seed request' }, 400));
    }
    const seeds = seedBody.keys
      .filter((k) => k && typeof k.key === 'string' && typeof k.plan === 'string')
      .map((k) => ({
        key: String(k.key),
        plan: String(k.plan),
        durationDays: Number(k.durationDays) || 3,
        isTrial: k.isTrial,
        campaign: k.campaign,
        maxRedemptions: k.maxRedemptions,
      }));
    const result = await importLicenseKeys(env, seeds);

    // Money event: record import outcome counts, never the key strings.
    await recordAuditLogBestEffort(env, {
      org_id: ADMIN_SYSTEM_ORG,
      actor_id: 'admin',
      action: 'admin.license.seed',
      details: { requested: seeds.length, imported: result.imported.length, skipped: result.skipped.length, invalid: result.invalid.length },
      ip_address: clientIp(request),
      user_agent: request.headers.get('user-agent') || undefined,
    });

    return withCors(json({ ok: true, ...result, requested: seeds.length }));
  }

  // Admin: revoke receipts the gateway route issued without a verifier check (idempotent, batched)
  if (path === '/admin/trust/revoke-gateway-receipts') {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hitRevoke = limited('auth', RATE_AUTH_PER_MIN);
    if (hitRevoke) return hitRevoke;
    const revokeAdmin = isAdminAuthorized(env, request);
    if (!revokeAdmin.ok) return withCors(revokeAdmin.response);
    if (!env.DB) return withCors(json({ ok: false, error: 'Trust receipts need D1', code: 'D1_UNAVAILABLE' }, 503));
    let swept: { revoked: number; remaining: number };
    try {
      swept = await revokeGatewayIssuedReceipts(env);
    } catch (err) {
      if (!(err instanceof TrustReceiptsTableMissing)) throw err;
      return withCors(json({ ok: false, error: err.message, code: 'TRUST_RECEIPTS_TABLE_MISSING' }, 503));
    }
    // Recorded on every run, a run that found nothing included, so the sweep leaves a trace.
    await recordAuditLogBestEffort(env, {
      org_id: ADMIN_SYSTEM_ORG,
      actor_id: 'admin',
      action: 'admin.trust.revoke_gateway_receipts',
      details: swept,
      ip_address: clientIp(request),
      user_agent: request.headers.get('user-agent') || undefined,
    });
    return withCors(json({ ok: true, ...swept }));
  }

  // Admin: revoke one Signed Audit Receipt. Minting can be off. The owner route stays separate.
  const auditReceiptRevoke = path.match(/^\/admin\/audit-receipts\/(sar_[a-f0-9]{32})\/revoke$/);
  if (auditReceiptRevoke) {
    if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
    const hitAuditRevoke = limited('auth', RATE_AUTH_PER_MIN);
    if (hitAuditRevoke) return hitAuditRevoke;
    const auditRevokeAdmin = isAdminAuthorized(env, request);
    if (!auditRevokeAdmin.ok) return withCors(auditRevokeAdmin.response);
    const read = await readBody(request, MAX_BODY_BYTES);
    if (!read.ok) return withCors(json({ error: read.error }, read.status));
    const reasonRaw = read.value && typeof read.value === 'object' && !Array.isArray(read.value) ? own(read.value, 'reason') : undefined;
    const reason = typeof reasonRaw === 'string' ? reasonRaw : '';
    const revoked = await revokeSignedAuditReceipt(env, { id: auditReceiptRevoke[1], reason, accountId: null });
    let code: string | undefined;
    try {
      const body: unknown = await revoked.clone().json();
      if (body && typeof body === 'object' && 'code' in body && typeof body.code === 'string') code = body.code;
    } catch {
      code = undefined;
    }
    await recordAuditLogBestEffort(env, {
      org_id: ADMIN_SYSTEM_ORG,
      actor_id: 'admin',
      action: 'admin.audit_receipt.revoke',
      target_id: auditReceiptRevoke[1],
      details: code ? { status: revoked.status, code } : { status: revoked.status },
      ip_address: clientIp(request),
      user_agent: request.headers.get('user-agent') || undefined,
    });
    return withCors(revoked);
  }

  // Admin: runtime agent skill catalog (versioned methodology prompts in D1)
  if (path.startsWith('/admin/skills/')) {
    // The per-IP limit runs before the secret check so the secret cannot be guessed at full speed.
    const hit = limited('auth', RATE_AUTH_PER_MIN);
    if (hit) return hit;
    const adminSkills = isAdminAuthorized(env, request);
    if (!adminSkills.ok) return withCors(adminSkills.response);

    const skillPathMatch = path.match(/^\/admin\/skills\/([^/]+)(\/versions|\/enable)?$/);
    const slug = skillPathMatch?.[1] || '';
    const sub = skillPathMatch?.[2] || '';
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) {
      return withCors(json({
        ok: false,
        error: 'Invalid skill slug. Use lowercase letters, digits, and hyphens, starting with a letter or digit, max 64 chars (regex: /^[a-z0-9][a-z0-9-]{0,63}$/).',
      }, 400));
    }

    const rejectBrandedPrompt = (promptBody: string): Promise<Response> | null => {
      const foreignBrands = findForeignBrands(promptBody);
      if (!foreignBrands.length) return null;
      return withCors(json({
        ok: false,
        error: `promptBody names ${foreignBrands.join(', ')}. Prompts may name only Luminara Suite.`,
        code: 'PROMPT_NAMES_OTHER_BRAND',
      }, 400));
    };

    if (sub === '/versions') {
      if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
      const read = await readBody(request, MAX_SMALL_BODY_BYTES);
      if (!read.ok) return withCors(json({ error: read.error }, read.status));
      const body = (read.value || {}) as { promptBody?: string; modelHint?: string; notes?: string };
      if (typeof body.promptBody !== 'string' || !body.promptBody.trim() || body.promptBody.length > 32000) {
        return withCors(json({ ok: false, error: 'promptBody must be a non-empty string of at most 32000 chars' }, 400));
      }
      const branded = rejectBrandedPrompt(body.promptBody);
      if (branded) return branded;
      try {
        const { version } = await upsertAgentSkillVersion(env, {
          slug,
          promptBody: body.promptBody,
          modelHint: body.modelHint,
          createdBy: 'admin',
          notes: body.notes,
        });
        return withCors(json({ ok: true, slug, version }, 201));
      } catch (err) {
        return withCors(json({ ok: false, error: String((err as Error)?.message || err) }, 503));
      }
    }

    if (sub === '/enable') {
      if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
      const read = await readBody(request, MAX_SMALL_BODY_BYTES);
      if (!read.ok) return withCors(json({ error: read.error }, read.status));
      const body = (read.value || {}) as { version?: number; enabled?: boolean };
      const version = body.version;
      if (!Number.isInteger(version) || (version as number) < 1) {
        return withCors(json({ ok: false, error: 'version must be a positive integer (the skill version to enable or disable)' }, 400));
      }
      if (typeof body.enabled !== 'boolean') {
        return withCors(json({ ok: false, error: 'enabled must be a boolean (true to enable, false to disable)' }, 400));
      }
      try {
        if (body.enabled) {
          const target = await readAgentSkillVersion(env, slug, version as number);
          const branded = target ? rejectBrandedPrompt(target.promptBody) : null;
          if (branded) return branded;
        }
        const changed = await setAgentSkillEnabled(env, slug, version as number, body.enabled);
        return withCors(json({ ok: true, changed }));
      } catch (err) {
        return withCors(json({ ok: false, error: String((err as Error)?.message || err) }, 503));
      }
    }

    // GET /admin/skills/:slug -> latest prompt + version metadata
    if (request.method !== 'GET') return withCors(json({ error: 'Method not allowed' }, 405));
    if (!env.DB) {
      return withCors(json({ ok: false, error: 'agent_skills requires a D1 database (env.DB). Check your wrangler.toml d1_databases binding.' }, 503));
    }
    let versions: Array<{ version: number; enabled: number; created_at: number; created_by: string | null; notes: string | null }>;
    try {
      const result = await env.DB.prepare(
        'SELECT version, enabled, created_at, created_by, notes FROM agent_skills WHERE skill_slug = ? ORDER BY version DESC LIMIT 50',
      )
        .bind(slug)
        .all<{ version: number; enabled: number; created_at: number; created_by: string | null; notes: string | null }>();
      versions = result.results || [];
    } catch (err) {
      if (/no such table: agent_skills/i.test(String((err as Error)?.message || err))) {
        versions = [];
      } else {
        return withCors(json({ ok: false, error: String((err as Error)?.message || err) }, 503));
      }
    }
    if (versions.length === 0) {
      return withCors(json({ ok: false, error: `No skill versions found for slug '${slug}'. Create one with POST /admin/skills/${slug}/versions.` }, 404));
    }
    const latest: AgentSkill | null = await loadAgentSkill(env, slug);
    return withCors(json({ ok: true, latest, versions }));
  }

  // Audit digest storage and lookup (KV only, self-reported, no chain write)
  if (path === '/agent/attest') {
    return withCors(handleAgentAttestation(request, env));
  }

  // Verifiable Citation Oracle (TON proof anchors)
  if (path.startsWith('/proof/')) {
    if (path === '/proof/anchor') {
      if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
      const who = await identify(request, env);
      if (!who.user) return withCors(json({ error: who.error || 'Sign in required' }, 401));
      const read = await readBody(request, MAX_SMALL_BODY_BYTES);
      if (!read.ok) return withCors(json({ error: read.error }, read.status));
      const body = read.value as Record<string, unknown>;
      const result = await recordAuditProof(env, { ...body, actorId: who.user.id } as any);
      return withCors(json(result, result.ok ? 200 : 400));
    }
    if (path === '/proof/verify') {
      if (request.method !== 'GET') return withCors(json({ error: 'Method not allowed' }, 405));
      const evidenceHash = url.searchParams.get('evidenceHash') || url.searchParams.get('digest') || undefined;
      const domain = url.searchParams.get('domain') || undefined;
      const auditRunId = url.searchParams.get('auditRunId') || undefined;
      const result = await verifyAuditProof(env, { evidenceHash, domain, auditRunId });
      return withCors(json(result, result.ok ? 200 : 404));
    }
    if (path === '/proof/badge') {
      if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
      const read = await readBody(request, MAX_SMALL_BODY_BYTES);
      if (!read.ok) return withCors(json({ error: read.error }, read.status));
      const body = read.value as Record<string, unknown>;
      return withCors(await generateBadgeResponse(body as any, env));
    }
  }

  // Drift Sentinel targets
  if (path === '/sentinel/register' || path === '/sentinel/status') {
    return withCors(handleSentinelRoute(request, env, path));
  }

  if (
    path === '/referrals/me' ||
    path === '/referrals/claim' ||
    path === '/referrals/qualify' ||
    path === '/referrals/checkin' ||
    path === '/missions/complete'
  ) {
    return withCors(handleReferralRoute(request, env, path));
  }

  if (path === '/idea-scout' || path.startsWith('/idea-scout/')) {
    return withCors(handleIdeaScoutRoute(request, env, path));
  }

  if (path === '/share/reports' || path.startsWith('/share/reports/') || path === '/wins' || path.startsWith('/wins/')) {
    if (request.method === 'GET' && /^\/share\/reports\/[a-f0-9]{64}$/i.test(path)) {
      const dual = await enforceDualRateLimit(env, {
        action: 'share_public_get',
        accountId: null,
        ip,
        limitPerKey: RATE_SHARE_PUBLIC_PER_MIN,
        windowSec: 60,
      });
      if (!dual.ok) return withCors(dual.response);
    }
    return withCors(handleShareRoute(request, env, path));
  }

  if (path === '/findings' || path === '/findings/bulk' || path.startsWith('/findings/')) {
    const whoFind = await identify(request, env);
    const dualFind = await enforceDualRateLimit(env, {
      action: 'findings',
      accountId: whoFind.user ? billingId(whoFind.user) : null,
      ip,
      limitPerKey: 60,
      windowSec: 60,
    });
    if (!dualFind.ok) return withCors(dualFind.response);
    return withCors(await handleFindingsRoute(request, env, path));
  }

  if (path === '/audits/history') {
    const whoHistory = await identify(request, env);
    const dualHistory = await enforceDualRateLimit(env, {
      action: 'audit_history',
      accountId: whoHistory.user ? billingId(whoHistory.user) : null,
      ip,
      limitPerKey: 60,
      windowSec: 60,
    });
    if (!dualHistory.ok) return withCors(dualHistory.response);
    return withCors(await handleAuditHistoryRoute(request, env));
  }

  if (path === '/share/teasers' || path.startsWith('/share/teasers/')) {
    const teaserPublicGet = request.method === 'GET' && /^\/share\/teasers\/[a-f0-9]{64}$/i.test(path);
    const dual = await enforceDualRateLimit(env, {
      action: teaserPublicGet ? 'teaser_public_get' : 'teaser_create',
      accountId: null,
      ip,
      limitPerKey: teaserPublicGet ? RATE_SHARE_PUBLIC_PER_MIN : 8,
      windowSec: 60,
    });
    if (!dual.ok) return withCors(dual.response);
    return withCors(handleShareRoute(request, env, path));
  }

  if (path === '/visibility/probe-crawl' && request.method === 'GET') {
    const dual = await enforceDualRateLimit(env, {
      action: 'probe_crawl',
      accountId: null,
      ip,
      limitPerKey: 10,
      windowSec: 60,
    });
    if (!dual.ok) return withCors(dual.response);
    return withCors(handleProbeCrawlRoute(request, env));
  }

  if (path === '/visibility/crawler-files' && request.method === 'GET') {
    const who = await identify(request, env);
    const dual = await enforceDualRateLimit(env, {
      action: 'crawler_files',
      accountId: who.user ? billingId(who.user) : null,
      ip,
      limitPerKey: 20,
      windowSec: 60,
    });
    if (!dual.ok) return withCors(dual.response);
    return withCors(handleLlmCrawlerRoute(request, env));
  }

  if (path === '/enrichment/entity') {
    const who = await identify(request, env);
    const dual = await enforceDualRateLimit(env, {
      action: 'enrichment_entity',
      accountId: who.user ? billingId(who.user) : null,
      ip,
      limitPerKey: RATE_ENRICHMENT_PER_MIN,
      windowSec: 60,
    });
    if (!dual.ok) return withCors(dual.response);
    return withCors(handleEntityEnrichment(request, env));
  }

  // MCP OAuth 2.1 + PKCE (token, revoke, and metadata public; authorize needs session)
  if (path.startsWith('/oauth/mcp')) {
    const limit = request.method === 'POST' ? MCP_OAUTH_PUBLIC_POST_LIMITS[path] : undefined;
    if (limit) {
      const dual =
        path === '/oauth/mcp/register' || path === '/oauth/mcp/token'
          ? await enforceMcpOauthIpLimit(env, limit.action, ip, limit.limitPerKey)
          : await enforceDualRateLimit(env, {
              action: limit.action,
              accountId: null,
              ip,
              limitPerKey: limit.limitPerKey,
              windowSec: 60,
            });
      if (!dual.ok) return withCors(dual.response);
    }
    const oauthRes = await handleMcpOAuthRoute(request, env, path);
    if (oauthRes) return withCors(oauthRes);
  }

  // RFC 8628 Device Authorization Grant (code & token public/rate-limited; lookup & approve need session)
  if (path.startsWith('/oauth/device')) {
    if (request.method === 'POST' && (path === '/oauth/device/code' || path === '/oauth/device/token')) {
      const dual = await enforceDualRateLimit(env, {
        action: path === '/oauth/device/code' ? 'device_oauth_code' : 'device_oauth_token',
        accountId: null,
        ip,
        limitPerKey: path === '/oauth/device/code' ? 20 : 30,
        windowSec: 60,
      });
      if (!dual.ok) return withCors(dual.response);
    } else if (path === '/oauth/device/lookup' || path === '/oauth/device/approve') {
      const caller = identifiedForRequest(request);
      const dual = await enforceDualRateLimit(env, {
        action: path === '/oauth/device/lookup' ? 'device_oauth_lookup' : 'device_oauth_approve',
        accountId: caller?.user ? billingId(caller.user) : null,
        ip,
        limitPerKey: 20,
        windowSec: 60,
      });
      if (!dual.ok) return withCors(dual.response);
    }
    const devRes = await handleDeviceOAuthRoute(request, env, path);
    if (devRes) return withCors(devRes);
  }

  // Hosted memory facts (W8 incremental) + RAG / chat→facts
  // Hosted memory facts (W8 incremental) + RAG / chat->facts + Unified Agentic Memory + Anamnesis Vault
  if (
    path === '/memory/facts' ||
    /^\/memory\/facts\/[^/]+\/confirm$/.test(path) ||
    path === '/memory/search' ||
    path === '/memory/extract' ||
    path === '/memory/context' ||
    path.startsWith('/memory/unified/') ||
    path.startsWith('/memory/vault/')
  ) {
    const who = identifiedForRequest(request) ?? (await identify(request, env));
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    if (request.method === 'POST' && (path.startsWith('/memory/unified/') || path.startsWith('/memory/vault/'))) {
      const dual = await enforceDualRateLimit(env, {
        action: 'memory_agentic',
        accountId: billingId(who.user),
        ip,
        limitPerKey: 30,
        windowSec: 60,
      });
      if (!dual.ok) return withCors(dual.response);
    }
    if (path.startsWith('/memory/unified/')) {
      const unifiedRes = await handleUnifiedMemoryRoute(request, env, who.user, path);
      if (unifiedRes) return withCors(unifiedRes);
    }
    if (path.startsWith('/memory/vault/')) {
      const vaultRes = await handleMemoryVaultRoute(request, env, who.user, path);
      if (vaultRes) return withCors(vaultRes);
    }
    // Account memory for every signed-in plan: the web app's chat reads context before a reply
    // and sends the user's message for extraction after it. Both are rate limited per account.
    if ((path === '/memory/extract' || path === '/memory/context') && request.method === 'POST') {
      const limits =
        path === '/memory/extract'
          ? [
              { action: 'memory_extract', limitPerKey: 6, windowSec: 60 },
              { action: 'memory_extract_day', limitPerKey: 300, windowSec: 86_400 },
            ]
          : [{ action: 'memory_context', limitPerKey: 60, windowSec: 60 }];
      for (const limit of limits) {
        const dual = await enforceDualRateLimit(env, { ...limit, accountId: billingId(who.user), ip });
        if (!dual.ok) return withCors(dual.response);
      }
      if (path === '/memory/context') {
        const { handleMemoryContextRoute } = await import('./memoryRecall');
        return withCors(await handleMemoryContextRoute(request, env, who.user));
      }
      const { handleMemoryExtractRoute } = await import('./memoryExtract');
      return withCors(await handleMemoryExtractRoute(request, env, who.user));
    }
    const confirmMatch = path.match(/^\/memory\/facts\/([^/]+)\/confirm$/);
    if (confirmMatch && request.method === 'POST') {
      const dual = await enforceDualRateLimit(env, {
        action: 'memory_create',
        accountId: billingId(who.user),
        ip,
        limitPerKey: 20,
        windowSec: 60,
      });
      if (!dual.ok) return withCors(dual.response);
      let factId: string;
      try {
        factId = decodeURIComponent(confirmMatch[1]);
      } catch {
        return withCors(json({ ok: false, error: 'Invalid fact id' }, 400));
      }
      return withCors(await confirmMemoryFact(env, who.user, factId));
    }
    const rag = await handleMemoryRagRoute(request, env, who.user, path);
    if (rag) return withCors(rag);
    if (path === '/memory/facts') {
      if (request.method === 'GET') return withCors(await listMemoryFacts(env, who.user, request));
      if (request.method === 'POST') {
        const dual = await enforceDualRateLimit(env, {
          action: 'memory_create',
          accountId: billingId(who.user),
          ip,
          limitPerKey: 20,
          windowSec: 60,
        });
        if (!dual.ok) return withCors(dual.response);
        return withCors(await createMemoryFact(request, env, who.user));
      }
    }
    return withCors(json({ error: 'Method not allowed' }, 405));
  }

  // Self-serve privacy (export / delete)
  if (path.startsWith('/privacy/')) {
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    const dual = await enforceDualRateLimit(env, {
      action: 'privacy',
      accountId: billingId(who.user),
      ip,
      limitPerKey: 10,
      windowSec: 60,
    });
    if (!dual.ok) return withCors(dual.response);
    if (path === '/privacy/training-consent') {
      const { handleTrainingConsentRoute } = await import('./trainingFlywheel');
      return withCors(await handleTrainingConsentRoute(request, env, who.user));
    }
    const privacyRes = await handlePrivacyRoute(request, env, who.user, path);
    if (privacyRes) return withCors(privacyRes);
  }

  // Server product analytics (signed-in preferred; anonymous session ok)
  if (path === '/analytics/events') {
    const who = await identify(request, env);
    return withCors(await ingestProductAnalytics(request, env, who.user));
  }

  // Durable Weekly Decision Loop (0014) + WDL5-8 surfaces
  if (
    path.startsWith('/weekly-decisions') ||
    path.startsWith('/ai-answers') ||
    path.startsWith('/prepared-assets') ||
    path.startsWith('/reputation') ||
    path.startsWith('/thin-stack')
  ) {
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    const wdl = await handleWeeklyDecisionsRoute(request, env, who.user, path);
    if (wdl) return withCors(wdl);
  }

  // MK-3 approved publish and connector credentials. Session auth only: no API key or MCP token path.
  if (isPublishPath(path)) {
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    const publishRes = await handlePublishRoute(request, env, who.user, path);
    if (publishRes) return withCors(publishRes);
  }

  // MK-4 agency approvals and portfolio. Session auth only: no API key or MCP token path.
  if (isAgencyPath(path)) {
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    const agencyRes = await handleAgencyRoute(request, env, who.user, path);
    if (agencyRes) return withCors(agencyRes);
  }

  // Luminara Dreaming (0022). Business DNA memory consolidation & reflection.
  if (path.startsWith('/dreaming')) {
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    const dreamRes = await handleDreamingRoute(request, env, who.user, path);
    if (dreamRes) return withCors(dreamRes);
  }

  // Global Oracle prompt catalog. Same gate as POST /admin/skills/:slug/versions.
  // A signed-in session must not publish or roll back agent_skills.
  if (path === '/rsi/prompts/publish' || path === '/rsi/prompts/rollback') {
    const promptLimit = limited('auth', RATE_AUTH_PER_MIN);
    if (promptLimit) return promptLimit;
    const promptAdmin = isAdminAuthorized(env, request);
    if (!promptAdmin.ok) return withCors(promptAdmin.response);
    const promptActor: HostedIdentity = { id: 'admin', source: 'firebase', accountId: 'admin' };
    const promptRoute = await handleRsiRoute(request, env, promptActor, path);
    if (promptRoute) return withCors(promptRoute);
  }

  // Learned skill library (0027). Session routes. The curator runs on the daily cron, Mondays only.
  if (path.startsWith('/rsi/')) {
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    const dual = await enforceDualRateLimit(env, {
      action: 'rsi',
      accountId: billingId(who.user),
      ip,
      limitPerKey: 30,
      windowSec: 60,
    });
    if (!dual.ok) return withCors(dual.response);
    const rsi = await handleRsiRoute(request, env, who.user, path);
    if (rsi) return withCors(rsi);
  }

  // SMB Launchpad (0018). Feature-flagged; see worker/launchpadService.ts.
  if (path === '/launchpad' || path.startsWith('/launchpad/')) {
    const who = await identify(request, env);
    const launchpadRes = await handleLaunchpadRoute(request, env, who, path);
    if (launchpadRes) return withCors(launchpadRes);
  }

  // 4-Module Conversion Spine (0042) & CMS Fixer MCP Relay.
  if (/^\/(enquiries|outcomes|recovery|cms-mcp)(\/|$)/.test(path)) {
    const who = identifiedForRequest(request) ?? (await identify(request, env));
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    const dual = await enforceDualRateLimit(env, {
      action: 'conversion_spine',
      accountId: billingId(who.user),
      ip: clientIp(request),
      limitPerKey: 60,
      windowSec: 60,
    });
    if (!dual.ok) return withCors(dual.response);
    const res =
      (await handleEnquiryDeskRoute(request, env, who.user, path)) ??
      (await handleRecoveryRoute(request, env, who.user, path)) ??
      (await handleCmsMcpRoute(request, env, who.user, path));
    if (res) return withCors(res);
  }

  if (path === '/mcp-connectors' || path.startsWith('/mcp-connectors/')) {
    const who = identifiedForRequest(request) ?? (await identify(request, env));
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    const isOutbound =
      (request.method === 'POST' && (path === '/mcp-connectors/probe' || path.endsWith('/probe') || path.endsWith('/call') || path.endsWith('/oauth/start'))) ||
      (request.method === 'GET' && path === '/mcp-connectors/oauth/callback');
    const dual = await enforceDualRateLimit(env, {
      action: isOutbound ? 'connectors_outbound' : 'connectors',
      accountId: billingId(who.user),
      ip: clientIp(request),
      limitPerKey: isOutbound ? 20 : 60,
      windowSec: 60,
    });
    if (!dual.ok) return withCors(dual.response);
    const connRes = await handleConnectorsRoute(request, env, who.user, path);
    if (connRes) return withCors(connRes);
  }

  // Luminara CRM Agentic Middle Layer bridge (0060). Dark-launched behind CRM_BRIDGE_ENABLED === 'true'.
  if (path === '/crm/webhooks/outcome' && request.method === 'POST') {
    if (!isCrmBridgeEnabled(env)) {
      return withCors(json({ ok: false, code: 'CRM_BRIDGE_DISABLED', error: 'CRM bridge is disabled.' }, 503));
    }
    const hit = limited('crm_outcome_webhook', 120);
    if (hit) return hit;
    return withCors(await handleCrmOutcomeWebhook(request, env));
  }
  if (path === '/crm' || path.startsWith('/crm/')) {
    if (!isCrmBridgeEnabled(env)) {
      if (path === '/crm/status' && request.method === 'GET') {
        return withCors(json({ ok: true, enabled: false, activated: false, link: null }, 200));
      }
      return withCors(json({ ok: false, code: 'CRM_BRIDGE_DISABLED', error: 'CRM bridge is not enabled on this deployment.' }, 503));
    }
    const who = identifiedForRequest(request) ?? (await identify(request, env));
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    const dual = await enforceDualRateLimit(env, {
      action: 'crm_bridge',
      accountId: billingId(who.user),
      ip: clientIp(request),
      limitPerKey: 60,
      windowSec: 60,
    });
    if (!dual.ok) return withCors(dual.response);
    const crmRes = await handleCrmBridgeRoute(request, env, who.user, path);
    if (crmRes) return withCors(crmRes);
  }

  // Trust Network TN1/TN2 (migration 0020). Flag-gated inside each handler.
  if (path === '/trust/keys' || path.startsWith('/trust/receipts')) {
    const res = await handleTrustReceiptsRoute(request, env, path);
    if (res) return withCors(res);
  }
  if (path === '/trust/domains' || path.startsWith('/trust/domains/')) {
    const hit = limited('trust_domains', 30);
    if (hit) return hit;
    const res = await handleDomainVerificationRoute(request, env, path);
    if (res) return withCors(res);
  }

  if (path === '/visibility-watches' || path === '/visibility-inbox' || path.startsWith('/visibility-inbox/')) {
    if (!visibilityApiEnabled(env)) {
      return withCors(json({ ok: false, error: 'Not found' }, 404));
    }
    const who = identifiedForRequest(request) ?? (await identify(request, env));
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Sign in required.', code: 'AUTH_REQUIRED' }, 401));
    }
    return withCors(handleVisibilityWatchRoute(request, env, who.user, path));
  }
  if (path.startsWith('/scorecards/')) {
    if (!visibilityGrowthEnabled(env)) {
      return withCors(json({ ok: false, error: 'Not found' }, 404));
    }
    return withCors(handlePublicScorecard(env, path));
  }
  if (path === '/visibility-growth' || path.startsWith('/visibility-growth/')) {
    if (!visibilityGrowthEnabled(env)) {
      return withCors(json({ ok: false, error: 'Not found' }, 404));
    }
    const who = identifiedForRequest(request) ?? (await identify(request, env));
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Sign in required.', code: 'AUTH_REQUIRED' }, 401));
    }
    return withCors(handleVisibilityGrowthRoute(request, env, who.user, path));
  }
  if (path === '/visibility-board' || path === '/visibility-fixes/run' || path === '/visibility-signals') {
    if (!visibilityCrewEnabled(env)) {
      return withCors(json({ ok: false, error: 'Not found' }, 404));
    }
    const who = identifiedForRequest(request) ?? (await identify(request, env));
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Sign in required.', code: 'AUTH_REQUIRED' }, 401));
    }
    return withCors(handleVisibilityCrewRoute(request, env, who.user, path));
  }
  if (path === '/lsi/events') {
    const hit = limited('lsi_inbound', 60);
    if (hit) return hit;
    return withCors(handleLsiInbound(request, env));
  }
  if (path === '/lsi/links' || path.startsWith('/lsi/links/')) {
    const hit = limited('lsi_link', 30);
    if (hit) return hit;
    if (path === '/lsi/links/redeem') return withCors(handleSuiteLsiLinkRoute(request, env, null, path));
    const who = identifiedForRequest(request) ?? (await identify(request, env));
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Sign in required.', code: 'AUTH_REQUIRED' }, 401));
    }
    return withCors(handleSuiteLsiLinkRoute(request, env, who.user, path));
  }

  if (path === '/citation-watches' || path.startsWith('/citation-watches/')) {
    const who = identifiedForRequest(request);
    if (!who?.user) {
      return withCors(json({ ok: false, error: who?.error || 'Sign in required.', code: 'AUTH_REQUIRED' }, 401));
    }
    return withCors(handleCitationWatchRoute(request, env, who.user, path));
  }
  if (path === '/audit-receipts' || path.startsWith('/audit-receipts/')) {
    const receipt = await handleAuditReceiptRoute(request, env, path, identifiedForRequest(request)?.user ?? null);
    if (receipt) return withCors(receipt);
  }

  // PageSpeed Insights (BYOK header or hosted PAGESPEED_API_KEY)
  if (path === '/pagespeed') {
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return withCors(
        json(
          {
            ok: false,
            error:
              who.error ||
              'Sign in to use hosted PageSpeed, or add a Google PSI key in Settings (Search tab).',
            code: 'AUTH_REQUIRED',
          },
          401,
        ),
      );
    }
    const dual = await enforceDualRateLimit(env, {
      action: 'pagespeed',
      accountId: billingId(who.user),
      ip,
      limitPerKey: 10,
      windowSec: 60,
    });
    if (!dual.ok) return withCors(dual.response);
    return withCors(handlePagespeedRoute(request, env, who.user));
  }

  // Deploy read-back (SW0a-17). Sign-in, rate limit and the SSRF guard live in worker/deployReadback.ts.
  if (path === '/deploy/readback') {
    return withCors(handleDeployReadbackRoute(request, env));
  }

  if (path.startsWith('/crew/')) {
    const who = identifiedForRequest(request) ?? await identify(request, env);
    if (who.error || !who.user) return withCors(json({ error: 'Sign in to manage your crew.' }, 401));
    const response = await crewRoute(request, env, ctx, billingId(who.user), path.slice('/crew/'.length));
    response.headers.set('Cache-Control', 'private, no-store');
    return withCors(response);
  }

  // Budget policy self-service (spec 0014). Authz: the caller's own account
  // only; routes are registered in PROTECTED_API_ROUTES so the universal
  // guard authenticates before these handlers run, and identify() re-checks.
  if (
    path === '/budgets/self' ||
    path === '/budgets/self/resume' ||
    path === '/budgets/self/reconcile' ||
    path === '/budgets/self/hard-stop'
  ) {
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    const accountId = billingId(who.user);

    const reconcileRes = await handleBudgetReconcileRoute(request, env, accountId, who.user.id, path);
    if (reconcileRes) return withCors(reconcileRes);

    if (path === '/budgets/self' && request.method === 'GET') {
      const status = await getBudgetStatus(env, accountId);
      return withCors(json({ ok: true, accountId, ...status }));
    }

    if (path === '/budgets/self' && request.method === 'PUT') {
      const body = await readBody(request, MAX_SMALL_BODY_BYTES);
      if (!body.ok) return withCors(json({ error: body.error }, body.status));
      const raw = (body.value || {}) as { monthlyBudgetCents?: unknown };
      const monthlyBudgetCents = Number(raw.monthlyBudgetCents);
      if (!Number.isFinite(monthlyBudgetCents) || Math.floor(monthlyBudgetCents) <= 0) {
        return withCors(json({ ok: false, error: 'monthlyBudgetCents must be a positive integer of cents' }, 400));
      }
      try {
        const policy = await upsertBudgetPolicy(env, {
          accountId,
          monthlyBudgetCents: Math.floor(monthlyBudgetCents),
          createdBy: who.user.id,
        });
        await recordAuditLogBestEffort(env, {
          org_id: auditOrgIdFor(accountId),
          actor_id: who.user.id,
          action: 'budget_policy_upsert',
          target_id: policy.id,
          details: { amount_cents: policy.amount_cents, currency: policy.currency },
        });
        return withCors(json({ ok: true, policy }));
      } catch (err) {
        return withCors(json({ ok: false, error: 'Budget store unavailable', code: 'BUDGET_UNAVAILABLE' }, 503));
      }
    }

    if (path === '/budgets/self/resume') {
      if (request.method !== 'POST') return withCors(json({ error: 'Method not allowed' }, 405));
      const resume = await approveBudgetResume(env, accountId, who.user.id);
      if (!resume) {
        return withCors(json({ ok: false, error: 'Budget store unavailable', code: 'BUDGET_UNAVAILABLE' }, 503));
      }
      await recordAuditLogBestEffort(env, {
        org_id: auditOrgIdFor(accountId),
        actor_id: who.user.id,
        action: 'budget_resume',
        target_id: resume.id,
        details: { windowStart: resume.windowStart },
      });
      return withCors(json({ ok: true, actionRequestId: resume.id, windowStart: resume.windowStart }));
    }

    return withCors(json({ error: 'Method not allowed' }, 405));
  }

  // Orbit Home feed (Track TM). Null when ORBIT_ACTIVITY is off, so the route answers like an unknown one.
  const activity = await handleActivityRoute(request, env, path);
  if (activity) return withCors(activity);

  // MCP action-request approve/deny (suite-10x M3 / P5). Account owner only.
  if (path === '/mcp-action-requests' || path.startsWith('/mcp-action-requests/')) {
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    const accountId = billingId(who.user);

    if (path === '/mcp-action-requests' && request.method === 'GET') {
      const urlObj = new URL(request.url);
      const limit = Number(urlObj.searchParams.get('limit') || 50);
      const rows = await listActionRequests(env, accountId, Number.isFinite(limit) ? limit : 50);
      return withCors(json({ ok: true, requests: rows }));
    }

    // The page behind an agent's approval link (spec 0031) reads one request, for its owner only.
    const APPROVAL_ARGS_SHOWN = 4000;
    // Too long to show, or nested so deep that redaction cut part of it out: either way the owner cannot read it all.
    const cannotReview = (argsJson: string) =>
      argsJson.length > APPROVAL_ARGS_SHOWN || argsJson.includes('"[truncated]"');
    // Never ends on half of a character pair.
    const shownArgs = (argsJson: string) =>
      argsJson.slice(0, APPROVAL_ARGS_SHOWN).replace(/[\ud800-\udbff]$/, '');
    const oneMatch = path.match(/^\/mcp-action-requests\/([^/]+)$/);
    if (oneMatch && request.method === 'GET') {
      const row = await getOwnedToolRequest(env, oneMatch[1], accountId);
      if (!row) {
        return withCors(json({ ok: false, error: 'Action request not found', code: 'NOT_FOUND' }, 404));
      }
      const project = row.project_id ? await getProject(env, accountId, row.project_id) : null;
      return withCors(
        json({
          ok: true,
          request: {
            id: row.id,
            toolName: row.tool_name,
            domain: project?.domain ?? null,
            // Stored already redacted. The owner must see everything they approve, so a request
            // that cannot be shown in full says so and the page offers Deny only.
            args: shownArgs(row.args_json),
            argsTruncated: cannotReview(row.args_json),
            consequence: approvalConsequence(row.tool_name),
            // A label for the client (which kind of action this is); it changes no decision.
            actionType: actionTypeForRequest(
              row.tool_name,
              row.args_json,
              declaredKeysOf(row.tool_name),
            ),
            status: row.status,
            expiresAt: row.expires_at,
          },
        }),
      );
    }

    const decideMatch = path.match(/^\/mcp-action-requests\/([^/]+)\/(approve|deny)$/);
    if (decideMatch && request.method === 'POST') {
      const requestId = decideMatch[1];
      const decision = decideMatch[2] as 'approve' | 'deny';
      // Another account's request answers exactly like a missing one.
      const row = await getOwnedToolRequest(env, requestId, accountId);
      if (!row) {
        return withCors(json({ ok: false, error: 'Action request not found', code: 'NOT_FOUND' }, 404));
      }
      if (row.status !== 'pending') {
        return withCors(
          json({ ok: false, error: 'Already decided', code: 'ALREADY_DECIDED', status: row.status }, 409),
        );
      }
      if (decision === 'approve' && row.expires_at <= Date.now()) {
        return withCors(json({ ok: false, error: 'This request has expired. Ask the agent to try again.', code: 'EXPIRED' }, 409));
      }
      // The approval page cannot show these details in full, so nobody can have read what they would approve.
      if (decision === 'approve' && cannotReview(row.args_json)) {
        return withCors(
          json({ ok: false, error: 'This request is too long to review. Deny it and ask for a shorter one.', code: 'TOO_LONG_TO_REVIEW' }, 409),
        );
      }
      const ok =
        decision === 'approve'
          ? await approveActionRequest(env, requestId, who.user.id, accountId)
          : await denyActionRequest(env, requestId, who.user.id, accountId);
      if (!ok) {
        return withCors(json({ ok: false, error: 'Could not update action request', code: 'UPDATE_FAILED' }, 409));
      }
      const compiledRule = decision === 'deny'
        ? await compileDenialIntoRule(request, env, {
            accountId,
            userId: who.user.id,
            requestId,
            toolName: row.tool_name,
            projectId: row.project_id,
            argsJson: row.args_json,
          })
        : null;
      await recordAuditLogBestEffort(env, {
        org_id: auditOrgIdFor(accountId),
        actor_id: who.user.id,
        action: decision === 'approve' ? 'mcp_action_approve' : 'mcp_action_deny',
        target_id: requestId,
        details: {
          tool_name: row.tool_name,
          kind: row.kind,
          project_id: row.project_id,
          ...(compiledRule ? { compiled_rule_fact_id: compiledRule.factId } : {}),
        },
      });
      return withCors(
        json({
          ok: true,
          id: requestId,
          status: decision === 'approve' ? 'approved' : 'denied',
          ...(compiledRule ? { compiledRule } : {}),
        }),
      );
    }

    return withCors(json({ error: 'Method not allowed' }, 405));
  }

  // Agent Habitat: rules, scoped tokens, approvals and handoff packets.
  if (path === '/agent-habitat' || path.startsWith('/agent-habitat/')) {
    const who = identifiedForRequest(request) ?? (await identify(request, env));
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    const dual = await enforceDualRateLimit(env, {
      action: 'agent_habitat',
      accountId: billingId(who.user),
      ip,
      limitPerKey: 45,
      windowSec: 60,
    });
    if (!dual.ok) return withCors(dual.response);
    const habitatResponse = await handleAgentHabitatRoute(request, env, who.user, path);
    return withCors(habitatResponse ?? json({ ok: false, error: 'Not found' }, 404));
  }

  // APS: MCP (mcpAccess on every plan, daily cap below Growth; session, lm_live_* API key, or mcp_* OAuth token)
  if (path === '/mcp' || path.startsWith('/mcp/')) {
    const resolved = await resolveMcpUser(request, env);
    if ('response' in resolved) return withCors(resolved.response);
    // API keys already enforce plan-tiered/custom RPM (20/60/180/600) in resolveMcpUser;
    // keep the fixed RATE_MCP_PER_MIN ceiling for cookie/OAuth credentials.
    if (resolved.credential.kind !== 'api_key') {
      const dual = await enforceDualRateLimit(env, {
        action: 'mcp',
        accountId: billingId(resolved.user),
        ip,
        limitPerKey: RATE_MCP_PER_MIN,
        windowSec: 60,
      });
      if (!dual.ok) return withCors(dual.response);
    }
    return withCors(handleMcpRequest(request, env, resolved.user, resolved.credential));
  }

  if (
    path === '/industries'
    || path === '/account/industry'
    ||     path === '/workspaces/current'
    || path.startsWith('/workspaces/current/')
    || path === '/workspaces/invites'
    || path.startsWith('/workspaces/invites/')
  ) {
    const industryResponse = await handleIndustryWorkspaceRoute(request, env, path);
    if (industryResponse) return withCors(industryResponse);
  }

  if (isBrandKitPath(path)) {
    const brandKitResponse = await handleBrandKitRoute(request, env, path);
    if (brandKitResponse) return withCors(brandKitResponse);
  }

  if (isMarketingDraftsPath(path)) {
    const draftsResponse = await handleMarketingDraftsRoute(request, env, path);
    if (draftsResponse) return withCors(draftsResponse);
  }

  // APS: projects + context
  if (path === '/projects' || path.startsWith('/projects/')) {
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    const scoped = await accountForProjectPath(env, who.user, path, request.method);
    if (!scoped.ok) return withCors(json({ ok: false, error: scoped.error }, scoped.status));
    const accountId = scoped.accountId;
    const historyResponse = await handleProjectHistoryRoute(request, env, path, accountId);
    if (historyResponse) return withCors(historyResponse);
    const proofResponse = await handleProofReportRoute(request, env, path, accountId);
    if (proofResponse) return withCors(proofResponse);
    const monitorResponse = await handleProjectMonitorRoute(request, env, path, accountId);
    if (monitorResponse) return withCors(monitorResponse);
    const gapResponse = await handleCompetitorGapRoute(request, env, path);
    if (gapResponse) return withCors(gapResponse);

    if (path === '/projects' && request.method === 'GET') {
      const projects = await listVisibleProjects(env, who.user);
      return withCors(json({ ok: true, projects }));
    }
    if (path === '/projects' && request.method === 'POST') {
      const body = await readBody(request, MAX_SMALL_BODY_BYTES);
      if (!body.ok) return withCors(json({ error: body.error }, body.status));
      const raw = (body.value || {}) as Record<string, unknown>;
      const industryId = readOptionalIndustry(raw.industryId);
      if (industryId === null) {
        return withCors(json({ ok: false, error: 'industryId is not a known industry.' }, 400));
      }
      const target = await createTargetAccount(env, who.user, typeof raw.workspaceId === 'string' ? raw.workspaceId : null);
      if (!target.ok) return withCors(json({ ok: false, error: target.error }, target.status));
      const clientId = typeof raw.clientId === 'string' ? raw.clientId : undefined;
      const slot = await assertNewClientAllowed(env, target.accountId, clientId);
      if (!slot.ok) return withCors(json({ ok: false, error: slot.error }, slot.status));
      const created = await createProject(env, target.accountId, {
        domain: String(raw.domain || ''),
        name: typeof raw.name === 'string' ? raw.name : undefined,
        clientId,
        industryId,
        maxClients: slot.limit,
      });
      if (!created.ok) return withCors(json({ ok: false, error: created.error }, created.status));
      if (raw.dna && typeof raw.dna === 'object') {
        await seedContextFromDna(env, accountId, created.project.id, raw.dna as BusinessDNA);
      }
      return withCors(json({ ok: true, project: created.project }));
    }

    const projMatch = path.match(/^\/projects\/([^/]+)(?:\/(context))?$/);
    if (projMatch) {
      const projectId = decodeURIComponent(projMatch[1]);
      const isContext = projMatch[2] === 'context';
      if (!isContext && request.method === 'GET') {
        const project = await getProject(env, accountId, projectId);
        if (!project) return withCors(json({ ok: false, error: 'Not found' }, 404));
        const live = await reportBrandForAccount(env, project.accountId);
        return withCors(json({ ok: true, project, reportBrand: live.brand }));
      }
      if (!isContext && request.method === 'DELETE') {
        const deleted = await deleteProject(env, accountId, projectId, who.user.id);
        if (!deleted.ok) return withCors(json({ ok: false, error: deleted.error }, deleted.status));
        return withCors(json({ ok: true }));
      }
      if (!isContext && request.method === 'PATCH') {
        const body = await readBody(request, MAX_SMALL_BODY_BYTES);
        if (!body.ok) return withCors(json({ error: body.error }, body.status));
        const raw = (body.value || {}) as Record<string, unknown>;
        const industryId = parseIndustryId(raw.industryId);
        if (!industryId) return withCors(json({ ok: false, error: 'industryId is not a known industry.' }, 400));
        const project = await getProject(env, accountId, projectId);
        if (!project) return withCors(json({ ok: false, error: 'Not found' }, 404));
        await setProjectIndustry(env, project.id, industryId);
        const updated = await getProject(env, accountId, projectId);
        return withCors(json({ ok: true, project: updated }));
      }
      if (isContext && request.method === 'GET') {
        const context = await getProjectContext(env, accountId, projectId);
        if (!context) return withCors(json({ ok: false, error: 'Not found' }, 404));
        return withCors(json({ ok: true, context }));
      }
      if (isContext && request.method === 'PATCH') {
        const body = await readBody(request, MAX_SMALL_BODY_BYTES);
        if (!body.ok) return withCors(json({ error: body.error }, body.status));
        const raw = (body.value || {}) as { updates?: ProjectContextPatch[] };
        const updated = await updateProjectContext(
          env,
          accountId,
          projectId,
          Array.isArray(raw.updates) ? raw.updates : [],
          'user',
        );
        if (!updated.ok) return withCors(json({ ok: false, error: updated.error }, updated.status));
        return withCors(json({ ok: true, context: updated.context }));
      }
    }
    return withCors(json({ error: 'Method not allowed' }, 405));
  }

  // APS: agent reports
  if (path === '/reports' || path.startsWith('/reports/')) {
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    let accountId = billingId(who.user);
    if (path === '/reports' && request.method === 'GET') {
      const projectId = url.searchParams.get('projectId') || '';
      if (!projectId) return withCors(json({ ok: false, error: 'projectId required' }, 400));
      const opened = await accountForProjectPath(env, who.user, `/projects/${projectId}`, 'GET');
      if (!opened.ok) return withCors(json({ ok: false, error: opened.error }, opened.status));
      accountId = opened.accountId;
      const reports = await listAgentReports(env, accountId, projectId);
      if (!reports) return withCors(json({ ok: false, error: 'Project not found' }, 404));
      return withCors(json({ ok: true, reports }));
    }
    if (path === '/reports' && request.method === 'POST') {
      const body = await readBody(request, 600_000);
      if (!body.ok) return withCors(json({ error: body.error }, body.status));
      const raw = (body.value || {}) as Record<string, unknown>;
      const projectId = String(raw.projectId || '');
      const opened = await accountForProjectPath(env, who.user, `/projects/${projectId}`, 'POST');
      if (!opened.ok) return withCors(json({ ok: false, error: opened.error }, opened.status));
      accountId = opened.accountId;
      const saved = await saveAgentReport(env, accountId, {
        projectId: String(raw.projectId || ''),
        title: String(raw.title || ''),
        summary: String(raw.summary || ''),
        html: String(raw.html || ''),
        skill: typeof raw.skill === 'string' ? raw.skill : undefined,
        reportId: typeof raw.reportId === 'string' ? raw.reportId : undefined,
        createdByLabel: 'web',
        createdByUserId: who.user.id,
      });
      if (!saved.ok) return withCors(json({ ok: false, error: saved.error }, saved.status));
      return withCors(json({ ok: true, report: saved.report }));
    }
    const rptMatch = path.match(/^\/reports\/([^/]+)(?:\/(html))?$/);
    if (rptMatch && request.method === 'GET') {
      const reportId = decodeURIComponent(rptMatch[1]);
      const opened = await accountForReportId(env, who.user, reportId, false);
      if (!opened.ok) return withCors(json({ ok: false, error: opened.error }, opened.status));
      accountId = opened.accountId;
      if (rptMatch[2] === 'html') {
        const doc = await getAgentReportHtmlForAccount(env, accountId, reportId);
        if (!doc) return withCors(json({ ok: false, error: 'Not found' }, 404));
        return withCors(
          new Response(doc.html, {
            status: 200,
            headers: {
              'content-type': 'text/html; charset=utf-8',
              'content-security-policy':
                "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; sandbox allow-popups; form-action 'none'; base-uri 'none'",
              'x-content-type-options': 'nosniff',
              'cache-control': 'private, no-store',
            },
          }),
        );
      }
      const includeHtml = url.searchParams.get('includeHtml') === '1';
      const report = await getAgentReport(env, accountId, reportId, includeHtml);
      if (!report) return withCors(json({ ok: false, error: 'Not found' }, 404));
      return withCors(json({ ok: true, report }));
    }
    return withCors(json({ error: 'Method not allowed' }, 405));
  }

  // APS: API keys for MCP
  // Any plan: a lapsed account must still be able to see and cut off a connected agent.
  if (path === '/agent-connections' || path.startsWith('/agent-connections/')) {
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    const accountId = billingId(who.user);
    if (path === '/agent-connections' && request.method === 'GET') {
      return withCors(json({ ok: true, connections: await listAgentConnections(env, accountId) }));
    }
    const connectionMatch = path.match(/^\/agent-connections\/([^/]+)$/);
    if (connectionMatch && request.method === 'DELETE') {
      const revoked = await revokeAgentConnection(env, accountId, connectionMatch[1]!);
      if (!revoked) return withCors(json({ ok: false, error: 'Connection not found', code: 'NOT_FOUND' }, 404));
      return withCors(json({ ok: true }));
    }
    return withCors(json({ error: 'Method not allowed' }, 405));
  }

  if (path === '/api-keys' || path.startsWith('/api-keys/')) {
    const who = await identify(request, env);
    if (who.error || !who.user) {
      return withCors(json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401));
    }
    // Only minting needs Growth or Agency: a lapsed plan still lists and revokes its keys.
    const sub = await getActiveSubscription(env, who.user);
    const caps = planCapsFor(sub?.plan);
    const activePlan = normalizeEntitlementPlanId(sub && sub.expiresAt && sub.expiresAt > Date.now() ? sub.plan : 'free');
    const ent = entitlementsFor(activePlan);
    if (path === '/api-keys' && request.method === 'GET') {
      return withCors(json({
        ok: true,
        mcpAccess: caps.mcpAccess,
        plan: activePlan,
        allowedScopes: ent.allowedKeyScopes,
        apiKeyRpmLimit: ent.apiKeyRpmLimit,
        monthlyHostedCapCents: ent.monthlyHostedCapCents,
        keys: await listApiKeys(env, who.user),
        tools: listMcpToolCatalogue({ includeCrmBridge: isCrmBridgeEnabled(env) }),
      }));
    }
    if (path === '/api-keys' && request.method === 'POST') {
      if (!caps.mcpAccess) {
        return withCors(
          json(
            { ok: false, error: 'API key creation is not enabled on your current plan.', code: 'MCP_ACCESS_REQUIRED' },
            403,
          ),
        );
      }
      const dual = await enforceDualKeySlidingLimit(env, {
        action: 'api_key_create',
        uid: billingId(who.user),
        ip,
        maxRequests: 10,
        windowSeconds: 60 * 60 * 24,
      });
      if (!dual.ok) return withCors(dual.response);
      const body = await readBody(request, MAX_SMALL_BODY_BYTES);
      if (!body.ok) return withCors(json({ error: body.error }, body.status));
      const raw = (body.value || {}) as {
        name?: string;
        scopes?: unknown;
        expiresAt?: unknown;
        rpmLimit?: unknown;
        monthlyBudgetCents?: unknown;
      };
      const created = await createApiKey(env, who.user, raw.name || 'MCP key', {
        scopes: raw.scopes,
        expiresAt: raw.expiresAt,
        rpmLimit: raw.rpmLimit,
        monthlyBudgetCents: raw.monthlyBudgetCents,
        allowedScopes: ent.allowedKeyScopes,
        maxRpmLimit: ent.apiKeyRpmLimit,
      });
      if (!created.ok) {
        return withCors(json({ ok: false, error: created.error, ...(created.code ? { code: created.code } : {}) }, created.status));
      }
      return withCors(withRateLimitHeaders(json({ ok: true, key: created.key, meta: created.meta }), dual.headers));
    }
    const keyMatch = path.match(/^\/api-keys\/([^/]+)$/);
    if (keyMatch && request.method === 'DELETE') {
      const revokeLimit = await enforceDualKeySlidingLimit(env, {
        action: 'api_key_revoke',
        uid: billingId(who.user),
        ip,
        maxRequests: 20,
        windowSeconds: 60 * 60 * 24,
      });
      if (!revokeLimit.ok) return withCors(revokeLimit.response);
      const ok = await revokeApiKey(env, who.user, decodeURIComponent(keyMatch[1]));
      if (!ok) {
        return withCors(json({ ok: false, error: 'API key not found', code: 'NOT_FOUND' }, 404));
      }
      return withCors(withRateLimitHeaders(json({ ok: true }), revokeLimit.headers));
    }
    return withCors(json({ error: 'Method not allowed' }, 405));
  }

  // Agency API: Oracle SSE + audit queue (feature-flagged). Auth + apiAccess enforced above.
  if (path === '/oracle/chat' && request.method === 'POST') {
    if (!isOracleServerEnabled(env)) {
      return withCors(
        json(
          {
            ok: false,
            error: 'Server Oracle disabled. Set ORACLE_SERVER_ENABLED=true after staging soak.',
            code: 'ORACLE_DISABLED',
          },
          503,
        ),
      );
    }
    const who = await identify(request, env);
    if (who.error || !who.user) return withCors(json({ error: who.error || 'Unauthorized' }, 401));
    const dual = await enforceDualRateLimit(env, {
      action: 'oracle_chat',
      accountId: billingId(who.user),
      ip,
      limitPerKey: RATE_ORACLE_PER_MIN,
      windowSec: 60,
    });
    if (!dual.ok) return withCors(dual.response);
    return withCors(await handleOracleChatSse(request, env, who.user));
  }

  const oracleSessionMatch = path.match(
    /^\/oracle\/session\/([^/]+)\/(events|approval|callback|state(?:\/patch)?|history|checkpoint)$/,
  );
  if (oracleSessionMatch) {
    if (!isOracleServerEnabled(env)) {
      return withCors(
        json(
          {
            ok: false,
            error: 'Server Oracle disabled. Set ORACLE_SERVER_ENABLED=true after staging soak.',
            code: 'ORACLE_DISABLED',
          },
          503,
        ),
      );
    }
    const who = await identify(request, env);
    if (who.error || !who.user) return withCors(json({ error: who.error || 'Unauthorized' }, 401));
    const dual = await enforceDualRateLimit(env, {
      action: 'oracle_session',
      accountId: billingId(who.user),
      ip,
      limitPerKey: RATE_API_PER_MIN,
      windowSec: 60,
    });
    if (!dual.ok) return withCors(dual.response);
    let sessionId: string;
    try {
      sessionId = decodeURIComponent(oracleSessionMatch[1]!);
    } catch {
      return withCors(json({ ok: false, error: 'Invalid session ID', code: 'INVALID_SESSION_ID' }, 400));
    }
    return withCors(
      await handleOracleSessionControlRoute(request, env, who.user, sessionId, oracleSessionMatch[2]!),
    );
  }

  if (path === '/audit/run' && request.method === 'POST') {
    if (!isAuditQueueEnabled(env)) {
      return withCors(
        json(
          {
            ok: false,
            error: 'Audit queue disabled. Set AUDIT_QUEUE_ENABLED=true after staging soak.',
            code: 'AUDIT_DISABLED',
          },
          503,
        ),
      );
    }
    const who = await identify(request, env);
    if (who.error || !who.user) return withCors(json({ error: who.error || 'Unauthorized' }, 401));
    const dual = await enforceDualRateLimit(env, {
      action: 'audit_run',
      accountId: billingId(who.user),
      ip,
      limitPerKey: RATE_AUDIT_PER_MIN,
      windowSec: 60,
    });
    if (!dual.ok) return withCors(dual.response);
    return withCors(await enqueueAuditRun(request, env, who.user));
  }

  const auditGet = path.match(/^\/audit\/runs\/([^/]+)$/);
  if (auditGet && request.method === 'GET') {
    const who = await identify(request, env);
    if (who.error || !who.user) return withCors(json({ error: who.error || 'Unauthorized' }, 401));
    return withCors(await getAuditRun(env, who.user, decodeURIComponent(auditGet[1]!)));
  }

  // ZetaChain Track ZP: Universal Oracle Gateway (Pattern 1 & 2)
  if (path === '/gateway/execute' && request.method === 'POST') {
    const who = await identify(request, env);
    if (who.error) return withCors(json({ error: who.error }, 401));
    const body = await readBody(request, MAX_SMALL_BODY_BYTES);
    if (!body.ok) return withCors(json({ error: body.error }, body.status));
    const reqData = (body.value || {}) as OracleGatewayRequest;
    return withCors(await executeOracleGatewayTask(env, who.user, reqData, request.headers));
  }

  if ((path === '/audit/scout-run' || path === '/audit/free-answer') && request.method === 'POST') {
    return withCors(await handleAuditScoutRun(request, env));
  }

  if (
    path === '/oracle/chat' ||
    path.startsWith('/oracle/') ||
    path === '/audit/run' ||
    path.startsWith('/audit/') ||
    path === '/tools' ||
    path.startsWith('/tools/')
  ) {
    return withCors(json({ ok: false, error: 'Not implemented yet. Agency Oracle/audit APIs ship behind feature flags.', code: 'NOT_IMPLEMENTED' }, 501));
  }

  return withCors(json({ error: 'Not found' }, 404));
}

/** Permanent redirect that keeps the query string. Location is a path, not an open redirect. */
function permanentRedirect(url: URL, pathname: string, hash = ''): Response {
  return new Response(null, {
    status: 301,
    headers: {
      Location: `${pathname}${url.search}${hash}`,
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

const SHORT_PATH_REDIRECTS: Record<string, { path: string; hash?: string }> = {
  '/how': { path: '/how-it-works' },
  '/help': { path: '/faq' },
  '/upgrade': { path: '/pricing' },
  '/settings': { path: '/', hash: '#settings' },
  '/account': { path: '/', hash: '#settings' },
};

const handler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const crmOrigin = crmBridgeOrigin(env);
    const guard = async (res: Response) => {
      const secured = withSecurityHeaders(res, crmOrigin);
      const html = await decoratePublicHtml(secured, env.ASSETS);
      const flagged = await withHeroAbFlag(html, heroAbEnabled(env));
      return applyHostRobots(url, env.ENVIRONMENT, flagged);
    };

    const oauthDiscovery = handleOAuthDiscovery(request);
    if (oauthDiscovery) return guard(oauthDiscovery);

    const registryAuth = handleMcpRegistryAuth(request, env);
    if (registryAuth) return registryAuth;

    const assetLinks = handleAssetLinks(request, env);
    if (assetLinks) return guard(assetLinks);

    const microsoftAssociation = handleMicrosoftIdentityAssociation(request);
    if (microsoftAssociation) return guard(microsoftAssociation);

    const securityTxt = handleSecurityTxt(request);
    if (securityTxt) return guard(securityTxt);

    // Firebase's sign-in pages, served first-party. Their own headers pass through untouched.
    const firebaseAuthPage = await handleFirebaseAuthProxy(request, env);
    if (firebaseAuthPage) return firebaseAuthPage;

    // Canonical redirect: redirect naked domain to www.luminarasuite.com for web/marketing traffic in production
    if (env.ENVIRONMENT === 'production' && url.hostname === 'luminarasuite.com' && !url.pathname.startsWith('/api/')) {
      url.hostname = 'www.luminarasuite.com';
      return new Response(null, {
        status: 301,
        headers: {
          Location: url.toString(),
          'Cache-Control': 'public, max-age=3600',
        },
      });
    }

    if (url.pathname.startsWith('/api/')) {
      try {
        const unsub = await handleEmailUnsubscribe(request, env);
        if (unsub) return guard(unsub);
        return guard(await runWithWaitUntil(ctx, () => handleApi(request, env, ctx)));
      } catch (e) {
        // A malformed %-escape in the path reaches decodeURIComponent in several routes.
        if (e instanceof URIError) {
          return guard(json({ ok: false, error: 'The URL has invalid percent-encoding.', code: 'BAD_ENCODING' }, 400));
        }
        // Never echo internal error details (stack traces, upstream messages, env hints) to callers.
        console.error('[api] unhandled error', request.method, url.pathname, e);
        reportWorkerException(env, e, { path: url.pathname, method: request.method });
        return guard(json({ error: 'Internal error' }, 500));
      }
    }

    const trustPage = trustPageResponse(url.pathname);
    if (trustPage) return guard(trustPage);

    if (
      url.pathname === '/terms' ||
      url.pathname === '/terms/' ||
      url.pathname === '/terms.html' ||
      url.pathname === '/terms-of-service' ||
      url.pathname === '/terms-of-service/' ||
      url.pathname === '/tos' ||
      url.pathname === '/tos/'
    ) {
      return guard(
        new Response(isAndroidPlayClientSearch(url.search) ? buildTermsHtml({ android: true }) : TERMS_HTML, {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        }),
      );
    }

    if (url.pathname === '/robots.txt') {
      return guard(
        new Response(robotsTxtForHost(url.hostname, env.ENVIRONMENT), {
          status: 200,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        }),
      );
    }
    if (url.pathname === '/sitemap.xml') {
      return guard(
        new Response(SITEMAP_XML, {
          status: 200,
          headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        }),
      );
    }
    const agentMarkdown = markdownForPath(url.pathname);
    if (agentMarkdown && (request.method === 'GET' || request.method === 'HEAD')) {
      return guard(
        new Response(request.method === 'HEAD' ? null : agentMarkdown, {
          status: 200,
          headers: {
            'Content-Type': 'text/markdown; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        }),
      );
    }
    if (url.pathname === '/llms.txt' || url.pathname === '/llm.txt') {
      return guard(
        new Response(LLMS_TXT, {
          status: 200,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        }),
      );
    }
    if (url.pathname === '/ai.txt') {
      return guard(
        new Response(AI_TXT, {
          status: 200,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        }),
      );
    }

    // Windows desktop installer: R2 mirror when bound, otherwise GitHub Releases.
    if (url.pathname === '/desktop/windows' || url.pathname === '/desktop/windows/') {
      return guard(await desktopWindowsDownload(env, request, (work) => ctx.waitUntil(work)));
    }

    // Windows desktop landing page: fetch static doc directly without SPA fallback loop.
    if (url.pathname === '/desktop' || url.pathname === '/desktop/') {
      const docUrl = new URL('/desktop/index.html', request.url);
      docUrl.search = url.search;
      const docRequest = new Request(docUrl.toString(), request);
      const docRes = await env.ASSETS.fetch(docRequest);
      return guard(docRes);
    }

    // Extensionless citability URL: fetch static doc directly without redirect loop.
    // Canonical file is public/docs/what-is-aeo.html (sitemap and llms.txt).
    if (url.pathname === '/docs/what-is-aeo' || url.pathname === '/docs/what-is-aeo/') {
      const docUrl = new URL('/docs/what-is-aeo.html', request.url);
      docUrl.search = url.search;
      const docRequest = new Request(docUrl.toString(), request);
      const docRes = await env.ASSETS.fetch(docRequest);
      return guard(docRes);
    }

    // Short aliases. /settings and /account open the account panel at /#settings.
    const shortPath = url.pathname.replace(/\/$/, '') || '/';
    const shortTarget = SHORT_PATH_REDIRECTS[shortPath];
    if (shortTarget) {
      return guard(permanentRedirect(url, shortTarget.path, shortTarget.hash ?? ''));
    }

    // Unlisted share OG HTML (before static marketing shells).
    const shareHtml = await maybeServeShareHtml(request, env);
    if (shareHtml) {
      return guard(shareHtml);
    }

    // Unlisted receipt verification OG HTML (before static marketing shells).
    const receiptHtml = await maybeServeReceiptHtml(request, env);
    if (receiptHtml) {
      return guard(receiptHtml);
    }

    if (url.pathname === '/delete-account' || url.pathname === '/delete-account/') {
      return guard(
        new Response(DELETE_ACCOUNT_HTML, {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        }),
      );
    }

    const androidLegal = maybeServeAndroidLegalHtml(url, request.method);
    if (androidLegal) return guard(androidLegal);

    // Marketing paths: SPA shell with path-specific title, description, canonical and JSON-LD.
    const marketingHtml = await maybeServeMarketingHtml(request, env.ASSETS, env);
    if (marketingHtml) {
      return guard(marketingHtml);
    }

    const canonical = await canonicalPublicFile(env.ASSETS, url.pathname);
    if (canonical) {
      const assetUrl = new URL(request.url);
      assetUrl.pathname = canonical;
      const assetRes = await env.ASSETS.fetch(new Request(assetUrl.toString(), request));
      const headers = new Headers(assetRes.headers);
      if (assetRes.ok) headers.set('Cache-Control', LONG_PUBLIC_CACHE);
      return guard(new Response(assetRes.body, { status: assetRes.status, statusText: assetRes.statusText, headers }));
    }

    // Static assets with SPA fallback (configured in wrangler.jsonc); security headers + CSP on the HTML shell.
    const assetResponse = await env.ASSETS.fetch(request);
    // Hashed chunks under /assets/ and non-HTML static files (.ico, .png, .svg, .webmanifest, ...)
    // must never fall through to the SPA index.html shell. Returning 200 text/html for a
    // missing icon poisons Googlebot, Apple, and social crawlers with HTML bodies.
    const contentType = assetResponse.headers.get('content-type') || '';
    const isStaticFile =
      url.pathname.startsWith('/assets/') ||
      /\.(ico|png|jpe?g|gif|svg|webp|avif|pdf|webmanifest|json|xml|txt|map|css|js|woff2?|ttf|otf|eot|wasm)$/i.test(
        url.pathname,
      );
    if (isStaticFile && assetResponse.ok && contentType.includes('text/html')) {
      return guard(
        new Response('Not found', {
          status: 404,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        }),
      );
    }

    if (
      !isStaticFile &&
      !STATIC_PUBLIC_HTML_PATHS.has(url.pathname) &&
      contentType.includes('text/html') &&
      resolveAppView(url.pathname, '') === AppView.NOT_FOUND
    ) {
      const html = request.method === 'HEAD' ? null : (assetResponse.ok ? withSkippedBootSplash(await assetResponse.text()) : 'Not Found');
      return guard(
        new Response(html, {
          status: 404,
          statusText: 'Not Found',
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        }),
      );
    }
    return guard(withAssetCache(assetResponse, url.pathname));
  },
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Each cron expression runs only the jobs it owns (worker/scheduledJobs.ts).
    const jobs = jobsForCron(controller.cron).filter((job) => shouldRunScheduledJob(job, controller.scheduledTime));
    if (!isCronMapped(controller.cron)) {
      console.error(`[Cron] Cron "${controller.cron}" is not mapped in worker/scheduledJobs.ts; no job was run.`);
      return;
    }
    if (jobs.includes('sentinel')) ctx.waitUntil(runSentinelScan(env));
    if (jobs.includes('privacy_purge')) {
      // Expired export files go in the same job; a failed delete pass must not skip them.
      ctx.waitUntil(
        purgeExpiredPrivacyDeletes(env)
          .catch((err) => console.error(`[privacy] delete purge failed: ${err instanceof Error ? err.message : err}`))
          .then(() => purgeExpiredPrivacyExports(env))
          .then(() => undefined),
      );
    }
    if (jobs.includes('domain_recheck')) ctx.waitUntil(recheckVerifiedDomains(env).then(() => undefined));
    if (jobs.includes('stars_charge_sweep')) ctx.waitUntil(runStarsChargeSweep(env).then(() => undefined));
    if (jobs.includes('payment_support_sweep')) ctx.waitUntil(runPaymentSupportSweep(env).then(() => undefined));
    if (jobs.includes('weekly_decision_digest')) ctx.waitUntil(sendWeeklyDecisionDigest(env).then(() => undefined));
    if (jobs.includes('weekly_visibility_email')) {
      ctx.waitUntil(
        sendWeeklyVisibilityEmails(env)
          .then(() => undefined)
          .catch((err) => console.error('[WeeklyEmail] sweep failed', err)),
      );
    }
    if (jobs.includes('rsi_skill_curator')) ctx.waitUntil(runRsiSkillCurator(env).then(() => undefined));
    if (jobs.includes('rsi_posting_reflection')) ctx.waitUntil(runPostingReflection(env).then(() => undefined));
    if (jobs.includes('citation_watch')) {
      const scheduledAt = controller.scheduledTime;
      ctx.waitUntil(runCitationWatchTick(env, { scheduledAt }).then(() => undefined));
    }
    if (jobs.includes('ton_pending_sweep')) {
      ctx.waitUntil(
        sweepTonPendingOrders(env)
          .then(() => undefined)
          .catch((err) => console.error('[TON] pending-order sweep failed', err)),
      );
    }
    if (jobs.includes('recovery_campaign_sweep')) {
      ctx.waitUntil(
        sweepDueRecoveryRuns(env)
          .then(() => undefined)
          .catch((err) => console.error('[Recovery] scheduled sweep failed', err)),
      );
    }
    if (jobs.includes('crew_routines')) ctx.waitUntil(runCrewTick(env, controller.scheduledTime));
    if (jobs.includes('project_monitor')) {
      const scheduledAt = controller.scheduledTime;
      ctx.waitUntil(
        runProjectMonitorTick(env, { scheduledAt })
          .then(() => undefined)
          .catch((err) => console.error('[Monitor] sweep failed', err)),
      );
    }
    if (jobs.includes('outcome_followup')) {
      const scheduledAt = controller.scheduledTime;
      ctx.waitUntil(
        runOutcomeFollowUpTick(env, { now: scheduledAt })
          .then(() => undefined)
          .catch((err) => console.error('[outcome-followup] sweep failed', err)),
      );
    }
    if (jobs.includes('visibility_watch')) {
      const scheduledAt = controller.scheduledTime;
      ctx.waitUntil(
        runVisibilityWatchTick(env, { now: scheduledAt })
          .then(() => undefined)
          .catch((err) => console.error('[visibility-watch] sweep failed', err)),
      );
    }
    if (jobs.includes('social_brief')) {
      const scheduledAt = controller.scheduledTime;
      ctx.waitUntil(
        runSocialBriefTick(env, scheduledAt)
          .then(() => undefined)
          .catch((err) => console.error('[social-brief] sweep failed', err)),
      );
    }
    if (jobs.includes('mcp_oauth_refresh_prune')) {
      ctx.waitUntil(
        pruneMcpOAuthRefreshRows(env)
          .then(() => undefined)
          .catch((err) => console.error('[mcp-oauth] refresh prune failed', err)),
      );
    }
  },
  async queue(batch: MessageBatch, env: Env): Promise<void> {
    // Each queue runs only the handler that owns it; an unknown queue is acknowledged and reported (worker/queueDispatch.ts).
    await dispatchQueueBatch(batch, env);
  },
} satisfies ExportedHandler<Env>;

export default bindWorkerSentry(handler);
