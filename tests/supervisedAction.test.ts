import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, beforeEach } from 'vitest';
import { SupervisedApprovalCard } from '../components/supervised/SupervisedApprovalCard';
import { createGatewayClient } from '../services/gateway/toolGatewayClient';
import { canonicalJson } from '../services/trust/receiptCrypto';
import { parseJsonc } from '../scripts/lib/jsonc.mjs';
import { handleSupervisedActionRoute, resetSupervisedMemory } from '../worker/supervisedActionRoute';
import type { Env } from '../worker/env';

const SECRET = 'suite-supervised-test-secret';
const HMAC = 'suite-supervised-hmac-secret';
const NOW = 1_700_000_000;
const ORIGIN = 'https://luminara-gateway-staging.fake.workers.dev';

const HASHES = {
  'action-proposal.v1.json': '988a239b40a4e1337d7f19b17ea6eca6f6340880212621e6647ed5e7091b54ff',
  'authority-lease.v1.json': '127a668b14de23e64cea25889ac3a82ed15c80f678cdde8b4c0bd493006efcd1',
  'action-receipt.v1.json': 'be3e47787a306e035d4829521fc79b1b9e7ea6052d3a9c5b7416284c99cc6ab7',
  'approval-receipt.v1.json': 'f72fcd970a9c3d7f9fc456d399297dc8c5f91a5ce2b548db66df3d2acc40f390',
  'provenance-envelope.v1.json': '29b181d0901aa355928620ec3e33e5cf20bdb5e853f64b8b91d92ff762bd9b7f',
  'handoff-assignment.v1.json': '4fb32f9c111b71d8dc2524a63f7e362319ef563a8d6be0cda6142b4a01a5e96c',
} as const;

function signature(secret: string, value: object, unix = NOW): string {
  const fields: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'signature') continue;
    fields[key] = item;
  }
  const hex = createHmac('sha256', secret).update(`${unix}.${canonicalJson(fields)}`).digest('hex');
  return `t=${unix},v1=${hex}`;
}

function ids() {
  let n = 0;
  return (prefix: string) => {
    n += 1;
    return `${prefix}${n.toString(16).padStart(32, '0')}`;
  };
}

function env(overrides: Partial<Env> = {}): Env {
  const store = new Map<string, string>();
  return {
    ENVIRONMENT: 'test',
    SUPERVISED_ACTION_ENABLED: 'true',
    SUPERVISED_CANCEL_WINDOW_SEC: '30',
    TOOL_GATEWAY_ENABLED: 'false',
    TOOL_GATEWAY_URL: ORIGIN,
    LUMINARA_GATEWAY_HMAC_SUITE: HMAC,
    LUMINARA_GATEWAY_SIGNING_SECRET: SECRET,
    LUMINARA_KV: {
      put: async (key: string, value: string) => { store.set(key, value); },
      get: async (key: string) => store.get(key) ?? null,
    },
    ...overrides,
  } as unknown as Env;
}

function identifyAs(id: string) {
  return async () => ({ user: { id, source: 'firebase' as const, accountId: 'acct_1' } });
}

