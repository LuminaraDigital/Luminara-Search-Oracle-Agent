/**
 * Suite client for the Luminara tool gateway (staging and production hosts).
 *
 * Provenance: builder, 2026-12-16. Read the phase 6 gateway spec, the v1
 * client on Luminara-Browser PR 12, and docs/contracts/approval-receipt.v1.json
 * from Suite PR 558. Treg source was not opened.
 *
 * Request header X-Luminara-Signature is HMAC-SHA256 over the unix time, a
 * period, and the raw body. The gateway checks that raw body. Receipts and
 * quotes use the same header shape over canonical JSON with sorted keys.
 */
import contract from '../../docs/contracts/approval-receipt.v1.json';
import {
  validateApprovalRequest,
  verifyReceipt as verifyContractReceipt,
  type ActionKind,
  type ApprovalApp,
  type ApprovalEvidence,
  type ApprovalRequest,
  type ApprovalRisk,
  type CostEstimate,
  type DecisionKind,
  type Receipt,
  type ReceiptOutcome,
} from '../trust/approvalReceipt';
import { canonicalJson } from '../trust/receiptCrypto';
import { buildGatewayProvenance, buildTenantBinding, encodeProvenanceHeader } from '../supervised/provenance';

export type {
  ActionKind,
  ApprovalApp,
  ApprovalEvidence,
  ApprovalRequest,
  ApprovalRisk,
  CostEstimate,
  DecisionKind,
  Receipt,
  ReceiptOutcome,
};

const DECISIONS = contract.$defs.ApprovalDecision.properties.decision.enum;

const STAGING_HOST = /^luminara-gateway-staging\.[a-z0-9-]+\.workers\.dev$/;
const PROD_HOST = /^(luminara-gateway\.[a-z0-9-]+\.workers\.dev|gateway\.luminarasuite\.com)$/;
const BLOCKED_KEY = /^(proxy|proxies|captcha|captcha_token|robots|robots_txt|ignore_robots|robots_override|override_robots|stealth|anti_bot)$/i;
const SIG_RE = /^t=([0-9]+),v1=([0-9a-fA-F]{64})$/;
const HEX64_RE = /^[0-9a-fA-F]{64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const TENANT_RE = /^[A-Za-z0-9._:-]{1,200}$/;

export type ToolSummary = {
  id: string;
  job: string;
  description: string;
  cost_class: string;
  compliance_tag: string;
  allowlisted: boolean;
  approval_required: boolean;
};

export type SignedQuote = {
  id: string;
  tool: string;
  estimated_cost: { amount: number | null; currency: string; verified: boolean };
  compliance_tag: string;
  approval_required: boolean;
  scheme: string;
  expires_at: string;
  signature: string;
};

export type GatewayFailure = { ok: false; status: number; code: string; message: string };

export type GatewayRun =
  | { ok: true; kind: 'approval'; approval: ApprovalRequest; quote: SignedQuote | null; approvalLink: string }
  | { ok: true; kind: 'result'; status: number; result: unknown; receipt: Receipt; evidence: ApprovalEvidence[] }
  | GatewayFailure;

type FetchImpl = (input: string, init: RequestInit) => Promise<Response>;

export type GatewayClient = {
  findTools: (job: string) => Promise<{ ok: true; tools: ToolSummary[] } | GatewayFailure>;
  describeTool: (id: string) => Promise<{ ok: true; tool: ToolSummary } | GatewayFailure>;
  quote: (id: string) => Promise<{ ok: true; quote: SignedQuote } | GatewayFailure>;
  run: (id: string, body: Record<string, unknown>) => Promise<GatewayRun>;
  decide: (id: string, body: { decision: DecisionKind; decided_by_user_id: string }) => Promise<GatewayRun | GatewayFailure>;
  supervisedCall: (method: 'GET' | 'POST', path: string, body?: Record<string, unknown>) => Promise<{ status: number; json: unknown } | GatewayFailure>;
};

/**
 * Empty is off. Staging accepts only luminara-gateway-staging.<account>.workers.dev;
 * production accepts only luminara-gateway.<account>.workers.dev or gateway.luminarasuite.com.
 */
export function gatewayOrigin(raw: string | undefined, environment?: string): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;
  const envName = (environment ?? '').trim().toLowerCase();
  const hostPattern = envName === 'production' ? PROD_HOST : STAGING_HOST;
  if (!hostPattern.test(url.hostname)) return null;
  return url.origin;
}

