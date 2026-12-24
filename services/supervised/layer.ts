/**
 * Suite supervised actions: propose, preview, approve, apply, verify, lease, stop.
 * Staging and test only. Production never constructs this layer.
 */
import actionProposal from '../../docs/contracts/action-proposal.v1.json';
import actionReceipt from '../../docs/contracts/action-receipt.v1.json';
import authorityLease from '../../docs/contracts/authority-lease.v1.json';
import handoffAssignment from '../../docs/contracts/handoff-assignment.v1.json';
import provenanceEnvelope from '../../docs/contracts/provenance-envelope.v1.json';
import { validateApprovalRequest, type ApprovalRequest } from '../trust/approvalReceipt';
import { validateAgainst } from './schema';
import { isAgentId, isHumanId, sha256Of, signContract, verifyContract } from './sign';

export const ZERO_HASH = '0'.repeat(64);
export const DEFAULT_CANCEL_WINDOW_SEC = 30;
const SAFE_EFFECTS = new Set(['read', 'annotate']);
const WINDOW_EFFECTS = new Set(['send', 'publish']);
const SECRET_KEY = /^(secret|password|token|api[_-]?key|authorization|hmac|private[_-]?key)$/i;
const SEO_KINDS = new Set(['seo', 'aeo', 'geo']);

export type Fail = { ok: false; status: number; code: string; message: string };
export type Ok<T> = { ok: true } & T;

export type EffectClass =
  | 'read' | 'annotate' | 'write' | 'send' | 'spend' | 'publish' | 'delete' | 'permission' | 'production' | 'unknown';

export type SeoPayload = {
  kind: 'seo' | 'aeo' | 'geo';
  field: string;
  value: string;
};

export type DiffPreview = {
  field: string;
  before: string;
  after: string;
  kind: string;
};

type ProposalStatus = 'preview' | 'proposed' | 'awaiting_approval' | 'approved' | 'holding' | 'applied' | 'cancelled' | 'rejected';

export type StoredProposal = {
  proposal: Record<string, unknown>;
  payload: unknown;
  preview: DiffPreview | null;
  status: ProposalStatus;
  approval_request_id: string | null;
  decided_by: string | null;
  payload_sha256: string;
  epoch: number;
  expires_at: string;
  hold_until: number | null;
  used: boolean;
  gateway_proposal_id: string | null;
};

export type StoredLease = Record<string, unknown> & {
  lease_id: string;
  epoch: number;
  status: string;
  expires_at: string;
  grantor_id: string;
  job_id?: string;
};

export type StoredHandoff = {
  assignment: Record<string, unknown>;
  parent_id: string | null;
  lease_id: string;
  status: string;
};

export type ActionReceipt = Record<string, unknown> & {
  receipt_id: string;
  job_id: string;
  receipt_sha256: string;
  prev_receipt_sha256: string;
  verdict: string;
};

export type SupervisedState = {
  leases: Record<string, StoredLease>;
  proposals: Record<string, StoredProposal>;
  receipts: Record<string, ActionReceipt[]>;
  fields: Record<string, string>;
  handoffs: Record<string, StoredHandoff>;
  cards: Record<string, ApprovalRequest>;
  sends: Record<string, { locator: string; body: string }>;
  nonces: Record<string, true>;
};

export function emptyState(): SupervisedState {
  return { leases: {}, proposals: {}, receipts: {}, fields: {}, handoffs: {}, cards: {}, sends: {}, nonces: {} };
}

export type LayerClock = { now: () => number; id: (prefix: string) => string };

function fail(status: number, code: string, message: string): Fail {
  return { ok: false, status, code, message };
}

function iso(nowSec: number): string {
  return new Date(nowSec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function parseTime(value: string): number {
  return Math.floor(Date.parse(value) / 1000);
}

function needsApproval(effect: string): boolean {
  return !SAFE_EFFECTS.has(effect);
}

function walkSecrets(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(walkSecrets);
  if (value === null || typeof value !== 'object') return false;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY.test(key)) return true;
    if (walkSecrets(item)) return true;
  }
  return false;
}

