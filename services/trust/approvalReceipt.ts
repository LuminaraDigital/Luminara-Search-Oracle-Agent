/**
 * Approval card and signed receipt contract, version 1.
 * docs/contracts/approval-receipt.v1.json is the source of truth.
 * No worker route calls this module.
 *
 * Receipt MAC: HMAC-SHA256 over `${unix}.${canonicalJson}`, written as
 * `t=<unix>,v1=<hex>`. canonicalJson sorts keys. The signature field is left
 * out of the signed bytes. signSuiteHmac and signRequestMac also bind method
 * and path, so this module signs the receipt body on its own with the same
 * WebCrypto HMAC-SHA256.
 */
import contract from '../../docs/contracts/approval-receipt.v1.json';
import { own } from '../own';
import { canonicalJson } from './receiptCrypto';

export const SUPPORTED_SCHEMA_KEYWORDS = [
  'type',
  'enum',
  'pattern',
  'minLength',
  'maxLength',
  'format',
  'required',
  'properties',
  'additionalProperties',
  'items',
] as const;

/** Documentation and structure. check() does not enforce these. */
export const ANNOTATION_SCHEMA_KEYWORDS = ['$schema', '$id', '$defs', 'title', 'description', 'version'] as const;

export type ApprovalApp = 'suite' | 'lsi' | 'browser';
export type ActionKind = 'send' | 'delete' | 'publish' | 'spend' | 'handoff' | 'other';
export type ApprovalRisk = 'low' | 'medium' | 'high';
export type DecisionKind = 'approve' | 'reject' | 'edit';
export type ReceiptOutcome = 'done' | 'failed' | 'skipped' | 'quiet';

export type CitationEnvelope = Record<string, unknown>;

export type ApprovalEvidence = {
  source_url: string;
  excerpt: string;
  citation_envelope?: CitationEnvelope;
};

export type CostEstimate = {
  amount: number;
  currency: string;
  verified: boolean;
};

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