/** Agent ids use the exact prefixes agent_ and bot_. Mixed case is a human id. */
export function isAgentId(id: string): boolean {
  return id.startsWith('agent_') || id.startsWith('bot_');
}

export function isHumanDecider(id: string): boolean {
  const value = id.trim();
  if (!value || value.length > 200 || isAgentId(value)) return false;
  return TENANT_RE.test(value);
}

export function blockedParameter(value: unknown): string | null {
  const found: string[] = [];
  walkKeys(value, found);
  return found[0] ?? null;
}

export function gatewayApprovalIdFromText(text: string): string | null {
  const match = text.match(/\?gateway_approval=(apr_[A-Za-z0-9._:-]{1,80})\b/);
  return match?.[1] ?? null;
}

export const GATEWAY_APPROVAL_EVENT = 'luminara-gateway-approval';

export function createGatewayClient(opts: {
  origin: string;
  requestSecret: string;
  signingSecret: string;
  fetchImpl: FetchImpl;
  now: () => number;
  actorId?: string;
  tenantId?: string;
}): GatewayClient {
  async function call(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>): Promise<{ status: number; json: unknown } | GatewayFailure> {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const unix = opts.now();
    if (!Number.isSafeInteger(unix) || unix < 0) {
      return { ok: false, status: 0, code: 'bad_clock', message: 'The gateway clock is not unix seconds.' };
    }
    const senderId = opts.actorId?.trim() || 'agent_suite';
    let signature: string;
    let provenance: string;
    let tenantBinding = '';
    try {
      signature = await signRaw(opts.requestSecret, raw, unix);
      const envelope = await buildGatewayProvenance({
        secret: opts.requestSecret,
        senderId,
        rawBody: raw,
        nowSec: unix,
      });
      provenance = encodeProvenanceHeader(envelope);
      if (method === 'POST' && path.split('?')[0] === '/gw/v1/leases') {
        const tenantId = opts.tenantId?.trim() ?? '';
        if (!tenantId) {
          return { ok: false, status: 403, code: 'tenant_binding_required', message: 'A signed app tenant binding is required to issue a lease.' };
        }
        tenantBinding = canonicalJson(await buildTenantBinding({
          secret: opts.requestSecret,
          senderId,
          tenantId,
          nowSec: unix,
        }));
      }
    } catch {
      return { ok: false, status: 0, code: 'missing_secret', message: 'LUMINARA_GATEWAY_HMAC_SUITE is not set.' };
    }
    let response: Response;
    try {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'X-Luminara-App': 'suite',
        'X-Luminara-Signature': signature,
        'X-Luminara-Provenance': provenance,
      };
      if (tenantBinding) headers['X-Luminara-Tenant-Binding'] = tenantBinding;
      response = await opts.fetchImpl(`${opts.origin}${path}`, {
        method,
        headers,
        body: method === 'GET' ? undefined : raw,
      });
    } catch {
      return { ok: false, status: 0, code: 'network', message: 'The gateway could not be reached.' };
    }
    const json: unknown = await response.json().catch(() => null);
    if (json === null) {
      return { ok: false, status: response.status, code: 'bad_response', message: 'The gateway response was not JSON.' };
    }
    return { status: response.status, json };
  }

  return {
    async findTools(job) {
      const listed = await call('GET', `/gw/v1/tools?job=${encodeURIComponent(job)}`);
      if ('ok' in listed) return listed;
      if (listed.status !== 200) return failure(listed.status, listed.json);
      return { ok: true, tools: parseTools(listed.json) };
    },
    async describeTool(id) {
      const described = await call('GET', `/gw/v1/tools/${encodeURIComponent(id)}`);
      if ('ok' in described) return described;
      if (described.status !== 200) return failure(described.status, described.json);
      const tool = parseTool(isPlain(described.json) ? described.json.tool : undefined);
      if (!tool) return { ok: false, status: described.status, code: 'bad_response', message: 'The gateway tool description was not usable.' };
      return { ok: true, tool };
    },
    async quote(id) {
      const quoted = await call('POST', `/gw/v1/tools/${encodeURIComponent(id)}/quote`, {});
      if ('ok' in quoted) return quoted;
      if (quoted.status !== 200) return failure(quoted.status, quoted.json);
      const raw = isPlain(quoted.json) ? quoted.json.quote : undefined;
      const verified = await verifySigned(opts.signingSecret, raw);
      const quote = verified.ok ? parseQuote(raw) : null;
      if (!quote) return { ok: false, status: quoted.status, code: 'quote_unverified', message: 'The price quote did not verify.' };
      return { ok: true, quote };
    },
    async run(id, body) {
      const ran = await call('POST', `/gw/v1/tools/${encodeURIComponent(id)}/run`, body);
      if ('ok' in ran) return ran;
      return parseRun(ran.status, ran.json, opts.signingSecret);
    },
    async decide(id, body) {
      if (!isHumanDecider(body.decided_by_user_id)) {
        return { ok: false, status: 403, code: 'agent_cannot_decide', message: 'An agent cannot decide a spend.' };
      }
      if (!DECISIONS.includes(body.decision)) {
        return { ok: false, status: 400, code: 'invalid_decision', message: 'Decision must be approve or reject.' };
      }
      const decided = await call('POST', `/gw/v1/approvals/${encodeURIComponent(id)}/decide`, {
        decision: body.decision,
        decided_by_user_id: body.decided_by_user_id.trim(),
      });
      if ('ok' in decided) return decided;
      if (decided.status === 202 || decided.status === 200) return parseRun(decided.status, decided.json, opts.signingSecret);
      return failure(decided.status, decided.json);
    },
    async supervisedCall(method, path, body) {
      if (!path.startsWith('/gw/v1/')) {
        return { ok: false, status: 400, code: 'bad_path', message: 'Supervised gateway calls stay on /gw/v1/.' };
      }
      return call(method, path, body);
    },
  };
}

