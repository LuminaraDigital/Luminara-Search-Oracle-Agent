import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import contract from '../docs/contracts/approval-receipt.v1.json';
import {
  ANNOTATION_SCHEMA_KEYWORDS,
  SUPPORTED_SCHEMA_KEYWORDS,
  canonicalReceiptJson,
  signReceipt,
  validateApprovalRequest,
  validateDecision,
  verifyReceipt,
  type ApprovalDecision,
  type ApprovalRequest,
} from '../services/trust/approvalReceipt';

const CONTRACT_PATH = path.resolve(__dirname, '../docs/contracts/approval-receipt.v1.json');
/** sha256 of docs/contracts/approval-receipt.v1.json, bytes including the trailing newline. */
const CONTRACT_SHA256 = 'f72fcd970a9c3d7f9fc456d399297dc8c5f91a5ce2b548db66df3d2acc40f390';

const SECRET = 'approval-receipt-test-secret';
const NOW = 1_700_000_000;
const HEX_A = 'a'.repeat(64);
const HEX_B = 'b'.repeat(64);

function request(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    id: 'apr_01',
    app: 'suite',
    action_kind: 'send',
    title: 'Send the weekly digest',
    summary: 'Send the digest to the list the project already uses.',
    evidence: [
      {
        source_url: 'https://luminarasuite.com/app',
        excerpt: 'The digest is ready.',
        citation_envelope: { source: 'audit' },
      },
    ],
    risk: 'low',
    requested_by: 'agent_digest',
    created_at: '2026-12-15T22:00:00Z',
    expires_at: '2026-12-16T22:00:00Z',
    ...overrides,
  };
}

function decision(overrides: Partial<ApprovalDecision> = {}): ApprovalDecision {
  return {
    request_id: 'apr_01',
    decision: 'approve',
    decided_by_user_id: 'user_1',
    decided_at: '2026-12-15T22:05:00Z',
    ...overrides,
  };
}

function receiptBody(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rcpt_01',
    request_id: 'apr_01',
    app: 'lsi',
    action_kind: 'handoff',
    outcome: 'done',
    occurred_at: '2026-12-15T22:06:00Z',
    inputs_sha256: HEX_A,
    evidence_sha256: HEX_B,
    prev_receipt_id: 'rcpt_00',
    ...overrides,
  };
}

function* schemaNodes(node: unknown): Generator<Record<string, unknown>> {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return;
  const record = node as Record<string, unknown>;
  yield record;
  for (const [key, value] of Object.entries(record)) {
    if (key === 'properties' || key === '$defs') {
      for (const child of Object.values(value as object)) yield* schemaNodes(child);
    } else if (key === 'items') {
      yield* schemaNodes(value);
    }
  }
}

describe('approval receipt contract file', () => {
  const text = readFileSync(CONTRACT_PATH, 'utf8');

  it('pins the contract bytes', () => {
    const hash = createHash('sha256').update(readFileSync(CONTRACT_PATH)).digest('hex');
    expect(hash).toBe(CONTRACT_SHA256);
    expect(text.endsWith('\n')).toBe(true);
    expect(text.includes('\r')).toBe(false);
    expect(text.includes('\t')).toBe(false);
    expect(text.includes('\u2014')).toBe(false);
    expect(text.includes('\u2013')).toBe(false);
  });

  it('keeps the top-level keys and defs in contract order', () => {
    expect(Object.keys(contract)).toEqual(['$schema', '$id', 'title', 'version', '$defs']);
    expect(contract.$id).toBe('https://luminarasuite.com/contracts/approval-receipt.v1.json');
    expect(contract.title).toBe('Luminara approval card and receipt contract');
    expect(contract.version).toBe('1.0.0');
    expect(Object.keys(contract.$defs)).toEqual(['ApprovalRequest', 'ApprovalDecision', 'Receipt']);
    const human = contract.$defs.ApprovalDecision.properties.decided_by_user_id.pattern;
    expect(new RegExp(human, 'u').test('agent_1')).toBe(false);
    expect(new RegExp(human, 'u').test('bot_1')).toBe(false);
    expect(new RegExp(human, 'u').test('user_1')).toBe(true);
    expect(contract.$defs.ApprovalRequest.properties.id.pattern).toBe('^apr_.+$');
    expect(contract.$defs.Receipt.properties.id.pattern).toBe('^rcpt_.+$');
    expect(contract.$defs.ApprovalRequest.properties.requested_by.pattern).toBe('^(agent_|bot_).+$');
    expect(contract.$defs.ApprovalDecision.properties.request_id.pattern).toBe('^apr_.+$');
    expect(contract.$defs.Receipt.properties.request_id.pattern).toBe('^apr_.+$');
    expect(contract.$defs.Receipt.properties.prev_receipt_id.pattern).toBe('^rcpt_.+$');
    expect(new RegExp(contract.$defs.ApprovalRequest.properties.requested_by.pattern, 'u').test('user_1')).toBe(false);
    expect(new RegExp(contract.$defs.ApprovalRequest.properties.id.pattern, 'u').test('apr_01')).toBe(true);
    expect(new RegExp(contract.$defs.ApprovalRequest.properties.id.pattern, 'u').test('apr_01\n')).toBe(false);
    expect(new RegExp(contract.$defs.Receipt.properties.id.pattern, 'u').test('rcpt_01')).toBe(true);
  });

  it('compiles the title pattern with the unicode flag the validator uses', () => {
    const pattern = contract.$defs.ApprovalRequest.properties.title.pattern;
    expect(pattern).toBe('^[^<>\\p{Cc}\\p{Cf}]+$');
    const withUnicode = new RegExp(pattern, 'u');
    const withoutUnicode = new RegExp(pattern);
    expect(withUnicode.test('Plain café')).toBe(true);
    expect(withUnicode.test('Send\u200bdigest')).toBe(false);
    expect(withoutUnicode.test('Send\u200bdigest')).toBe(true);
    expect(validateApprovalRequest({ ...request(), title: 'Plain café' }).ok).toBe(true);
    expect(validateApprovalRequest({ ...request(), title: 'Send\u200bdigest' }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), title: 'Send\u0000now' }).ok).toBe(false);
  });

  it('uses only keywords the checker implements', () => {
    const allowed = new Set<string>([...SUPPORTED_SCHEMA_KEYWORDS, ...ANNOTATION_SCHEMA_KEYWORDS]);
    for (const node of schemaNodes(contract)) {
      for (const key of Object.keys(node)) {
        expect(allowed.has(key), key).toBe(true);
      }
    }
  });
});

