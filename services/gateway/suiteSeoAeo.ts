/**
 * Suite SEO and AEO research through the staging tool gateway.
 * Flag off: this module is not called, and the existing DataForSEO path stays.
 */
import type { Env } from '../../worker/env';
import { flagEnabled } from '../../worker/preprodFlags';
import type { ScrapedPageEvidence, SerpEvidenceItem } from '../agentCore/types';
import { getBacklinksOverview, getDomainOverview, getSerpResults, researchKeywords } from '../tools/paidResearch';
import type { PaidToolRuntime, ToolResult } from '../tools/types';
import { canonicalJson } from '../trust/receiptCrypto';
import {
  blockedParameter,
  createGatewayClient,
  gatewayOrigin,
  isAgentId,
  parseApprovalRequest,
  verifyReceipt,
  type ApprovalRequest,
  type CostEstimate,
  type SignedQuote,
} from './toolGatewayClient';

/** Jobs the gateway catalog uses for the Suite tools this phase wires. */
export const SUITE_SEO_AEO_JOBS = {
  research_keywords: 'keyword.ideas',
  get_domain_overview: 'domain.overview',
  get_serp_results: 'organic.results',
  get_backlinks_overview: 'backlinks',
  get_visibility_snapshot: 'ai.answers',
} as const;

export type SuiteSeoAeoTool = keyof typeof SUITE_SEO_AEO_JOBS;

const REPLAY: Partial<Record<SuiteSeoAeoTool, (args: Record<string, unknown>, rt: PaidToolRuntime) => Promise<ToolResult>>> = {
  research_keywords: researchKeywords,
  get_domain_overview: getDomainOverview,
  get_serp_results: getSerpResults,
  get_backlinks_overview: getBacklinksOverview,
};

export type GatewayLane =
  | { status: 'blocked'; reason: string }
  | {
      status: 'ready';
      origin: string;
      requestSecret: string;
      signingSecret: string;
      fetchImpl: (input: string, init: RequestInit) => Promise<Response>;
      now: () => number;
      actorId: string;
      appUrl: string | null;
      rememberApproval: (card: ApprovalRequest) => Promise<void>;
    };

export function isSuiteSeoAeoTool(name: string): name is SuiteSeoAeoTool {
  return Object.prototype.hasOwnProperty.call(SUITE_SEO_AEO_JOBS, name);
}

export type GatewayAccess =
  | { status: 'blocked'; reason: string }
  | { status: 'ready'; origin: string; requestSecret: string; signingSecret: string };

/** Null when the flag is off. Blocked when the flag is on and the environment gateway host cannot be called. */
export function gatewayAccess(env: Env): GatewayAccess | null {
  if (!flagEnabled(env.TOOL_GATEWAY_ENABLED)) return null;
  const origin = gatewayOrigin(env.TOOL_GATEWAY_URL, env.ENVIRONMENT);
  if (!env.TOOL_GATEWAY_URL?.trim()) return { status: 'blocked', reason: 'TOOL_GATEWAY_URL is empty.' };
  if (!origin) return { status: 'blocked', reason: 'TOOL_GATEWAY_URL is not an allowed gateway host for this environment.' };
  const requestSecret = env.LUMINARA_GATEWAY_HMAC_SUITE?.trim() ?? '';
  const signingSecret = env.LUMINARA_GATEWAY_SIGNING_SECRET?.trim() ?? '';
  if (!requestSecret) return { status: 'blocked', reason: 'LUMINARA_GATEWAY_HMAC_SUITE is not set.' };
  if (!signingSecret) return { status: 'blocked', reason: 'LUMINARA_GATEWAY_SIGNING_SECRET is not set.' };
  return { status: 'ready', origin, requestSecret, signingSecret };
}

/** Null when the flag is off. The lane carries the account that may store an approval card. */
export function suiteGatewayLane(env: Env, accountId: string, author: string): GatewayLane | null {
  const access = gatewayAccess(env);
  if (!access) return null;
  if (access.status === 'blocked') return access;
  const actor = `agent_${author}`;
  return {
    ...access,
    fetchImpl: fetch,
    now: () => Math.floor(Date.now() / 1000),
    actorId: isAgentId(actor) ? actor : 'agent_suite',
    appUrl: appOrigin(env.WEBAPP_URL),
    rememberApproval: (card) => rememberGatewayApproval(env, accountId, card),
  };
}