function asSeoPayload(value: unknown): SeoPayload | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.kind !== 'string' || !SEO_KINDS.has(row.kind)) return null;
  if (typeof row.field !== 'string' || !row.field.trim() || row.field.length > 80) return null;
  if (typeof row.value !== 'string' || row.value.length > 2000) return null;
  return { kind: row.kind as SeoPayload['kind'], field: row.field.trim(), value: row.value };
}

function fieldKey(locator: string, field: string): string {
  return `${locator}::${field}`;
}

export function createSupervisedLayer(opts: {
  secret: string;
  clock: LayerClock;
  cancelWindowSec?: number;
  state: SupervisedState;
}) {
  const windowSec = opts.cancelWindowSec ?? DEFAULT_CANCEL_WINDOW_SEC;
  const state = opts.state;

  async function signed<T extends Record<string, unknown>>(body: T): Promise<T & { signature: string }> {
    const signature = await signContract(opts.secret, body, opts.clock.now());
    return { ...body, signature };
  }

  async function issueLease(input: {
    grantor_id: string;
    grantee_app: 'suite' | 'lsi' | 'browser';
    grantee_agent_id: string;
    scope: { targets: string[]; effect_classes: string[] };
    parent_lease_id?: string;
    ttlSec?: number;
  }): Promise<Ok<{ lease: StoredLease }> | Fail> {
    if (!isHumanId(input.grantor_id)) return fail(403, 'human_authority_required', 'Only a human can grant a lease.');
    if (!isAgentId(input.grantee_agent_id)) return fail(400, 'bad_grantee', 'The grantee must be an agent id.');
    if (walkSecrets(input)) return fail(400, 'secret_refused', 'Secret values are refused.');
    if (input.parent_lease_id) {
      const parent = state.leases[input.parent_lease_id];
      if (!parent) return fail(404, 'lease_missing', 'The parent lease was not found.');
      const parentScope = parent.scope as { targets: string[]; effect_classes: string[] };
      if (!input.scope.targets.every((item) => parentScope.targets.includes(item))) {
        return fail(409, 'lease_widen', 'A handed-on lease can only narrow.');
      }
      if (!input.scope.effect_classes.every((item) => parentScope.effect_classes.includes(item))) {
        return fail(409, 'lease_widen', 'A handed-on lease can only narrow.');
      }
    }
    const now = opts.clock.now();
    const lease_id = opts.clock.id('lea_');
    const job_id = opts.clock.id('job_');
    const unsigned = {
      version: '1.0.0',
      lease_id,
      ...(input.parent_lease_id ? { parent_lease_id: input.parent_lease_id } : {}),
      grantor_id: input.grantor_id.trim(),
      grantee: { app: input.grantee_app, agent_id: input.grantee_agent_id },
      scope: input.scope,
      max_supervision_loosening: 'none',
      job_id,
      issued_at: iso(now),
      expires_at: iso(now + (input.ttlSec ?? 3600)),
      epoch: 1,
      status: 'active',
    };
    const lease = await signed(unsigned) as StoredLease;
    const reason = validateAgainst(authorityLease, 'AuthorityLease', lease);
    if (reason) return fail(400, 'malformed_lease', reason);
    if (!(await verifyContract(opts.secret, lease))) return fail(500, 'sign_failed', 'The lease signature failed.');
    state.leases[lease_id] = lease;
    return { ok: true, lease };
  }

  function leaseGate(lease: StoredLease | undefined, epoch: number, now: number): Fail | null {
    if (!lease) return fail(404, 'lease_missing', 'The lease was not found.');
    if (lease.status === 'revoked') return fail(409, 'lease_revoked', 'This lease was revoked.');
    if (lease.status === 'stopped') return fail(409, 'lease_stopped', 'This lease was stopped.');
    if (lease.status === 'paused') return fail(409, 'lease_paused', 'This lease is paused.');
    if (lease.status === 'expired' || parseTime(lease.expires_at) <= now) {
      lease.status = 'expired';
      return fail(409, 'lease_expired', 'This lease has expired.');
    }
    if (lease.epoch !== epoch) return fail(409, 'epoch_mismatch', 'The lease epoch does not match.');
    if (lease.status !== 'active') return fail(409, 'lease_inactive', 'This lease is not active.');
    return null;
  }

  async function propose(input: {
    actor_id: string;
    provenance: unknown;
    target: { app: 'suite'; surface: 'record' | 'api' | 'web' | 'desktop'; locator: string };
    effect_class: string;
    mode: 'live' | 'dry_run' | 'guide';
    payload: unknown;
    lease_id: string;
    epoch: number;
    job_id: string;
    handoff_id?: string;
    evidence?: string[];
    supervision_level?: string;
  }): Promise<Ok<{ proposal: Record<string, unknown>; status: ProposalStatus; preview: DiffPreview | null; side_effects: number; card: ApprovalRequest | null }> | Fail> {
    if (!isAgentId(input.actor_id)) return fail(403, 'agent_required', 'Only an agent can propose an action.');
    if (walkSecrets(input.payload) || walkSecrets(input.provenance)) return fail(400, 'secret_refused', 'Secret values are refused.');
    const now = opts.clock.now();
    const lease = state.leases[input.lease_id];
    const blocked = leaseGate(lease, input.epoch, now);
    if (blocked) return blocked;
    const scope = lease!.scope as { targets: string[]; effect_classes: string[] };
    if (!scope.targets.includes(input.target.locator)) return fail(409, 'out_of_scope', 'The target is outside the lease.');
    const effect = (input.effect_class || 'unknown') as EffectClass;
    if (!scope.effect_classes.includes(effect) && effect !== 'unknown') {
      return fail(409, 'out_of_scope', 'The effect class is outside the lease.');
    }
    const provenanceReason = validateAgainst(provenanceEnvelope, 'ProvenanceEnvelope', input.provenance);
    if (provenanceReason) return fail(400, 'malformed_provenance', provenanceReason);
    if (!(await verifyContract(opts.secret, input.provenance))) return fail(403, 'provenance_unverified', 'The provenance envelope did not verify.');
    const envelope = input.provenance as { origin: string; carries_human_owner_authority: boolean; sender_id: string; nonce: string };
    if (envelope.carries_human_owner_authority) {
      return fail(403, 'human_authority_required', 'A proposal cannot carry human owner authority.');
    }
    if (!state.nonces) state.nonces = {};
    if (state.nonces[envelope.nonce]) {
      return fail(409, 'provenance_replayed', 'This provenance nonce was already used.');
    }
    state.nonces[envelope.nonce] = true;
    const payload_sha256 = await sha256Of(input.payload);
    const evidence_sha256 = input.evidence && input.evidence.length > 0 ? input.evidence : [payload_sha256];
    const proposal_id = opts.clock.id('prp_');
    const unsigned = {
      version: '1.0.0',
      proposal_id,
      idempotency_key: opts.clock.id('idem_'),
      job_id: input.job_id,
      ...(input.handoff_id ? { handoff_id: input.handoff_id } : {}),
      actor: { app: 'suite', agent_id: input.actor_id, provenance: input.provenance },
      target: input.target,
      effect_class: effect,
      supervision_level: input.supervision_level ?? 'ask',
      mode: input.mode,
      payload_sha256,
      evidence_sha256,
      lease_id: input.lease_id,
      epoch: input.epoch,
      expires_at: iso(now + 1800),
    };
    const proposal = await signed(unsigned);
    const reason = validateAgainst(actionProposal, 'ActionProposal', proposal);
    if (reason) return fail(400, 'malformed_proposal', reason);

    const seo = asSeoPayload(input.payload);
    const before = seo ? (state.fields[fieldKey(input.target.locator, seo.field)] ?? '') : '';
    const preview: DiffPreview | null = seo
      ? { field: seo.field, before, after: seo.value, kind: seo.kind }
      : { field: input.target.locator, before: '', after: JSON.stringify(input.payload), kind: effect };

    if (input.mode === 'dry_run' || input.mode === 'guide') {
      state.proposals[proposal_id] = {
        proposal, payload: input.payload, preview, status: 'preview', approval_request_id: null,
        decided_by: null, payload_sha256, epoch: input.epoch, expires_at: unsigned.expires_at, hold_until: null, used: false, gateway_proposal_id: null,
      };
      return { ok: true, proposal, status: 'preview', preview, side_effects: 0, card: null };
    }

    if (!needsApproval(effect)) {
      state.proposals[proposal_id] = {
        proposal, payload: input.payload, preview, status: 'proposed', approval_request_id: null,
        decided_by: null, payload_sha256, epoch: input.epoch, expires_at: unsigned.expires_at, hold_until: null, used: false, gateway_proposal_id: null,
      };
      return { ok: true, proposal, status: 'proposed', preview, side_effects: 0, card: null };
    }

    const approval_request_id = `apr_${proposal_id.slice(4)}`;
    const card: ApprovalRequest = {
      id: approval_request_id,
      app: 'suite',
      action_kind: effect === 'send' || effect === 'publish' || effect === 'delete' || effect === 'spend' ? effect : 'other',
      title: `Approve ${effect} on ${seo?.field ?? input.target.locator}`.slice(0, 120),
      summary: preview ? `${preview.field}: ${preview.before || '(empty)'} -> ${preview.after}` : 'A person has to decide.',
      evidence: [{ source_url: 'https://staging.luminarasuite.com/app', excerpt: preview ? `${preview.before} -> ${preview.after}`.slice(0, 500) : 'preview' }],
      risk: effect === 'write' ? 'medium' : 'high',
      requested_by: input.actor_id,
      created_at: iso(now),
      expires_at: unsigned.expires_at,
    };
    const cardCheck = validateApprovalRequest(card);
    if (!cardCheck.ok) return fail(500, 'malformed_approval', cardCheck.reason);
    const withApproval = await signed({ ...unsigned, approval_request_id });
    state.cards[approval_request_id] = card;
    state.proposals[proposal_id] = {
      proposal: withApproval, payload: input.payload, preview, status: 'awaiting_approval', approval_request_id,
      decided_by: null, payload_sha256, epoch: input.epoch, expires_at: unsigned.expires_at, hold_until: null, used: false, gateway_proposal_id: null,
    };
    return { ok: true, proposal: withApproval, status: 'awaiting_approval', preview, side_effects: 0, card };
  }

  async function decide(input: {
    proposal_id: string;
    decision: 'approve' | 'reject';
    decided_by_user_id: string;
    payload_sha256: string;
    epoch: number;
  }): Promise<Ok<{ status: ProposalStatus; hold_until: number | null }> | Fail> {
    if (!isHumanId(input.decided_by_user_id)) {
      return fail(403, 'human_authority_required', 'Only a signed human owner can approve.');
    }
    const stored = state.proposals[input.proposal_id];
    if (!stored) return fail(404, 'proposal_missing', 'The proposal was not found.');
    const now = opts.clock.now();
    if (parseTime(stored.expires_at) <= now) return fail(409, 'proposal_expired', 'This proposal has expired.');
    const lease = state.leases[String(stored.proposal.lease_id)];
    const blocked = leaseGate(lease, stored.epoch, now);
    if (blocked) return blocked;
    if (stored.status !== 'awaiting_approval') return fail(409, 'not_awaiting', 'This proposal is not waiting for a decision.');
    if (stored.used) return fail(409, 'approval_used', 'This approval was already used.');
    if (input.payload_sha256 !== stored.payload_sha256) {
      return fail(409, 'payload_changed', 'The payload changed after approval.');
    }
    if (input.epoch !== stored.epoch) return fail(409, 'epoch_mismatch', 'The lease epoch does not match.');
    stored.used = true;
    stored.decided_by = input.decided_by_user_id.trim();
    if (input.decision === 'reject') {
      stored.status = 'rejected';
      return { ok: true, status: 'rejected', hold_until: null };
    }
    const effect = String(stored.proposal.effect_class);
    if (WINDOW_EFFECTS.has(effect)) {
      stored.status = 'holding';
      stored.hold_until = now + windowSec;
      return { ok: true, status: 'holding', hold_until: stored.hold_until };
    }
    stored.status = 'approved';
    return { ok: true, status: 'approved', hold_until: null };
  }

  async function apply(input: { proposal_id: string; payload: unknown }): Promise<Ok<{ status: ProposalStatus; preview: DiffPreview | null }> | Fail> {
    const stored = state.proposals[input.proposal_id];
    if (!stored) return fail(404, 'proposal_missing', 'The proposal was not found.');
    const now = opts.clock.now();
    const lease = state.leases[String(stored.proposal.lease_id)];
    const blocked = leaseGate(lease, stored.epoch, now);
    if (blocked) return blocked;
    if (stored.status === 'preview') return fail(409, 'dry_run', 'A dry-run preview has zero side effects.');
    const payload_sha256 = await sha256Of(input.payload);
    if (payload_sha256 !== stored.payload_sha256) {
      return fail(409, 'payload_changed', 'The payload changed after approval.');
    }
    if (needsApproval(String(stored.proposal.effect_class))) {
      if (stored.status === 'holding') {
        if (stored.hold_until !== null && now < stored.hold_until) {
          return fail(409, 'cancel_window', 'The cancel window is still open.');
        }
        stored.status = 'approved';
      }
      if (stored.status !== 'approved') return fail(409, 'approval_required', 'A person has to approve this first.');
    } else if (stored.status !== 'proposed' && stored.status !== 'approved') {
      return fail(409, 'not_ready', 'This proposal cannot be applied.');
    }
    const locator = String((stored.proposal.target as { locator: string }).locator);
    const seo = asSeoPayload(input.payload);
    if (seo) {
      state.fields[fieldKey(locator, seo.field)] = seo.value;
    } else if (WINDOW_EFFECTS.has(String(stored.proposal.effect_class))) {
      state.sends[input.proposal_id] = { locator, body: JSON.stringify(input.payload) };
    }
    stored.status = 'applied';
    stored.payload = input.payload;
    return { ok: true, status: 'applied', preview: stored.preview };
  }

  async function cancel(input: { proposal_id: string; actor_id: string }): Promise<Ok<{ status: ProposalStatus }> | Fail> {
    if (!isHumanId(input.actor_id)) return fail(403, 'human_authority_required', 'Only a person can cancel.');
    const stored = state.proposals[input.proposal_id];
    if (!stored) return fail(404, 'proposal_missing', 'The proposal was not found.');
    if (stored.status !== 'holding' && stored.status !== 'awaiting_approval' && stored.status !== 'approved') {
      return fail(409, 'not_cancellable', 'This proposal cannot be cancelled.');
    }
    stored.status = 'cancelled';
    return { ok: true, status: 'cancelled' };
  }

  async function verify(input: {
    proposal_id: string;
    checker_id: string;
  }): Promise<Ok<{ receipt: ActionReceipt }> | Fail> {
    const stored = state.proposals[input.proposal_id];
    if (!stored) return fail(404, 'proposal_missing', 'The proposal was not found.');
    if (stored.status !== 'applied') return fail(409, 'not_applied', 'Verify runs after apply.');
    const actor = (stored.proposal.actor as { agent_id: string }).agent_id;
    if (!input.checker_id || input.checker_id === actor) {
      return fail(409, 'checker_is_actor', 'The checker must not be the actor.');
    }
    const locator = String((stored.proposal.target as { locator: string }).locator);
    const seo = asSeoPayload(stored.payload);
    const before = stored.preview?.before ?? '';
    const afterLive = seo ? (state.fields[fieldKey(locator, seo.field)] ?? '') : (state.sends[input.proposal_id]?.body ?? '');
    const expected = seo ? seo.value : JSON.stringify(stored.payload);
    const before_hash = await sha256Of(before);
    const after_hash = await sha256Of(afterLive);
    const verdict = afterLive === expected ? 'verified' : 'mismatch';
    const job_id = String(stored.proposal.job_id);
    const chain = state.receipts[job_id] ?? [];
    const prev = chain.length === 0 ? ZERO_HASH : chain[chain.length - 1]!.receipt_sha256;
    const unsigned = {
      version: '1.0.0',
      receipt_id: opts.clock.id('arc_'),
      proposal_id: input.proposal_id,
      lease_id: String(stored.proposal.lease_id),
      epoch: stored.epoch,
      job_id,
      ...(stored.approval_request_id ? { approval_receipt_id: stored.approval_request_id } : {}),
      before_hash,
      after_hash,
      verifier: { app: 'suite', checker_id: input.checker_id },
      verdict,
      prev_receipt_sha256: prev,
      occurred_at: iso(opts.clock.now()),
    };
    const receipt_sha256 = await sha256Of(unsigned);
    const receipt = await signed({ ...unsigned, receipt_sha256 }) as ActionReceipt;
    const reason = validateAgainst(actionReceipt, 'ActionReceipt', receipt);
    if (reason) return fail(500, 'malformed_receipt', reason);
    chain.push(receipt);
    state.receipts[job_id] = chain;
    return { ok: true, receipt };
  }

  async function readReceipts(job_id: string): Promise<Ok<{ receipts: ActionReceipt[] }> | Fail> {
    const chain = state.receipts[job_id] ?? [];
    let prev = ZERO_HASH;
    for (const receipt of chain) {
      if (!(await verifyContract(opts.secret, receipt))) {
        return fail(409, 'tampered_chain', 'The action receipt chain failed verification.');
      }
      const { signature: _sig, receipt_sha256, ...rest } = receipt;
      const expected = await sha256Of(rest);
      if (receipt_sha256 !== expected || receipt.prev_receipt_sha256 !== prev) {
        return fail(409, 'tampered_chain', 'The action receipt chain failed verification.');
      }
      prev = receipt_sha256;
    }
    return { ok: true, receipts: chain };
  }

  async function bumpLease(lease_id: string, actor_id: string, status: 'revoked' | 'stopped' | 'paused'): Promise<Ok<{ lease: StoredLease }> | Fail> {
    if (!isHumanId(actor_id)) return fail(403, 'human_authority_required', 'Only a person can change a lease.');
    const lease = state.leases[lease_id];
    if (!lease) return fail(404, 'lease_missing', 'The lease was not found.');
    lease.status = status;
    if (status === 'revoked' || status === 'stopped') lease.epoch = lease.epoch + 1;
    const { signature: _s, ...unsigned } = lease;
    const next = await signed(unsigned) as StoredLease;
    state.leases[lease_id] = next;
    if (status === 'stopped' || status === 'revoked') {
      cancelPending(lease_id);
      cascadeHandoffs(lease_id);
    }
    return { ok: true, lease: next };
  }

  function cancelPending(lease_id: string): void {
    for (const stored of Object.values(state.proposals)) {
      if (String(stored.proposal.lease_id) !== lease_id) continue;
      if (stored.status === 'awaiting_approval' || stored.status === 'approved' || stored.status === 'holding' || stored.status === 'preview' || stored.status === 'proposed') {
        stored.status = 'cancelled';
      }
    }
  }

  function cascadeHandoffs(lease_id: string): void {
    const ids = Object.values(state.handoffs).filter((row) => row.lease_id === lease_id).map((row) => String(row.assignment.id));
    const queue = [...ids];
    while (queue.length) {
      const id = queue.pop()!;
      const row = state.handoffs[id];
      if (!row) continue;
      row.status = 'cancelled';
      row.assignment.status = 'cancelled';
      for (const child of Object.values(state.handoffs)) {
        if (child.parent_id === id && child.status !== 'cancelled') queue.push(String(child.assignment.id));
      }
    }
  }

  async function offerHandoff(input: {
    from_agent_id: string;
    to_agent_id: string;
    to_app: 'suite' | 'lsi' | 'browser';
    job: string;
    payload: unknown;
    lease_id: string;
    parent_id?: string;
  }): Promise<Ok<{ assignment: Record<string, unknown> }> | Fail> {
    if (!isAgentId(input.from_agent_id) || !isAgentId(input.to_agent_id)) {
      return fail(400, 'bad_agent', 'Handoff agents must use agent_ or bot_ ids.');
    }
    const lease = state.leases[input.lease_id];
    const blocked = leaseGate(lease, lease?.epoch ?? 0, opts.clock.now());
    if (blocked) return blocked;
    const now = opts.clock.now();
    const id = opts.clock.id('hnd_');
    const payload_sha256 = await sha256Of(input.payload);
    const eventUnsigned = {
      seq: 1,
      kind: 'offered',
      at: iso(now),
      actor_id: input.from_agent_id,
      prev_event_sha256: ZERO_HASH,
    };
    const event_sha256 = await sha256Of(eventUnsigned);
    const event = await signed({ ...eventUnsigned, event_sha256 });
    const unsigned = {
      version: '1.0.0',
      id,
      ...(input.parent_id ? { parent_id: input.parent_id } : {}),
      from_app: 'suite',
      to_app: input.to_app,
      from_agent_id: input.from_agent_id,
      to_agent_id: input.to_agent_id,
      job: input.job,
      payload_sha256,
      deadline_at: iso(now + 1800),
      approval_required: true,
      status: 'offered',
      created_at: iso(now),
      updated_at: iso(now),
      history: [event],
    };
    const assignment = await signed(unsigned);
    const reason = validateAgainst(handoffAssignment, 'HandoffAssignment', assignment);
    if (reason) return fail(400, 'malformed_handoff', reason);
    state.handoffs[id] = { assignment, parent_id: input.parent_id ?? null, lease_id: input.lease_id, status: 'offered' };
    return { ok: true, assignment };
  }

  async function stop(input: { actor_id: string; lease_id: string; handoff_id?: string }): Promise<Ok<{ lease: StoredLease; cancelled_handoffs: string[]; cancelled_proposals: string[] }> | Fail> {
    const bumped = await bumpLease(input.lease_id, input.actor_id, 'stopped');
    if (!bumped.ok) return bumped;
    if (input.handoff_id && state.handoffs[input.handoff_id]) {
      state.handoffs[input.handoff_id]!.status = 'cancelled';
      state.handoffs[input.handoff_id]!.assignment.status = 'cancelled';
      cascadeHandoffs(input.lease_id);
    }
    const cancelled_handoffs = Object.values(state.handoffs).filter((row) => row.lease_id === input.lease_id && row.status === 'cancelled').map((row) => String(row.assignment.id));
    const cancelled_proposals = Object.values(state.proposals).filter((row) => String(row.proposal.lease_id) === input.lease_id && row.status === 'cancelled').map((row) => String(row.proposal.proposal_id));
    return { ok: true, lease: bumped.lease, cancelled_handoffs, cancelled_proposals };
  }

  function readField(locator: string, field: string): string {
    return state.fields[fieldKey(locator, field)] ?? '';
  }

  function seedField(locator: string, field: string, value: string): void {
    state.fields[fieldKey(locator, field)] = value;
  }

  function rememberLease(lease: StoredLease): Fail | null {
    const reason = validateAgainst(authorityLease, 'AuthorityLease', lease);
    if (reason) return fail(400, 'malformed_lease', reason);
    state.leases[lease.lease_id] = lease;
    return null;
  }

  function rememberGatewayProposal(proposal_id: string, gateway_proposal_id: string): void {
    const stored = state.proposals[proposal_id];
    if (stored) stored.gateway_proposal_id = gateway_proposal_id;
  }

  function gatewayProposalId(proposal_id: string): string {
    return state.proposals[proposal_id]?.gateway_proposal_id || proposal_id;
  }

  function granteeAgentId(lease_id: string): string {
    const lease = state.leases[lease_id];
    const grantee = lease && typeof lease.grantee === 'object' && lease.grantee
      ? lease.grantee as { agent_id?: string }
      : null;
    return grantee?.agent_id || 'agent_suite_1';
  }

  function cardFor(proposal_id: string): { card: ApprovalRequest; preview: DiffPreview | null; proposal: Record<string, unknown>; status: ProposalStatus; hold_until: number | null } | null {
    const stored = state.proposals[proposal_id];
    if (!stored || !stored.approval_request_id) return null;
    const card = state.cards[stored.approval_request_id];
    if (!card) return null;
    return { card, preview: stored.preview, proposal: stored.proposal, status: stored.status, hold_until: stored.hold_until };
  }

  return {
    state,
    issueLease,
    propose,
    decide,
    apply,
    cancel,
    verify,
    readReceipts,
    revoke: (lease_id: string, actor_id: string) => bumpLease(lease_id, actor_id, 'revoked'),
    pause: (lease_id: string, actor_id: string) => bumpLease(lease_id, actor_id, 'paused'),
    stop,
    offerHandoff,
    readField,
    seedField,
    rememberLease,
    rememberGatewayProposal,
    gatewayProposalId,
    granteeAgentId,
    cardFor,
    cancelWindowSec: windowSec,
  };
}

export type SupervisedLayer = ReturnType<typeof createSupervisedLayer>;