describe('validateApprovalRequest', () => {
  it('accepts a complete request and one with the optional fields omitted', () => {
    expect(validateApprovalRequest(request())).toEqual({ ok: true, value: request() });
    expect(validateApprovalRequest({
      ...request(),
      evidence: [{ source_url: 'https://example.com/a', excerpt: '' }],
    }).ok).toBe(true);
    expect(validateApprovalRequest(request({
      cost_estimate: { amount: 1.5, currency: 'USD', verified: false },
      batch_id: 'batch_1',
    })).ok).toBe(true);
  });

  it('accepts every app, action kind, and risk', () => {
    for (const app of ['suite', 'lsi', 'browser'] as const) expect(validateApprovalRequest(request({ app })).ok).toBe(true);
    for (const action_kind of ['send', 'delete', 'publish', 'spend', 'handoff', 'other'] as const) {
      expect(validateApprovalRequest(request({ action_kind })).ok).toBe(true);
    }
    for (const risk of ['low', 'medium', 'high'] as const) expect(validateApprovalRequest(request({ risk })).ok).toBe(true);
  });

  it('rejects shape errors', () => {
    expect(validateApprovalRequest(null).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), extra: true }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), id: 'req_01' }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), app: 'crm' }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), title: 'a'.repeat(121) }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), title: 'Send <b>now</b>' }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), title: 'Send\u200bdigest' }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), summary: 's'.repeat(601) }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), requested_by: 'user_1' }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), created_at: '2026-02-31T00:00:00Z' }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), created_at: '2026-12-15' }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), created_at: '2026-12-15T24:00:00Z' }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), created_at: '2026-12-15T22:00:00+05:30' }).ok).toBe(true);
    expect(validateApprovalRequest({ ...request(), created_at: '2026-12-15T22:00:00+24:00' }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), evidence: [{ source_url: 'not a uri', excerpt: 'x' }] }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), evidence: [{ source_url: 'https://example.com', excerpt: 'e'.repeat(501) }] }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), evidence: [{ source_url: 'https://example.com', excerpt: 'x', citation_envelope: 'nope' }] }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), cost_estimate: { amount: 1, currency: 'US', verified: true } }).ok).toBe(false);
    expect(validateApprovalRequest({ ...request(), cost_estimate: { amount: Number.NaN, currency: 'USD', verified: true } }).ok).toBe(false);
    const { title, ...missingTitle } = request();
    expect(validateApprovalRequest(missingTitle).ok).toBe(false);
    expect(title).toBe('Send the weekly digest');
  });
});