export async function runSuiteSeoAeo(name: SuiteSeoAeoTool, args: Record<string, unknown>, rt: PaidToolRuntime): Promise<ToolResult> {
  const lane = rt.gatewayLane;
  if (!lane) return handled('The tool gateway is not configured.', 'GATEWAY_UNCONFIGURED');
  if (lane.status === 'blocked') return handled(`The tool gateway is on, and ${lane.reason}`, 'GATEWAY_UNCONFIGURED');
  const blocked = blockedParameter(args);
  if (blocked) {
    return handled('Proxy, CAPTCHA, or robots override parameters are refused.', 'BLOCKED_PARAMETER');
  }
  if (!/^[A-Za-z0-9._:-]{1,200}$/.test(rt.accountId) || !isAgentId(lane.actorId)) {
    return handled('The gateway caller id is not usable.', 'INVALID_CALLER');
  }
  const client = createGatewayClient(lane);
  const job = SUITE_SEO_AEO_JOBS[name];
  const listed = await client.findTools(job);
  if (!listed.ok) return handled(listed.message, listed.code);
  const picked = listed.tools.find((item) => item.allowlisted && item.compliance_tag !== 'not_allowed');
  if (!picked) return handled(`No allowlisted gateway tool for ${job}. Nothing was called.`, 'GATEWAY_TOOL_NOT_LISTED');
  const described = await client.describeTool(picked.id);
  if (!described.ok) return handled(described.message, described.code);
  const tool = described.tool;
  if (!tool.allowlisted || tool.compliance_tag === 'not_allowed') {
    return handled(`No allowlisted gateway tool for ${job}. Nothing was called.`, 'GATEWAY_TOOL_NOT_LISTED');
  }
  const quoted = await client.quote(tool.id);
  if (!quoted.ok) return handled(quoted.message, quoted.code);
  const input = gatewayToolInput(name, args);
  const inputBlock = blockedParameter(input);
  if (inputBlock) return handled('Proxy, CAPTCHA, or robots override parameters are refused.', 'BLOCKED_PARAMETER');
  const ran = await client.run(tool.id, {
    input,
    idempotency_key: await idempotencyKey(tool.id, input, rt.accountId),
    caller: { app: 'suite', tenant_id: rt.accountId, actor_id: lane.actorId },
  });
  if (!ran.ok) return handled(ran.message, ran.code);
  if (ran.kind === 'approval') {
    await lane.rememberApproval(ran.approval);
    return approvalResult(ran.approval, lane.appUrl, ran.quote);
  }
  if (ran.receipt.outcome !== 'done') {
    return stamp(handled(`${tool.id} did not return a result. The receipt records the outcome.`, 'GATEWAY_NOT_DONE'), {
      sources: ran.evidence,
      receipt: ran.receipt,
      cost: costOf(quoted.quote),
    });
  }
  const measured = await measurementFrom(name, args, rt, ran.result);
  return stamp(measured, {
    sources: ran.evidence,
    receipt: ran.receipt,
    cost: costOf(quoted.quote),
  });
}

export function gatewayToolInput(name: SuiteSeoAeoTool, args: Record<string, unknown>): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  const seeds = stringList(args.seeds, 5);
  if (seeds.length) {
    input.seeds = seeds;
    input.query = seeds.join(' ');
  }
  const queries = stringList(args.queries, 5);
  if (queries.length) input.query = queries[0];
  if (typeof args.query === 'string' && args.query.trim()) input.query = args.query.trim();
  if (typeof args.domain === 'string' && args.domain.trim()) input.domain = args.domain.trim().replace(/^www\./, '');
  if (typeof args.brand === 'string' && args.brand.trim()) input.brand = args.brand.trim();
  if (typeof args.url === 'string' && /^https?:\/\//.test(args.url.trim())) input.urls = [args.url.trim()];
  if (typeof input.query !== 'string' && typeof input.domain === 'string') input.query = input.domain;
  if (name === 'get_visibility_snapshot' && queries.length) input.queries = queries;
  return input;
}