async function call(
  envValue: Env,
  actor: string,
  method: string,
  pathName: string,
  body?: unknown,
  now = NOW,
  id = ids(),
  fetchImpl?: typeof fetch,
) {
  const request = new Request(`https://staging.luminarasuite.com/api${pathName}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = await handleSupervisedActionRoute(request, envValue, pathName, {
    identify: identifyAs(actor),
    now: () => now,
    id,
    fetchImpl,
  });
  const json = await response!.json() as Record<string, unknown>;
  return { status: response!.status, json };
}

let nonceSeq = 0;
async function provenance(sender = 'agent_suite_1', nonce?: string) {
  nonceSeq += 1;
  const unsigned = {
    version: '1.0.0',
    id: `prv_suite_${nonceSeq}`,
    sender_app: 'suite',
    sender_id: sender,
    origin: 'agent',
    trust_tier: 'agent',
    authority_class: 'delegated_agent',
    carries_human_owner_authority: false,
    issued_at: '2023-11-14T22:13:20Z',
    expires_at: '2023-11-15T22:13:20Z',
    nonce: nonce ?? `nonce_suite_${nonceSeq}`,
    body_sha256: 'a'.repeat(64),
  };
  return { ...unsigned, signature: signature(SECRET, unsigned) };
}

function gatewayLease() {
  const unsigned = {
    version: '1.0.0',
    lease_id: 'lea_gateway_shared_1',
    grantor_id: 'user_owner',
    grantee: { app: 'suite', agent_id: 'agent_suite_1' },
    scope: { targets: ['suite:seo:lst_1'], effect_classes: ['read', 'write'] },
    max_supervision_loosening: 'none',
    job_id: 'job_gateway_shared_1',
    issued_at: '2023-11-14T22:13:20Z',
    expires_at: '2023-11-14T23:13:20Z',
    epoch: 1,
    status: 'active',
  };
  return { ...unsigned, signature: signature(SECRET, unsigned) };
}

async function fakeBrowser(url: string, init: RequestInit, opts: { fail?: boolean } = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const raw = typeof init.body === 'string' ? init.body : '';
  const header = headers.get('X-Luminara-Provenance');
  if (!header) {
    return new Response(JSON.stringify({ error: { code: 'provenance_required', message: 'A signed provenance envelope is required.' } }), { status: 401, headers: { 'content-type': 'application/json' } });
  }
  const envelope = JSON.parse(header) as { signature: string; body_sha256: string; sender_app: string; sender_id: string };
  const fields: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(envelope)) {
    if (key === 'signature') continue;
    fields[key] = item;
  }
  const expected = signature(HMAC, fields);
  const bodyHash = createHash('sha256').update(raw).digest('hex');
  if (envelope.signature !== expected || envelope.body_sha256 !== bodyHash || envelope.sender_app !== 'suite') {
    return new Response(JSON.stringify({ error: { code: 'provenance_rejected', message: 'The provenance envelope was rejected.' } }), { status: 401, headers: { 'content-type': 'application/json' } });
  }
  if (opts.fail) {
    return new Response(JSON.stringify({ error: { code: 'gateway_error', message: 'The gateway refused the call.' } }), { status: 502, headers: { 'content-type': 'application/json' } });
  }
  const parsed = new URL(url);
  const pathName = parsed.pathname;
  const posted = raw ? JSON.parse(raw) as { tenant_id?: unknown } : {};
  const bodyTenant = typeof posted.tenant_id === 'string' ? posted.tenant_id : '';
  if (init.method === 'POST' && !bodyTenant) {
    const code = pathName === '/gw/v1/leases' ? 'invalid_lease' : 'invalid_caller';
    return new Response(JSON.stringify({ error: { code, message: 'tenant_id is required.' } }), { status: 400, headers: { 'content-type': 'application/json' } });
  }
  if (pathName === '/gw/v1/leases' && init.method === 'POST') {
    const bindingHeader = headers.get('X-Luminara-Tenant-Binding');
    if (!bindingHeader) {
      return new Response(JSON.stringify({ error: { code: 'tenant_binding_required', message: 'A signed app tenant binding is required to issue a lease.' } }), { status: 403, headers: { 'content-type': 'application/json' } });
    }
    const binding = JSON.parse(bindingHeader) as { app?: string; sender_id?: string; tenant_id?: string; signature?: string };
    const fields: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(binding)) {
      if (key === 'signature') continue;
      fields[key] = item;
    }
    if (binding.app !== 'suite' || binding.sender_id !== envelope.sender_id || binding.tenant_id !== bodyTenant || binding.signature !== signature(HMAC, fields)) {
      return new Response(JSON.stringify({ error: { code: 'tenant_binding_rejected', message: 'The tenant binding was rejected.' } }), { status: 403, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ lease: gatewayLease(), tenant_id: bodyTenant }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (pathName.startsWith('/gw/v1/leases/') && init.method === 'GET') {
    return new Response(JSON.stringify({ lease: gatewayLease(), tenant_id: 'acct_1' }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (pathName === '/gw/v1/proposals' && init.method === 'POST') {
    return new Response(JSON.stringify({
      proposal: { proposal_id: 'prp_gateway_shared_1', lease_id: 'lea_gateway_shared_1', epoch: 1 },
      status: 'preview',
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('supervised contracts', () => {
  it('pins every copied contract byte for byte', () => {
    for (const [name, hash] of Object.entries(HASHES)) {
      const file = path.resolve(__dirname, '../docs/contracts', name);
      const bytes = readFileSync(file);
      expect(createHash('sha256').update(bytes).digest('hex'), name).toBe(hash);
      expect(bytes.toString('utf8').includes('\u2014'), name).toBe(false);
      expect(bytes.toString('utf8').includes('\u2013'), name).toBe(false);
    }
  });

  it('turns the supervised flag on in staging only', () => {
    const wrangler = parseJsonc(readFileSync(path.resolve(__dirname, '../wrangler.jsonc'), 'utf8')) as {
      vars: Record<string, string>;
      env: { production: { vars: Record<string, string> }; staging: { vars: Record<string, string> } };
    };
    expect(wrangler.vars.SUPERVISED_ACTION_ENABLED).toBe('false');
    expect(wrangler.env.production.vars.SUPERVISED_ACTION_ENABLED).toBe('false');
    expect(wrangler.env.staging.vars.SUPERVISED_ACTION_ENABLED).toBe('true');
    expect(wrangler.vars.SUPERVISED_CANCEL_WINDOW_SEC).toBe('30');
    expect(wrangler.env.production.vars.SUPERVISED_CANCEL_WINDOW_SEC).toBe('30');
    expect(wrangler.env.staging.vars.SUPERVISED_CANCEL_WINDOW_SEC).toBe('30');
  });
});

describe('supervised action routes', () => {
  beforeEach(() => resetSupervisedMemory());

  it('returns 404 while the flag is off, and in production even if the flag is on', async () => {
    const off = await handleSupervisedActionRoute(
      new Request('https://staging.luminarasuite.com/api/supervised/leases'),
      env({ SUPERVISED_ACTION_ENABLED: 'false' }),
      '/supervised/leases',
      { identify: identifyAs('user_owner') },
    );
    expect(off?.status).toBe(404);
    const prod = await handleSupervisedActionRoute(
      new Request('https://www.luminarasuite.com/api/supervised/leases'),
      env({ ENVIRONMENT: 'production', SUPERVISED_ACTION_ENABLED: 'true' }),
      '/supervised/leases',
      { identify: identifyAs('user_owner') },
    );
    expect(prod?.status).toBe(404);
  });

  it('previews a SEO edit, waits for a person, applies, and writes a receipt', async () => {
    const runtime = env();
    const nextId = ids();
    const seeded = await call(runtime, 'user_owner', 'POST', '/supervised/fields', {
      locator: 'suite:seo:lst_1', field: 'meta_title', value: 'Old title',
    }, NOW, nextId);
    expect(seeded.status).toBe(200);

    const leased = await call(runtime, 'user_owner', 'POST', '/supervised/leases', {
      grantee_app: 'suite',
      grantee_agent_id: 'agent_suite_1',
      scope: { targets: ['suite:seo:lst_1'], effect_classes: ['read', 'write', 'send', 'publish'] },
    }, NOW, nextId);
    expect(leased.status).toBe(200);
    const lease = leased.json.lease as { lease_id: string; epoch: number; job_id: string };
    expect(lease.epoch).toBe(1);

    const envelope = await provenance();
    const preview = await call(runtime, 'agent_suite_1', 'POST', '/supervised/proposals', {
      actor_id: 'agent_suite_1',
      provenance: envelope,
      target: { app: 'suite', surface: 'record', locator: 'suite:seo:lst_1' },
      effect_class: 'write',
      mode: 'dry_run',
      payload: { kind: 'seo', field: 'meta_title', value: 'Harbour flat for sale' },
      lease_id: lease.lease_id,
      epoch: 1,
      job_id: lease.job_id,
    }, NOW, nextId);
    expect(preview.status).toBe(200);
    expect(preview.json.status).toBe('preview');
    expect(preview.json.side_effects).toBe(0);
    expect(preview.json.preview).toEqual({
      field: 'meta_title', before: 'Old title', after: 'Harbour flat for sale', kind: 'seo',
    });
    const stillOld = await call(runtime, 'user_owner', 'GET', '/supervised/fields?locator=suite:seo:lst_1&field=meta_title', undefined, NOW, nextId);
    expect(stillOld.json.value).toBe('Old title');

    const live = await call(runtime, 'agent_suite_1', 'POST', '/supervised/proposals', {
      actor_id: 'agent_suite_1',
      provenance: await provenance(),
      target: { app: 'suite', surface: 'record', locator: 'suite:seo:lst_1' },
      effect_class: 'write',
      mode: 'live',
      payload: { kind: 'seo', field: 'meta_title', value: 'Harbour flat for sale' },
      lease_id: lease.lease_id,
      epoch: 1,
      job_id: lease.job_id,
    }, NOW, nextId);
    expect(live.status).toBe(202);
    expect(live.json.status).toBe('awaiting_approval');
    const proposal = live.json.proposal as { proposal_id: string; payload_sha256: string; epoch: number };

    const agentDecide = await call(runtime, 'agent_suite_1', 'POST', `/supervised/proposals/${proposal.proposal_id}/approve`, {
      decision: 'approve', payload_sha256: proposal.payload_sha256, epoch: 1,
    }, NOW, nextId);
    expect(agentDecide.status).toBe(403);
    expect(agentDecide.json).toMatchObject({ error: { code: 'human_authority_required' } });

    const approved = await call(runtime, 'user_owner', 'POST', `/supervised/proposals/${proposal.proposal_id}/approve`, {
      decision: 'approve', payload_sha256: proposal.payload_sha256, epoch: 1,
    }, NOW, nextId);
    expect(approved.status).toBe(200);
    expect(approved.json.status).toBe('approved');

    const changed = await call(runtime, 'user_owner', 'POST', `/supervised/proposals/${proposal.proposal_id}/apply`, {
      payload: { kind: 'seo', field: 'meta_title', value: 'Changed after approval' },
    }, NOW, nextId);
    expect(changed.status).toBe(409);
    expect(changed.json).toMatchObject({ error: { code: 'payload_changed' } });

    const applied = await call(runtime, 'user_owner', 'POST', `/supervised/proposals/${proposal.proposal_id}/apply`, {
      payload: { kind: 'seo', field: 'meta_title', value: 'Harbour flat for sale' },
    }, NOW, nextId);
    expect(applied.status).toBe(200);
    const written = await call(runtime, 'user_owner', 'GET', '/supervised/fields?locator=suite:seo:lst_1&field=meta_title', undefined, NOW, nextId);
    expect(written.json.value).toBe('Harbour flat for sale');

    const verified = await call(runtime, 'user_owner', 'POST', `/supervised/proposals/${proposal.proposal_id}/verify`, {
      checker_id: 'agent_suite_checker',
    }, NOW, nextId);
    expect(verified.status).toBe(200);
    const receipt = verified.json.receipt as { verdict: string; verifier: { checker_id: string }; prev_receipt_sha256: string };
    expect(receipt.verdict).toBe('verified');
    expect(receipt.verifier.checker_id).toBe('agent_suite_checker');
    expect(receipt.prev_receipt_sha256).toBe('0'.repeat(64));

    const chain = await call(runtime, 'user_owner', 'GET', `/supervised/jobs/${lease.job_id}/receipts`, undefined, NOW, nextId);
    expect(chain.status).toBe(200);
    expect((chain.json.receipts as unknown[]).length).toBe(1);
  });

  it('refuses an agent approver, a changed payload, a revoked lease, an expired lease, a tampered chain, and cancels pending work on stop', async () => {
    const runtime = env();
    const nextId = ids();
    await call(runtime, 'user_owner', 'POST', '/supervised/fields', {
      locator: 'suite:aeo:lst_1', field: 'answer', value: 'Old answer',
    }, NOW, nextId);
    const leased = await call(runtime, 'user_owner', 'POST', '/supervised/leases', {
      grantee_agent_id: 'agent_suite_1',
      scope: { targets: ['suite:aeo:lst_1', 'suite:geo:lst_1'], effect_classes: ['write', 'send'] },
    }, NOW, nextId);
    const lease = leased.json.lease as { lease_id: string; job_id: string };
    const envelope = await provenance();

    const live = await call(runtime, 'agent_suite_1', 'POST', '/supervised/proposals', {
      actor_id: 'agent_suite_1',
      provenance: envelope,
      target: { app: 'suite', surface: 'record', locator: 'suite:aeo:lst_1' },
      effect_class: 'write',
      mode: 'live',
      payload: { kind: 'aeo', field: 'answer', value: 'Harbour flats answer queries about the listing.' },
      lease_id: lease.lease_id,
      epoch: 1,
      job_id: lease.job_id,
    }, NOW, nextId);
    const proposal = live.json.proposal as { proposal_id: string; payload_sha256: string };

    const bot = await call(runtime, 'bot_ops', 'POST', `/supervised/proposals/${proposal.proposal_id}/approve`, {
      decision: 'approve', payload_sha256: proposal.payload_sha256, epoch: 1,
    }, NOW, nextId);
    expect(bot.status).toBe(403);

    await call(runtime, 'user_owner', 'POST', `/supervised/proposals/${proposal.proposal_id}/approve`, {
      decision: 'approve', payload_sha256: proposal.payload_sha256, epoch: 1,
    }, NOW, nextId);
    await call(runtime, 'user_owner', 'POST', `/supervised/proposals/${proposal.proposal_id}/apply`, {
      payload: { kind: 'aeo', field: 'answer', value: 'Harbour flats answer queries about the listing.' },
    }, NOW, nextId);
    await call(runtime, 'user_owner', 'POST', `/supervised/proposals/${proposal.proposal_id}/verify`, {
      checker_id: 'agent_suite_checker',
    }, NOW, nextId);

    const stored = runtime.LUMINARA_KV!;
    const raw = await stored.get('supervised:v1:acct_1');
    const state = JSON.parse(raw!) as { receipts: Record<string, Array<{ verdict: string }>> };
    state.receipts[lease.job_id]![0]!.verdict = 'mismatch';
    await stored.put('supervised:v1:acct_1', JSON.stringify(state));
    resetSupervisedMemory();
    const tampered = await call(runtime, 'user_owner', 'GET', `/supervised/jobs/${lease.job_id}/receipts`, undefined, NOW, nextId);
    expect(tampered.status).toBe(409);
    expect(tampered.json).toMatchObject({ error: { code: 'tampered_chain' } });

    resetSupervisedMemory();
    const revokedLease = await call(runtime, 'user_owner', 'POST', '/supervised/leases', {
      grantee_agent_id: 'agent_suite_1',
      scope: { targets: ['suite:geo:lst_1'], effect_classes: ['write'] },
    }, NOW, nextId);
    const revoked = revokedLease.json.lease as { lease_id: string; job_id: string };
    const revoke = await call(runtime, 'user_owner', 'POST', `/supervised/leases/${revoked.lease_id}/revoke`, {}, NOW, nextId);
    expect(revoke.status).toBe(200);
    expect((revoke.json.lease as { status: string; epoch: number }).status).toBe('revoked');
    expect((revoke.json.lease as { epoch: number }).epoch).toBe(2);
    const afterRevoke = await call(runtime, 'agent_suite_1', 'POST', '/supervised/proposals', {
      actor_id: 'agent_suite_1',
      provenance: await provenance(),
      target: { app: 'suite', surface: 'record', locator: 'suite:geo:lst_1' },
      effect_class: 'write',
      mode: 'live',
      payload: { kind: 'geo', field: 'entity', value: 'Harbour' },
      lease_id: revoked.lease_id,
      epoch: 1,
      job_id: revoked.job_id,
    }, NOW, nextId);
    expect(afterRevoke.status).toBe(409);
    expect(afterRevoke.json).toMatchObject({ error: { code: 'lease_revoked' } });

    const short = await call(runtime, 'user_owner', 'POST', '/supervised/leases', {
      grantee_agent_id: 'agent_suite_1',
      scope: { targets: ['suite:geo:lst_1'], effect_classes: ['write'] },
      ttl_sec: 10,
    }, NOW, nextId);
    const expiring = short.json.lease as { lease_id: string; job_id: string };
    const expired = await call(runtime, 'agent_suite_1', 'POST', '/supervised/proposals', {
      actor_id: 'agent_suite_1',
      provenance: await provenance(),
      target: { app: 'suite', surface: 'record', locator: 'suite:geo:lst_1' },
      effect_class: 'write',
      mode: 'live',
      payload: { kind: 'geo', field: 'entity', value: 'Harbour' },
      lease_id: expiring.lease_id,
      epoch: 1,
      job_id: expiring.job_id,
    }, NOW + 11, nextId);
    expect(expired.status).toBe(409);
    expect(expired.json).toMatchObject({ error: { code: 'lease_expired' } });

    const stopLease = await call(runtime, 'user_owner', 'POST', '/supervised/leases', {
      grantee_agent_id: 'agent_suite_1',
      scope: { targets: ['suite:geo:lst_1'], effect_classes: ['write', 'send'] },
    }, NOW, nextId);
    const stopping = stopLease.json.lease as { lease_id: string; job_id: string };
    const parent = await call(runtime, 'agent_suite_1', 'POST', '/supervised/handoffs', {
      from_agent_id: 'agent_suite_1',
      to_agent_id: 'agent_suite_2',
      to_app: 'suite',
      job: 'seo.edit',
      payload: { kind: 'geo', field: 'entity', value: 'Harbour' },
      lease_id: stopping.lease_id,
    }, NOW, nextId);
    expect(parent.status).toBe(200);
    const parentId = (parent.json.assignment as { id: string }).id;
    const child = await call(runtime, 'agent_suite_1', 'POST', '/supervised/handoffs', {
      from_agent_id: 'agent_suite_1',
      to_agent_id: 'agent_suite_3',
      to_app: 'suite',
      job: 'seo.edit',
      payload: { kind: 'geo', field: 'entity', value: 'Harbour' },
      lease_id: stopping.lease_id,
      parent_id: parentId,
    }, NOW, nextId);
    const childId = (child.json.assignment as { id: string }).id;
    const pending = await call(runtime, 'agent_suite_1', 'POST', '/supervised/proposals', {
      actor_id: 'agent_suite_1',
      provenance: await provenance(),
      target: { app: 'suite', surface: 'record', locator: 'suite:geo:lst_1' },
      effect_class: 'write',
      mode: 'live',
      payload: { kind: 'geo', field: 'entity', value: 'Harbour' },
      lease_id: stopping.lease_id,
      epoch: 1,
      job_id: stopping.job_id,
      handoff_id: parentId,
    }, NOW, nextId);
    expect(pending.status).toBe(202);
    const pendingId = (pending.json.proposal as { proposal_id: string }).proposal_id;
    const stopped = await call(runtime, 'user_owner', 'POST', '/supervised/stop', {
      lease_id: stopping.lease_id, handoff_id: parentId,
    }, NOW, nextId);
    expect(stopped.status).toBe(200);
    expect((stopped.json.lease as { status: string }).status).toBe('stopped');
    const parentRead = await call(runtime, 'user_owner', 'GET', `/supervised/handoffs/${parentId}`, undefined, NOW, nextId);
    const childRead = await call(runtime, 'user_owner', 'GET', `/supervised/handoffs/${childId}`, undefined, NOW, nextId);
    expect((parentRead.json.assignment as { status: string }).status).toBe('cancelled');
    expect((childRead.json.assignment as { status: string }).status).toBe('cancelled');
    const afterStop = await call(runtime, 'user_owner', 'GET', `/supervised/proposals/${pendingId}`, undefined, NOW, nextId);
    expect(afterStop.json.status).toBe('cancelled');
  });

  it('holds a send for the cancel window and lets a person cancel', async () => {
    const runtime = env();
    const nextId = ids();
    const leased = await call(runtime, 'user_owner', 'POST', '/supervised/leases', {
      grantee_agent_id: 'agent_suite_1',
      scope: { targets: ['suite:mail:lst_1'], effect_classes: ['send'] },
    }, NOW, nextId);
    const lease = leased.json.lease as { lease_id: string; job_id: string };
    const envelope = await provenance();
    const live = await call(runtime, 'agent_suite_1', 'POST', '/supervised/proposals', {
      actor_id: 'agent_suite_1',
      provenance: envelope,
      target: { app: 'suite', surface: 'record', locator: 'suite:mail:lst_1' },
      effect_class: 'send',
      mode: 'live',
      payload: { kind: 'seo', field: 'newsletter', value: 'Issue 12' },
      lease_id: lease.lease_id,
      epoch: 1,
      job_id: lease.job_id,
    }, NOW, nextId);
    const proposal = live.json.proposal as { proposal_id: string; payload_sha256: string };
    const held = await call(runtime, 'user_owner', 'POST', `/supervised/proposals/${proposal.proposal_id}/approve`, {
      decision: 'approve', payload_sha256: proposal.payload_sha256, epoch: 1,
    }, NOW, nextId);
    expect(held.json.status).toBe('holding');
    const early = await call(runtime, 'user_owner', 'POST', `/supervised/proposals/${proposal.proposal_id}/apply`, {
      payload: { kind: 'seo', field: 'newsletter', value: 'Issue 12' },
    }, NOW + 10, nextId);
    expect(early.status).toBe(409);
    expect(early.json).toMatchObject({ error: { code: 'cancel_window' } });
    const cancelled = await call(runtime, 'user_owner', 'POST', `/supervised/proposals/${proposal.proposal_id}/cancel`, {}, NOW + 10, nextId);
    expect(cancelled.json.status).toBe('cancelled');
  });

  it('sends a signed provenance header and the fake Browser accepts the call', async () => {
    const missing = await fakeBrowser(`${ORIGIN}/gw/v1/proposals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-luminara-app': 'suite' },
      body: JSON.stringify({ mode: 'dry_run' }),
    });
    expect(missing.status).toBe(401);
    expect(await missing.json()).toMatchObject({ error: { code: 'provenance_required' } });

    const seen: string[] = [];
    const client = createGatewayClient({
      origin: ORIGIN,
      requestSecret: HMAC,
      signingSecret: SECRET,
      now: () => NOW,
      actorId: 'agent_suite_1',
      fetchImpl: async (url, init) => {
        const headers = new Headers(init.headers);
        seen.push(headers.get('X-Luminara-Provenance') ?? '');
        return fakeBrowser(url, init);
      },
    });
    const result = await client.supervisedCall('POST', '/gw/v1/proposals', { mode: 'dry_run', tenant_id: 'acct_1' });
    expect('status' in result && result.status).toBe(200);
    expect(seen).toHaveLength(1);
    const envelope = JSON.parse(seen[0] ?? '{}') as { sender_app: string; sender_id: string; body_sha256: string; signature: string };
    expect(envelope.sender_app).toBe('suite');
    expect(envelope.sender_id).toBe('agent_suite_1');
    expect(envelope.body_sha256).toBe(createHash('sha256').update(JSON.stringify({ mode: 'dry_run', tenant_id: 'acct_1' })).digest('hex'));
    expect(envelope.signature).toMatch(/^t=1700000000,v1=[0-9a-f]{64}$/);
  });

  it('uses the gateway lease id and refuses a failed gateway mirror', async () => {
    const runtime = env({ TOOL_GATEWAY_ENABLED: 'true' });
    const nextId = ids();
    const leased = await call(runtime, 'user_owner', 'POST', '/supervised/leases', {
      grantee_app: 'suite',
      grantee_agent_id: 'agent_suite_1',
      scope: { targets: ['suite:seo:lst_1'], effect_classes: ['read', 'write'] },
    }, NOW, nextId, (url, init) => fakeBrowser(url, init));
    expect(leased.status).toBe(200);
    expect((leased.json.lease as { lease_id: string; epoch: number }).lease_id).toBe('lea_gateway_shared_1');
    expect((leased.json.lease as { epoch: number }).epoch).toBe(1);

    const envelope = await provenance();
    const preview = await call(runtime, 'agent_suite_1', 'POST', '/supervised/proposals', {
      actor_id: 'agent_suite_1',
      provenance: envelope,
      target: { app: 'suite', surface: 'record', locator: 'suite:seo:lst_1' },
      effect_class: 'write',
      mode: 'dry_run',
      payload: { kind: 'seo', field: 'meta_title', value: 'Harbour flat for sale' },
      lease_id: 'lea_gateway_shared_1',
      epoch: 1,
      job_id: 'job_gateway_shared_1',
    }, NOW, nextId, (url, init) => fakeBrowser(url, init));
    expect(preview.status).toBe(200);
    expect(preview.json.status).toBe('preview');

    resetSupervisedMemory();
    const failed = await call(runtime, 'user_owner', 'POST', '/supervised/leases', {
      grantee_app: 'suite',
      grantee_agent_id: 'agent_suite_1',
      scope: { targets: ['suite:seo:lst_1'], effect_classes: ['read', 'write'] },
    }, NOW, ids(), (url, init) => fakeBrowser(url, init, { fail: true }));
    expect(failed.status).toBe(502);
    expect(failed.json).toMatchObject({ error: { code: 'gateway_error' } });
    expect(failed.json.lease).toBeUndefined();
  });

  it('sends the session tenant on gateway lease issue and ignores a caller tenant_id', async () => {
    const runtime = env({ TOOL_GATEWAY_ENABLED: 'true' });
    const seen: string[] = [];
    const leased = await call(runtime, 'user_owner', 'POST', '/supervised/leases', {
      grantee_app: 'suite',
      grantee_agent_id: 'agent_suite_1',
      tenant_id: 'ten_attacker',
      scope: { targets: ['suite:seo:lst_1'], effect_classes: ['read', 'write'] },
    }, NOW, ids(), async (url, init) => {
      const raw = typeof init.body === 'string' ? init.body : '';
      if (new URL(url).pathname === '/gw/v1/leases' && init.method === 'POST') {
        seen.push((JSON.parse(raw) as { tenant_id: string }).tenant_id);
      }
      return fakeBrowser(url, init);
    });
    expect(leased.status).toBe(200);
    expect(seen).toEqual(['acct_1']);
    expect((leased.json.lease as { lease_id: string }).lease_id).toBe('lea_gateway_shared_1');

    const bindings: Array<{ version: string; app: string; sender_id: string; tenant_id: string; issued_at: string; expires_at: string; signature: string }> = [];
    resetSupervisedMemory();
    const bound = await call(runtime, 'user_owner', 'POST', '/supervised/leases', {
      grantee_app: 'suite',
      grantee_agent_id: 'agent_suite_1',
      tenant_id: 'ten_attacker',
      scope: { targets: ['suite:seo:lst_1'], effect_classes: ['read', 'write'] },
    }, NOW, ids(), async (url, init) => {
      const header = new Headers(init.headers).get('X-Luminara-Tenant-Binding');
      if (header) bindings.push(JSON.parse(header) as typeof bindings[number]);
      return fakeBrowser(url, init);
    });
    expect(bound.status).toBe(200);
    expect(bindings).toHaveLength(1);
    expect(bindings[0]).toMatchObject({
      version: '1.0.0',
      app: 'suite',
      sender_id: 'user_owner',
      tenant_id: 'acct_1',
      issued_at: '2023-11-14T22:13:20.000Z',
      expires_at: '2023-11-14T22:18:20.000Z',
    });
    expect(bindings[0]?.signature).toBe(signature(HMAC, {
      version: '1.0.0',
      app: 'suite',
      sender_id: 'user_owner',
      tenant_id: 'acct_1',
      issued_at: '2023-11-14T22:13:20.000Z',
      expires_at: '2023-11-14T22:18:20.000Z',
    }));

    const envelope = await provenance();
    const proposalTenants: string[] = [];
    const preview = await call(runtime, 'agent_suite_1', 'POST', '/supervised/proposals', {
      actor_id: 'agent_suite_1',
      provenance: envelope,
      tenant_id: 'ten_attacker',
      target: { app: 'suite', surface: 'record', locator: 'suite:seo:lst_1' },
      effect_class: 'write',
      mode: 'dry_run',
      payload: { kind: 'seo', field: 'meta_title', value: 'Harbour flat for sale' },
      lease_id: 'lea_gateway_shared_1',
      epoch: 1,
      job_id: 'job_gateway_shared_1',
    }, NOW, ids(), async (url, init) => {
      const raw = typeof init.body === 'string' ? init.body : '';
      if (new URL(url).pathname === '/gw/v1/proposals' && init.method === 'POST') {
        proposalTenants.push((JSON.parse(raw) as { tenant_id: string }).tenant_id);
      }
      return fakeBrowser(url, init);
    });
    expect(preview.status).toBe(200);
    expect(proposalTenants).toEqual(['acct_1']);
  });

  it.skipIf(!process.env.BROWSER_LOCAL_GATEWAY_URL)('issues a Suite lease without body tenant_id on the real local Browser gateway', async () => {
    const local = process.env.BROWSER_LOCAL_GATEWAY_URL!.replace(/\/$/, '');
    const now = Math.floor(Date.now() / 1000);
    const runtime = env({ TOOL_GATEWAY_ENABLED: 'true' });
    const forward: typeof fetch = (url, init) => {
      const target = String(url).replace(ORIGIN, local);
      return fetch(target, init);
    };
    const leased = await call(runtime, 'user_owner', 'POST', '/supervised/leases', {
      grantee_app: 'suite',
      grantee_agent_id: 'agent_suite_1',
      scope: { targets: ['suite:seo:lst_1'], effect_classes: ['read', 'write'] },
    }, now, ids(), forward);
    expect(leased.status).toBe(200);
    const lease = leased.json.lease as { lease_id: string; epoch: number };
    expect(lease.lease_id).toMatch(/^lea_/);
    expect(lease.epoch).toBe(1);

    const client = createGatewayClient({
      origin: ORIGIN,
      requestSecret: HMAC,
      signingSecret: SECRET,
      fetchImpl: forward,
      now: () => now,
      actorId: 'user_owner',
    });
    const stored = await client.supervisedCall('GET', `/gw/v1/leases/${encodeURIComponent(lease.lease_id)}`);
    expect('json' in stored).toBe(true);
    if (!('json' in stored)) return;
    expect(stored.status).toBe(200);
    expect(stored.json).toMatchObject({ tenant_id: 'acct_1' });

    resetSupervisedMemory();
    const spoofed = await call(runtime, 'user_owner', 'POST', '/supervised/leases', {
      grantee_app: 'suite',
      grantee_agent_id: 'agent_suite_1',
      tenant_id: 'ten_attacker',
      scope: { targets: ['suite:seo:lst_1'], effect_classes: ['read'] },
    }, now, ids(), forward);
    expect(spoofed.status).toBe(200);
    const spoofedLease = spoofed.json.lease as { lease_id: string };
    const spoofedStored = await client.supervisedCall('GET', `/gw/v1/leases/${encodeURIComponent(spoofedLease.lease_id)}`);
    expect('json' in spoofedStored).toBe(true);
    if (!('json' in spoofedStored)) return;
    expect(spoofedStored.status).toBe(200);
    expect(spoofedStored.json).toMatchObject({ tenant_id: 'acct_1' });

    const unboundBody = {
      grantor_id: 'user_fresh',
      grantee_app: 'suite',
      grantee_agent_id: 'agent_suite_fresh',
      tenant_id: 'acct_1',
      scope: { targets: ['suite:seo:lst_1'], effect_classes: ['read'] },
    };
    const unboundRaw = JSON.stringify(unboundBody);
    const unboundEnvelope = {
      version: '1.0.0',
      id: 'prv_suite_fresh',
      sender_app: 'suite',
      sender_id: 'user_fresh',
      origin: 'person',
      trust_tier: 'owner',
      authority_class: 'human_owner',
      carries_human_owner_authority: true,
      issued_at: new Date(now * 1000).toISOString(),
      expires_at: new Date((now + 300) * 1000).toISOString(),
      nonce: 'nonce_suite_fresh',
      body_sha256: createHash('sha256').update(unboundRaw).digest('hex'),
    };
    const unbound = await fetch(`${local}/gw/v1/leases`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-Luminara-App': 'suite',
        'X-Luminara-Signature': `t=${now},v1=${createHmac('sha256', HMAC).update(`${now}.${unboundRaw}`).digest('hex')}`,
        'X-Luminara-Provenance': canonicalJson({ ...unboundEnvelope, signature: signature(HMAC, unboundEnvelope, now) }),
      },
      body: unboundRaw,
    });
    expect(unbound.status).toBe(403);
    expect(await unbound.json()).toMatchObject({ error: { code: 'tenant_binding_required' } });

    resetSupervisedMemory();
    const envelope = await provenance('agent_suite_1');
    const preview = await call(runtime, 'agent_suite_1', 'POST', '/supervised/proposals', {
      actor_id: 'agent_suite_1',
      provenance: envelope,
      tenant_id: 'ten_attacker',
      target: { app: 'suite', surface: 'record', locator: 'suite:seo:lst_1' },
      effect_class: 'read',
      mode: 'dry_run',
      payload: { kind: 'seo', field: 'meta_title', value: 'Harbour flat for sale' },
      lease_id: lease.lease_id,
      epoch: 1,
      job_id: (leased.json.lease as { job_id: string }).job_id,
    }, now, ids(), forward);
    expect(preview.status).toBe(200);
    expect(preview.json.status).toBe('preview');
  });

  it('refuses a replayed provenance envelope', async () => {
    const runtime = env();
    const nextId = ids();
    const leased = await call(runtime, 'user_owner', 'POST', '/supervised/leases', {
      grantee_agent_id: 'agent_suite_1',
      scope: { targets: ['suite:seo:lst_1'], effect_classes: ['write'] },
    }, NOW, nextId);
    const lease = leased.json.lease as { lease_id: string; job_id: string };
    const envelope = await provenance('agent_suite_1', 'nonce_replay_1');
    const first = await call(runtime, 'agent_suite_1', 'POST', '/supervised/proposals', {
      actor_id: 'agent_suite_1',
      provenance: envelope,
      target: { app: 'suite', surface: 'record', locator: 'suite:seo:lst_1' },
      effect_class: 'write',
      mode: 'dry_run',
      payload: { kind: 'seo', field: 'meta_title', value: 'One' },
      lease_id: lease.lease_id,
      epoch: 1,
      job_id: lease.job_id,
    }, NOW, nextId);
    expect(first.status).toBe(200);
    const replay = await call(runtime, 'agent_suite_1', 'POST', '/supervised/proposals', {
      actor_id: 'agent_suite_1',
      provenance: envelope,
      target: { app: 'suite', surface: 'record', locator: 'suite:seo:lst_1' },
      effect_class: 'write',
      mode: 'dry_run',
      payload: { kind: 'seo', field: 'meta_title', value: 'Two' },
      lease_id: lease.lease_id,
      epoch: 1,
      job_id: lease.job_id,
    }, NOW, nextId);
    expect(replay.status).toBe(409);
    expect(replay.json).toMatchObject({ error: { code: 'provenance_replayed' } });
  });
});