describe('validateDecision', () => {
  it('accepts a human decision, including edit without a payload hash', () => {
    expect(validateDecision(decision())).toEqual({ ok: true, value: decision() });
    expect(validateDecision(decision({ decision: 'reject', decided_by_user_id: 'firebaseUid' })).ok).toBe(true);
    expect(validateDecision(decision({ decision: 'edit' })).ok).toBe(true);
    expect(validateDecision(decision({ decision: 'edit', edited_payload_sha256: HEX_A })).ok).toBe(true);
    expect(validateDecision({ ...decision(), decided_by_user_id: 'not_agent_1' }).ok).toBe(true);
  });

  it('rejects an agent decider', () => {
    for (const decided_by_user_id of ['agent_1', 'bot_1', 'agent_', 'bot_ops']) {
      expect(validateDecision(decision({ decided_by_user_id }))).toEqual({
        ok: false,
        reason: 'decision.decided_by_user_id: agents may never decide',
      });
    }
  });

  it('rejects a bad hash and a missing request id', () => {
    expect(validateDecision(decision({ edited_payload_sha256: 'abc' })).ok).toBe(false);
    expect(validateDecision(decision({ request_id: 'req_01' })).ok).toBe(false);
    expect(validateDecision(decision({ request_id: 'apr_01\n' })).ok).toBe(false);
    const { request_id, ...rest } = decision();
    expect(validateDecision(rest).ok).toBe(false);
    expect(request_id).toBe('apr_01');
  });
});

describe('receipt sign and verify', () => {
  it('matches node HMAC-SHA256 over t and canonical JSON', async () => {
    const body = canonicalReceiptJson(receiptBody());
    const flipped = {
      evidence_sha256: HEX_B,
      inputs_sha256: HEX_A,
      occurred_at: '2026-12-15T22:06:00Z',
      outcome: 'done',
      action_kind: 'handoff',
      app: 'lsi',
      request_id: 'apr_01',
      id: 'rcpt_01',
      prev_receipt_id: 'rcpt_00',
    };
    expect(canonicalReceiptJson(flipped)).toBe(body);
    expect(body.includes('signature')).toBe(false);
    const expected = createHmac('sha256', SECRET).update(`${NOW}.${body}`).digest('hex');
    const signature = await signReceipt(SECRET, receiptBody(), NOW);
    expect(signature).toBe(`t=${NOW},v1=${expected}`);
    expect(await signReceipt(SECRET, { ...receiptBody(), signature: 't=1,v1=' + 'ab'.repeat(32) }, NOW)).toBe(signature);
    expect(await signReceipt(SECRET, flipped, NOW)).toBe(signature);
  });

  it('round-trips, and a field change or a different secret does not', async () => {
    const signature = await signReceipt(SECRET, receiptBody(), NOW);
    const signed = { ...receiptBody(), signature };
    expect(await verifyReceipt(SECRET, signed, 300, NOW)).toEqual({ ok: true, receipt: signed });

    const tampered = { ...signed, outcome: 'failed' };
    expect(await verifyReceipt(SECRET, tampered, 300, NOW)).toEqual({ ok: false, reason: 'signature_mismatch' });
    expect((await verifyReceipt('other-secret', signed, 300, NOW)).ok).toBe(false);

    const hex = signature.slice(signature.indexOf('v1=') + 3);
    const upper = { ...signed, signature: `t=${NOW},v1=${hex.toUpperCase()}` };
    expect((await verifyReceipt(SECRET, upper, 300, NOW)).ok).toBe(true);
  });

  it('enforces the timestamp window on both sides', async () => {
    const signature = await signReceipt(SECRET, receiptBody(), NOW);
    const signed = { ...receiptBody(), signature };
    expect((await verifyReceipt(SECRET, signed, 300, NOW + 300)).ok).toBe(true);
    expect(await verifyReceipt(SECRET, signed, 300, NOW + 301)).toEqual({ ok: false, reason: 'timestamp_out_of_tolerance' });
    expect(await verifyReceipt(SECRET, signed, 300, NOW - 301)).toEqual({ ok: false, reason: 'timestamp_out_of_tolerance' });
    expect((await verifyReceipt(SECRET, signed, 0, NOW)).ok).toBe(true);
    expect((await verifyReceipt(SECRET, signed, 0, NOW + 1)).ok).toBe(false);
  });

  it('rejects a receipt that does not match the schema', async () => {
    const signature = await signReceipt(SECRET, receiptBody(), NOW);
    const { id: _id, ...missingId } = { ...receiptBody(), signature };
    expect((await verifyReceipt(SECRET, missingId, 300, NOW)).reason).toContain('id: missing');
    const extra = { ...receiptBody(), signature, note: 'x' };
    expect((await verifyReceipt(SECRET, extra, 300, NOW)).reason).toContain('note: not in the contract');
    expect((await verifyReceipt('', { ...receiptBody(), signature }, 300, NOW)).reason).toBe('missing_secret');
    expect((await verifyReceipt(SECRET, { ...receiptBody(), signature }, -1, NOW)).reason).toBe('bad_tolerance');
    expect((await verifyReceipt(SECRET, { ...receiptBody(), signature, prev_receipt_id: 'apr_00' }, 300, NOW)).reason).toContain('prev_receipt_id');
    expect((await verifyReceipt(SECRET, { ...receiptBody(), signature, request_id: 'req_01' }, 300, NOW)).reason).toContain('request_id');
  });

  it('refuses to sign with an empty secret', async () => {
    await expect(signReceipt('', receiptBody(), NOW)).rejects.toThrow('secret is empty');
  });
});