/** Browser contents rows become the same page shape the auditor already scores. */
export function pagesFromGatewayContents(rows: readonly { url?: string; title?: string; text?: string }[]): ScrapedPageEvidence[] {
  const pages: ScrapedPageEvidence[] = [];
  for (const row of rows) {
    const url = typeof row.url === 'string' ? row.url.trim() : '';
    const text = typeof row.text === 'string' ? row.text.trim() : '';
    if (!/^https:\/\//.test(url) || !text) continue;
    const title = typeof row.title === 'string' && row.title.trim() ? row.title.trim() : url;
    const words = text.split(/\s+/).filter(Boolean);
    pages.push({
      url,
      title,
      h1s: [title],
      schemasFound: [],
      wordCount: words.length,
      rawTextSnippet: text.slice(0, 400),
      source: 'direct',
    });
  }
  return pages;
}

export function serpFromGatewaySearch(query: string, rows: readonly { url?: string; title?: string; text?: string }[]): SerpEvidenceItem[] {
  const items: SerpEvidenceItem[] = [];
  for (const row of rows) {
    const url = typeof row.url === 'string' ? row.url.trim() : '';
    if (!/^https:\/\//.test(url)) continue;
    const title = typeof row.title === 'string' ? row.title : url;
    const snippet = typeof row.text === 'string' ? row.text.slice(0, 240) : '';
    items.push({ query, engine: 'exa', title, url, snippet, brandMentioned: false });
  }
  return items;
}

export async function agreedResearchChecks(input: {
  direct: Record<string, unknown>;
  viaGateway: Record<string, unknown>;
  signingSecret: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (input.direct.measurementStatus !== input.viaGateway.measurementStatus) {
    return { ok: false, reason: 'measurement_status' };
  }
  if (JSON.stringify(input.direct.keywords ?? null) !== JSON.stringify(input.viaGateway.keywords ?? null)) {
    return { ok: false, reason: 'keywords' };
  }
  if (input.direct.organicCount !== input.viaGateway.organicCount || input.direct.organicEtv !== input.viaGateway.organicEtv) {
    return { ok: false, reason: 'domain' };
  }
  if (input.direct.aggregateCitationRatePercent !== input.viaGateway.aggregateCitationRatePercent) {
    return { ok: false, reason: 'visibility' };
  }
  const sources = input.viaGateway.sources;
  if (!Array.isArray(sources) || sources.length < 1) return { ok: false, reason: 'sources' };
  const cost = input.viaGateway.cost;
  if (!isCost(cost)) return { ok: false, reason: 'cost' };
  const verified = await verifyReceipt(input.signingSecret, input.viaGateway.receipt);
  if (!verified.ok) return { ok: false, reason: 'receipt' };
  return { ok: true };
}

export function gatewayApprovalKey(accountId: string, id: string): string {
  return `gwapr:v1:${accountId}:${id}`;
}

export async function rememberGatewayApproval(env: Env, accountId: string, card: ApprovalRequest): Promise<void> {
  const kv = env.LUMINARA_KV;
  const owner = accountId;
  if (!kv || !owner) return;
  const ttl = Math.floor((Date.parse(card.expires_at) - Date.now()) / 1000);
  if (!Number.isFinite(ttl) || ttl < 60) return;
  await kv.put(gatewayApprovalKey(owner, card.id), JSON.stringify({ accountId: owner, card }), {
    expirationTtl: Math.min(ttl, 86_400),
  });
}

export async function readGatewayApproval(env: Env, accountId: string, id: string): Promise<ApprovalRequest | null> {
  const kv = env.LUMINARA_KV;
  if (!kv) return null;
  const raw = await kv.get(gatewayApprovalKey(accountId, id));
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as { accountId?: unknown; card?: unknown };
  if (record.accountId !== accountId) return null;
  return parseApprovalRequest(record.card);
}

function approvalResult(card: ApprovalRequest, appUrl: string | null, quote: SignedQuote | null): ToolResult {
  const link = `${appUrl ?? ''}?gateway_approval=${card.id}`;
  const cost = card.cost_estimate ?? costOf(quote);
  return {
    text: `${card.title}. ${card.summary} A person has to decide. ${link}`,
    structuredContent: {
      measurementStatus: 'not_measured',
      code: 'APPROVAL_REQUIRED',
      gatewayHandled: true,
      approval: card,
      cost,
    },
  };
}

async function measurementFrom(name: SuiteSeoAeoTool, args: Record<string, unknown>, rt: PaidToolRuntime, result: unknown): Promise<ToolResult> {
  const suite = isRecord(result) ? result.suite_measurement : undefined;
  if (isRecord(suite) && (suite.measurementStatus === 'measured' || suite.measurementStatus === 'estimated' || suite.measurementStatus === 'not_measured')) {
    return {
      text: typeof suite.summary === 'string' ? suite.summary : `${name} via the gateway.`,
      structuredContent: { ...suite },
    };
  }
  const replay = REPLAY[name];
  if (!replay || !isRecord(result)) {
    return handled('The gateway result did not include a Suite measurement.', 'GATEWAY_SHAPE');
  }
  const { gatewayLane: _lane, ...plain } = rt;
  return replay(args, { ...plain, dfsPost: async () => ({ ok: true, status: 200, body: result }) });
}

function stamp(result: ToolResult, extra: Record<string, unknown>): ToolResult {
  return {
    ...result,
    structuredContent: { ...result.structuredContent, gatewayHandled: true, ...extra },
  };
}

function handled(text: string, code: string): ToolResult {
  return {
    text,
    structuredContent: { measurementStatus: 'not_measured', code, gatewayHandled: true },
  };
}

function costOf(quote: SignedQuote | null): CostEstimate | null {
  if (!quote || typeof quote.estimated_cost.amount !== 'number') return null;
  return { amount: quote.estimated_cost.amount, currency: quote.estimated_cost.currency, verified: quote.estimated_cost.verified };
}

function isCost(value: unknown): value is CostEstimate {
  if (!isRecord(value) || typeof value.amount !== 'number' || !Number.isFinite(value.amount)) return false;
  return typeof value.currency === 'string' && value.currency.length === 3 && typeof value.verified === 'boolean';
}

async function idempotencyKey(toolId: string, input: Record<string, unknown>, tenantId: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson({ toolId, input, tenantId })));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `idem${hex.slice(0, 32)}`;
}

function stringList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim()).slice(0, max);
}

function appOrigin(raw: string | undefined): string | null {
  const trimmed = (raw ?? '').trim().replace(/\/$/, '');
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