export type ApprovalDecision = {
  request_id: string;
  decision: DecisionKind;
  decided_by_user_id: string;
  decided_at: string;
  edited_payload_sha256?: string;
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

export type ContractRejection = { ok: false; reason: string };
export type ContractAcceptance<T> = { ok: true; value: T };

type SchemaNode = {
  type?: string;
  enum?: readonly unknown[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  format?: string;
  required?: readonly string[];
  properties?: Record<string, SchemaNode>;
  additionalProperties?: boolean;
  items?: SchemaNode;
  description?: string;
};

const defs = contract.$defs as unknown as Record<string, SchemaNode>;

const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/;
const SIGNATURE_RE = /^t=([0-9]+),v1=([0-9a-fA-F]{64})$/;

function accepted<T>(value: T): ContractAcceptance<T> {
  return { ok: true, value };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function jsonType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

/** RFC 3339 date-time. The calendar numbers have to round-trip, so 2026-02-31 is rejected. */
function isDateTime(value: string): boolean {
  const match = DATE_TIME_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (match[8] !== 'Z') {
    const offsetHour = Number(match[9]);
    const offsetMinute = Number(match[10]);
    if (offsetHour > 23 || offsetMinute > 59) return false;
  }
  const utc = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day &&
    utc.getUTCHours() === hour &&
    utc.getUTCMinutes() === minute &&
    utc.getUTCSeconds() === second
  );
}

function isUri(value: string): boolean {
  try {
    return /^[a-z][a-z0-9+.-]*:$/i.test(new URL(value).protocol);
  } catch {
    return false;
  }
}

function formatOk(format: string, value: string): boolean {
  if (format === 'date-time') return isDateTime(value);
  if (format === 'uri') return isUri(value);
  return false;
}

function check(value: unknown, node: SchemaNode, path: string): string | null {
  if (node.type) {
    const got = jsonType(value);
    const typeOk = got === node.type || (node.type === 'number' && got === 'integer');
    if (!typeOk) return `${path}: expected ${node.type}, got ${got}`;
  }
  if (node.enum && !node.enum.some((item) => item === value)) {
    return `${path}: must be one of ${node.enum.join(', ')}`;
  }
  if (typeof value === 'string') {
    const chars = [...value].length;
    if (node.minLength !== undefined && chars < node.minLength) return `${path}: shorter than ${node.minLength} characters`;
    if (node.maxLength !== undefined && chars > node.maxLength) return `${path}: longer than ${node.maxLength} characters`;
    if (node.pattern && !new RegExp(node.pattern, 'u').test(value)) return `${path}: wrong format`;
    if (node.format && !formatOk(node.format, value)) return `${path}: wrong format`;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return `${path}: not a finite number`;
  if (Array.isArray(value) && node.items) {
    for (let i = 0; i < value.length; i++) {
      const itemError = check(value[i], node.items, `${path}[${i}]`);
      if (itemError) return itemError;
    }
  }
  if (isPlainObject(value)) {
    for (const key of node.required ?? []) {
      if (!Object.hasOwn(value, key)) return `${path}.${key}: missing`;
    }
    const properties = node.properties ?? {};
    for (const key of Object.keys(value)) {
      const child = Object.hasOwn(properties, key) ? properties[key] : undefined;
      if (!child) {
        if (node.additionalProperties === false) return `${path}.${key}: not in the contract`;
        continue;
      }
      const childError = check(own(value, key), child, `${path}.${key}`);
      if (childError) return childError;
    }
  }
  return null;
}

export function validateApprovalRequest(input: unknown): ContractAcceptance<ApprovalRequest> | ContractRejection {
  const reason = check(input, defs.ApprovalRequest, 'request');
  if (reason) return { ok: false, reason };
  return accepted(input as ApprovalRequest);
}

// shortcut: agent ids are the exact prefixes agent_ and bot_, widen to a case-insensitive trim if a caller can mint mixed-case ids.
function isAgentId(id: string): boolean {
  return id.startsWith('agent_') || id.startsWith('bot_');
}

export function validateDecision(input: unknown): ContractAcceptance<ApprovalDecision> | ContractRejection {
  if (isPlainObject(input)) {
    const id = own(input, 'decided_by_user_id');
    if (typeof id === 'string' && isAgentId(id)) {
      return { ok: false, reason: 'decision.decided_by_user_id: agents may never decide' };
    }
  }
  const reason = check(input, defs.ApprovalDecision, 'decision');
  if (reason) return { ok: false, reason };
  return accepted(input as ApprovalDecision);
}

/** Canonical JSON of a receipt with the signature field removed. Keys are sorted. */
export function canonicalReceiptJson(receipt: object): string {
  if (Array.isArray(receipt)) throw new Error('canonicalReceiptJson: receipt must be an object');
  const fields: Record<string, unknown> = {};
  for (const key of Object.keys(receipt)) {
    if (key === 'signature') continue;
    const value = own(receipt, key);
    if (value !== undefined) fields[key] = value;
  }
  return canonicalJson(fields);
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const encoded = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoded.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoded.encode(message));
  return [...new Uint8Array(sig)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Constant-time compare. secretEquals lives in the worker, and this module does not import it. */
function macEquals(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (i < a.length ? a.charCodeAt(i) : 0) ^ (i < b.length ? b.charCodeAt(i) : 0);
  }
  return diff === 0;
}

export async function signReceipt(secret: string, receipt: object, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  if (secret.length === 0) throw new Error('signReceipt: secret is empty');
  if (!Number.isSafeInteger(nowSec) || nowSec < 0) throw new Error('signReceipt: timestamp must be unix seconds');
  const mac = await hmacSha256Hex(secret, `${nowSec}.${canonicalReceiptJson(receipt)}`);
  return `t=${nowSec},v1=${mac}`;
}

export async function verifyReceipt(
  secret: string,
  receipt: unknown,
  toleranceSeconds: number,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ ok: true; receipt: Receipt } | ContractRejection> {
  if (typeof secret !== 'string' || secret.length === 0) return { ok: false, reason: 'missing_secret' };
  if (typeof toleranceSeconds !== 'number' || !Number.isFinite(toleranceSeconds) || toleranceSeconds < 0) {
    return { ok: false, reason: 'bad_tolerance' };
  }
  if (!Number.isSafeInteger(nowSec) || nowSec < 0) return { ok: false, reason: 'bad_clock' };
  const reason = check(receipt, defs.Receipt, 'receipt');
  if (reason) return { ok: false, reason };
  const signed = receipt as Receipt;
  const match = SIGNATURE_RE.exec(signed.signature);
  const digits = match?.[1];
  const presented = match?.[2];
  if (!digits || !presented) return { ok: false, reason: 'malformed_signature' };
  const timestamp = Number(digits);
  if (!Number.isSafeInteger(timestamp)) return { ok: false, reason: 'malformed_signature' };
  if (Math.abs(nowSec - timestamp) > toleranceSeconds) return { ok: false, reason: 'timestamp_out_of_tolerance' };
  let body: string;
  try {
    body = canonicalReceiptJson(signed);
  } catch {
    return { ok: false, reason: 'not_canonical' };
  }
  const expected = await hmacSha256Hex(secret, `${digits}.${body}`);
  if (!macEquals(presented.toLowerCase(), expected)) return { ok: false, reason: 'signature_mismatch' };
  return { ok: true, receipt: signed };
}