export async function verifyReceipt(secret: string, receipt: unknown): Promise<{ ok: true; receipt: Receipt } | GatewayFailure> {
  if (!secret) return { ok: false, status: 0, code: 'missing_secret', message: 'LUMINARA_GATEWAY_SIGNING_SECRET is not set.' };
  const verified = await verifyContractReceipt(secret, receipt, Number.MAX_SAFE_INTEGER);
  if (!verified.ok) {
    const code = verified.reason.startsWith('receipt') ? 'malformed_receipt' : verified.reason;
    return { ok: false, status: 0, code, message: 'The receipt signature did not verify.' };
  }
  return { ok: true, receipt: verified.receipt };
}

export function parseApprovalRequest(value: unknown): ApprovalRequest | null {
  const checked = validateApprovalRequest(value);
  return checked.ok ? checked.value : null;
}

async function signRaw(secret: string, rawBody: string, unix: number): Promise<string> {
  if (!secret) throw new Error('missing secret');
  const hex = await hmacHex(secret, `${unix}.${rawBody}`);
  return `t=${unix},v1=${hex}`;
}

async function verifySigned(secret: string, value: unknown): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!isPlain(value) || typeof value.signature !== 'string') return { ok: false, reason: 'malformed_signature' };
  const match = SIG_RE.exec(value.signature.trim());
  if (!match) return { ok: false, reason: 'malformed_signature' };
  const unsigned: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (key === 'signature') continue;
    unsigned[key] = value[key];
  }
  let body: string;
  try {
    body = canonicalJson(unsigned);
  } catch {
    return { ok: false, reason: 'not_canonical' };
  }
  const ok = await hmacOk(secret, `${match[1]}.${body}`, match[2]);
  return ok ? { ok: true } : { ok: false, reason: 'signature_mismatch' };
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function hmacOk(secret: string, message: string, hex: string): Promise<boolean> {
  if (!HEX64_RE.test(hex)) return false;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', key, bytes, new TextEncoder().encode(message));
}

