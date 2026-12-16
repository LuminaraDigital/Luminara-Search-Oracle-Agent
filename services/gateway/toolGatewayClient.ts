/**
 * Suite client for the staging tool gateway (luminara-gateway-staging).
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
import { canonicalJson } from '../trust/receiptCrypto';

const APPS = contract.$defs.ApprovalRequest.properties.app.enum;
const ACTION_KINDS = contract.$defs.ApprovalRequest.properties.action_kind.enum;
const RISKS = contract.$defs.ApprovalRequest.properties.risk.enum;
const OUTCOMES = contract.$defs.Receipt.properties.outcome.enum;
const DECISIONS = contract.$defs.ApprovalDecision.properties.decision.enum;

const STAGING_HOST = /^luminara-gateway-staging\.[a-z0-9-]+\.workers\.dev$/;
const BLOCKED_KEY = /^(proxy|proxies|captcha|captcha_token|robots|robots_txt|ignore_robots|robots_override|override_robots|stealth|anti_bot)$/i;
const SIG_RE = /^t=([0-9]+),v1=([0-9a-fA-F]{64})$/;
const APR_RE = /^apr_.+$/;
const RCPT_RE = /^rcpt_.+$/;
const HEX64_RE = /^[0-9a-fA-F]{64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const TENANT_RE = /^[A-Za-z0-9._:-]{1,200}$/;

export type ApprovalApp = (typeof APPS)[number];
export type ActionKind = (typeof ACTION_KINDS)[number];
export type ApprovalRisk = (typeof RISKS)[number];
export type ReceiptOutcome = (typeof OUTCOMES)[number];
export type DecisionKind = (typeof DECISIONS)[number];

export type CostEstimate = { amount: number; currency: string; verified: boolean };

export type ApprovalEvidence = { source_url: string; excerpt: string; citation_envelope?: Record<string, unknown> };

export type ApprovalRequest = {
  id: string;
  app: ApprovalApp;
  action_kind: ActionKind;
  title: string;
  summary: string;
  evidence: ApprovalEvidence[];
  risk: ApprovalRisk;
  cost_estimate?: CostEstimate;
  batch_id?: string;
  requested_by: string;
  created_at: string;
  expires_at: string;
};

export type Receipt = {
  id: string;
  request_id: string;
  app: ApprovalApp;
  action_kind: ActionKind;
  outcome: ReceiptOutcome;
  occurred_at: string;
  inputs_sha256: string;
  evidence_sha256: string;
  prev_receipt_id?: string;
  signature: string;
};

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
};

/** Empty is off. Anything other than the staging worker host is refused. */
export function gatewayOrigin(raw: string | undefined): string | null {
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
  if (!STAGING_HOST.test(url.hostname)) return null;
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
}): GatewayClient {
  async function call(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>): Promise<{ status: number; json: unknown } | GatewayFailure> {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const unix = opts.now();
    if (!Number.isSafeInteger(unix) || unix < 0) {
      return { ok: false, status: 0, code: 'bad_clock', message: 'The gateway clock is not unix seconds.' };
    }
    let signature: string;
    try {
      signature = await signRaw(opts.requestSecret, raw, unix);
    } catch {
      return { ok: false, status: 0, code: 'missing_secret', message: 'LUMINARA_GATEWAY_HMAC_SUITE is not set.' };
    }
    let response: Response;
    try {
      response = await opts.fetchImpl(`${opts.origin}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'x-luminara-app': 'suite',
          'X-Luminara-Signature': signature,
        },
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
  };
}

export async function verifyReceipt(secret: string, receipt: unknown): Promise<{ ok: true; receipt: Receipt } | GatewayFailure> {
  if (!secret) return { ok: false, status: 0, code: 'missing_secret', message: 'LUMINARA_GATEWAY_SIGNING_SECRET is not set.' };
  const verified = await verifySigned(secret, receipt);
  if (!verified.ok) return { ok: false, status: 0, code: verified.reason, message: 'The receipt signature did not verify.' };
  const parsed = parseReceipt(receipt);
  if (!parsed) return { ok: false, status: 0, code: 'malformed_receipt', message: 'The receipt does not match the contract.' };
  return { ok: true, receipt: parsed };
}

export function parseApprovalRequest(value: unknown): ApprovalRequest | null {
  if (!isPlain(value)) return null;
  const allowed = ['id', 'app', 'action_kind', 'title', 'summary', 'evidence', 'risk', 'cost_estimate', 'batch_id', 'requested_by', 'created_at', 'expires_at'];
  if (Object.keys(value).some((key) => !allowed.includes(key))) return null;
  if (typeof value.id !== 'string' || !APR_RE.test(value.id)) return null;
  if (!oneOf(value.app, APPS) || !oneOf(value.action_kind, ACTION_KINDS) || !oneOf(value.risk, RISKS)) return null;
  if (typeof value.title !== 'string' || titleRejected(value.title)) return null;
  if (typeof value.summary !== 'string' || [...value.summary].length > 600) return null;
  if (!Array.isArray(value.evidence)) return null;
  const evidence: ApprovalEvidence[] = [];
  for (const item of value.evidence) {
    const row = parseEvidence(item);
    if (!row) return null;
    evidence.push(row);
  }
  if (typeof value.requested_by !== 'string' || !/^(agent_|bot_).+$/.test(value.requested_by)) return null;
  if (typeof value.created_at !== 'string' || !DATE_RE.test(value.created_at)) return null;
  if (typeof value.expires_at !== 'string' || !DATE_RE.test(value.expires_at)) return null;
  const card: ApprovalRequest = {
    id: value.id,
    app: value.app,
    action_kind: value.action_kind,
    title: value.title,
    summary: value.summary,
    evidence,
    risk: value.risk,
    requested_by: value.requested_by,
    created_at: value.created_at,
    expires_at: value.expires_at,
  };
  if (value.cost_estimate !== undefined) {
    const cost = parseCost(value.cost_estimate);
    if (!cost) return null;
    card.cost_estimate = cost;
  }
  if (value.batch_id !== undefined) {
    if (typeof value.batch_id !== 'string' || !value.batch_id) return null;
    card.batch_id = value.batch_id;
  }
  return card;
}

function titleRejected(title: string): boolean {
  const chars = [...title];
  if (chars.length < 1 || chars.length > 120) return true;
  if (/[<>]/.test(title)) return true;
  return /[\p{Cc}\p{Cf}]/u.test(title);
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

function parseReceipt(value: unknown): Receipt | null {
  if (!isPlain(value)) return null;
  const allowed = ['id', 'request_id', 'app', 'action_kind', 'outcome', 'occurred_at', 'inputs_sha256', 'evidence_sha256', 'prev_receipt_id', 'signature'];
  if (Object.keys(value).some((key) => !allowed.includes(key))) return null;
  if (typeof value.id !== 'string' || !RCPT_RE.test(value.id)) return null;
  if (typeof value.request_id !== 'string' || !APR_RE.test(value.request_id)) return null;
  if (!oneOf(value.app, APPS) || !oneOf(value.action_kind, ACTION_KINDS) || !oneOf(value.outcome, OUTCOMES)) return null;
  if (typeof value.occurred_at !== 'string' || !DATE_RE.test(value.occurred_at)) return null;
  if (typeof value.inputs_sha256 !== 'string' || !HEX64_RE.test(value.inputs_sha256)) return null;
  if (typeof value.evidence_sha256 !== 'string' || !HEX64_RE.test(value.evidence_sha256)) return null;
  if (typeof value.signature !== 'string' || !SIG_RE.test(value.signature)) return null;
  const receipt: Receipt = {
    id: value.id,
    request_id: value.request_id,
    app: value.app,
    action_kind: value.action_kind,
    outcome: value.outcome,
    occurred_at: value.occurred_at,
    inputs_sha256: value.inputs_sha256,
    evidence_sha256: value.evidence_sha256,
    signature: value.signature,
  };
  if (value.prev_receipt_id !== undefined) {
    if (typeof value.prev_receipt_id !== 'string' || !RCPT_RE.test(value.prev_receipt_id)) return null;
    receipt.prev_receipt_id = value.prev_receipt_id;
  }
  return receipt;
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

function parseCost(value: unknown): CostEstimate | null {
  if (!isPlain(value) || typeof value.amount !== 'number' || !Number.isFinite(value.amount)) return null;
  if (typeof value.currency !== 'string' || value.currency.length !== 3 || typeof value.verified !== 'boolean') return null;
  return { amount: value.amount, currency: value.currency, verified: value.verified };
}

function failure(status: number, json: unknown): GatewayFailure {
  const error = isPlain(json) && isPlain(json.error) ? json.error : null;
  const code = error && typeof error.code === 'string' ? error.code : 'gateway_error';
  const message = error && typeof error.message === 'string' ? error.message : 'The gateway refused the call.';
  return { ok: false, status, code, message };
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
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
