/**
 * Build a signed provenance-envelope.v1 for gateway calls.
 * The envelope HMAC uses the Suite gateway request secret. body_sha256 is the raw body.
 */
import { canonicalJson, sha256HexOf } from '../trust/receiptCrypto';
import { isAgentId, isHumanId, signContract } from './sign';

export type ProvenanceEnvelope = {
  version: '1.0.0';
  id: string;
  sender_app: 'suite';
  sender_id: string;
  origin: 'person' | 'agent';
  trust_tier: 'owner' | 'agent';
  authority_class: 'human_owner' | 'delegated_agent';
  carries_human_owner_authority: boolean;
  issued_at: string;
  expires_at: string;
  nonce: string;
  body_sha256: string;
  signature: string;
};

function iso(nowSec: number): string {
  return new Date(nowSec * 1000).toISOString();
}

function randomNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `n_${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `prv_${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export async function buildGatewayProvenance(opts: {
  secret: string;
  senderId: string;
  rawBody: string;
  nowSec: number;
}): Promise<ProvenanceEnvelope> {
  const human = isHumanId(opts.senderId);
  const senderId = human || isAgentId(opts.senderId) ? opts.senderId.trim() : 'agent_suite';
  const unsigned = {
    version: '1.0.0' as const,
    id: randomId(),
    sender_app: 'suite' as const,
    sender_id: senderId,
    origin: human ? 'person' as const : 'agent' as const,
    trust_tier: human ? 'owner' as const : 'agent' as const,
    authority_class: human ? 'human_owner' as const : 'delegated_agent' as const,
    carries_human_owner_authority: human,
    issued_at: iso(opts.nowSec),
    expires_at: iso(opts.nowSec + 300),
    nonce: randomNonce(),
    body_sha256: await sha256HexOf(opts.rawBody),
  };
  const signature = await signContract(opts.secret, unsigned, opts.nowSec);
  return { ...unsigned, signature };
}

export function encodeProvenanceHeader(envelope: ProvenanceEnvelope): string {
  return canonicalJson(envelope);
}

export type TenantBinding = {
  version: '1.0.0';
  app: 'suite';
  sender_id: string;
  tenant_id: string;
  issued_at: string;
  expires_at: string;
  signature: string;
};

export async function buildTenantBinding(opts: {
  secret: string;
  senderId: string;
  tenantId: string;
  nowSec: number;
}): Promise<TenantBinding> {
  const unsigned = {
    version: '1.0.0' as const,
    app: 'suite' as const,
    sender_id: opts.senderId.trim(),
    tenant_id: opts.tenantId.trim(),
    issued_at: iso(opts.nowSec),
    expires_at: iso(opts.nowSec + 300),
  };
  const signature = await signContract(opts.secret, unsigned, opts.nowSec);
  return { ...unsigned, signature };
}