describe('supervised approval card', () => {
  it('shows the diff to a person and hides the decision from an agent', () => {
    const payload = {
      approval: {
        id: 'apr_01',
        app: 'suite' as const,
        action_kind: 'other' as const,
        title: 'Approve write on meta_title',
        summary: 'meta_title: Old title -> Harbour flat for sale',
        evidence: [{ source_url: 'https://staging.luminarasuite.com/app', excerpt: 'Old title -> Harbour flat for sale' }],
        risk: 'medium' as const,
        requested_by: 'agent_suite_1',
        created_at: '2023-11-14T22:13:20Z',
        expires_at: '2023-11-14T22:43:20Z',
      },
      preview: { field: 'meta_title', before: 'Old title', after: 'Harbour flat for sale', kind: 'seo' },
      proposal: { proposal_id: 'prp_01', payload_sha256: 'a'.repeat(64), epoch: 1, effect_class: 'write' },
      status: 'awaiting_approval',
      hold_until: null,
      cancel_window_sec: 30,
    };
    const person = renderToStaticMarkup(createElement(SupervisedApprovalCard, {
      payload, canDecide: true, deciding: false, onDecide: () => {}, onCancel: () => {}, onClose: () => {},
    }));
    expect(person).toContain('Approve write on meta_title');
    expect(person).toContain('Harbour flat for sale');
    expect(person).toContain('Approve');
    const agent = renderToStaticMarkup(createElement(SupervisedApprovalCard, {
      payload, canDecide: false, deciding: false, onDecide: () => {}, onCancel: () => {}, onClose: () => {},
    }));
    expect(agent).toContain('An agent cannot decide this action');
    expect(agent).not.toContain('>Approve<');
  });
});