async function parseRun(status: number, json: unknown, signingSecret: string): Promise<GatewayRun> {
  if (!isPlain(json)) return { ok: false, status, code: 'bad_response', message: 'The gateway response was not an object.' };
  if (status === 202 && json.approval !== undefined) {
    const approval = parseApprovalRequest(json.approval);
    if (!approval) return { ok: false, status, code: 'malformed_approval', message: 'The approval card does not match the contract.' };
    const quote = await verifiedQuote(signingSecret, json.quote);
    const link = typeof json.approval_link === 'string' ? json.approval_link : `/gw/v1/approvals/${approval.id}/decide`;
    return { ok: true, kind: 'approval', approval, quote, approvalLink: link };
  }
  if (json.receipt === undefined) return failure(status, json);
  const verified = await verifyReceipt(signingSecret, json.receipt);
  if (!verified.ok) return verified;
  const evidence: ApprovalEvidence[] = [];
  if (Array.isArray(json.evidence)) {
    for (const item of json.evidence) {
      const row = parseEvidence(item);
      if (row) evidence.push(row);
    }
  }
  return { ok: true, kind: 'result', status, result: json.result, receipt: verified.receipt, evidence };
}

async function verifiedQuote(secret: string, value: unknown): Promise<SignedQuote | null> {
  const verified = await verifySigned(secret, value);
  if (!verified.ok) return null;
  return parseQuote(value);
}

function parseQuote(value: unknown): SignedQuote | null {
  if (!isPlain(value)) return null;
  const cost = isPlain(value.estimated_cost) ? value.estimated_cost : null;
  if (!cost || typeof value.id !== 'string' || typeof value.signature !== 'string') return null;
  if (typeof value.tool !== 'string' || typeof value.expires_at !== 'string' || !DATE_RE.test(value.expires_at)) return null;
  const amount = cost.amount === null ? null : typeof cost.amount === 'number' && Number.isFinite(cost.amount) ? cost.amount : null;
  if (cost.amount !== null && amount === null) return null;
  if (typeof cost.currency !== 'string' || cost.currency.length !== 3 || typeof cost.verified !== 'boolean') return null;
  return {
    id: value.id,
    tool: value.tool,
    estimated_cost: { amount, currency: cost.currency, verified: cost.verified },
    compliance_tag: typeof value.compliance_tag === 'string' ? value.compliance_tag : 'unknown',
    approval_required: value.approval_required === true,
    scheme: typeof value.scheme === 'string' ? value.scheme : '',
    expires_at: value.expires_at,
    signature: value.signature,
  };
}

function parseTools(json: unknown): ToolSummary[] {
  if (!isPlain(json) || !Array.isArray(json.tools)) return [];
  const tools: ToolSummary[] = [];
  for (const item of json.tools) {
    const tool = parseTool(item);
    if (tool) tools.push(tool);
  }
  return tools;
}

function parseTool(value: unknown): ToolSummary | null {
  if (!isPlain(value) || typeof value.id !== 'string' || typeof value.job !== 'string') return null;
  return {
    id: value.id,
    job: value.job,
    description: typeof value.description === 'string' ? value.description : '',
    cost_class: typeof value.cost_class === 'string' ? value.cost_class : 'unknown',
    compliance_tag: typeof value.compliance_tag === 'string' ? value.compliance_tag : 'unknown',
    allowlisted: value.allowlisted === true,
    approval_required: value.approval_required === true,
  };
}

function parseEvidence(value: unknown): ApprovalEvidence | null {
  if (!isPlain(value)) return null;
  if (typeof value.source_url !== 'string' || !/^https?:\/\//.test(value.source_url)) return null;
  if (typeof value.excerpt !== 'string' || [...value.excerpt].length > 500) return null;
  const row: ApprovalEvidence = { source_url: value.source_url, excerpt: value.excerpt };
  if (value.citation_envelope !== undefined) {
    if (!isPlain(value.citation_envelope)) return null;
    row.citation_envelope = value.citation_envelope;
  }
  return row;
}

function failure(status: number, json: unknown): GatewayFailure {
  const error = isPlain(json) && isPlain(json.error) ? json.error : null;
  const code = error && typeof error.code === 'string' ? error.code : 'gateway_error';
  const message = error && typeof error.message === 'string' ? error.message : 'The gateway refused the call.';
  return { ok: false, status, code, message };
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function walkKeys(value: unknown, found: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) walkKeys(item, found);
    return;
  }
  if (!isPlain(value)) return;
  for (const [key, item] of Object.entries(value)) {
    if (BLOCKED_KEY.test(key)) found.push(key);
    walkKeys(item, found);
  }
}
