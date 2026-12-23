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
  });
  const json = await response!.json() as Record<string, unknown>;
  return { status: response!.status, json };
}

async function provenance(sender = 'agent_suite_1') {
  const unsigned = {
    version: '1.0.0',
    id: 'prv_suite_1',
    sender_app: 'suite',
    sender_id: sender,
    origin: 'agent',
    trust_tier: 'agent',
    authority_class: 'delegated_agent',
    carries_human_owner_authority: false,
    issued_at: '2023-11-14T22:13:20Z',
    expires_at: '2023-11-15T22:13:20Z',
    nonce: 'nonce_suite_1',
    body_sha256: 'a'.repeat(64),
  };
  return { ...unsigned, signature: signature(SECRET, unsigned) };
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

  it('keeps the supervised flag off in every wrangler block and production config', () => {
    const wrangler = parseJsonc(readFileSync(path.resolve(__dirname, '../wrangler.jsonc'), 'utf8')) as {
      vars: Record<string, string>;
      env: { production: { vars: Record<string, string> }; staging: { vars: Record<string, string> } };
    };
    for (const vars of [wrangler.vars, wrangler.env.production.vars, wrangler.env.staging.vars]) {
      expect(vars.SUPERVISED_ACTION_ENABLED).toBe('false');
      expect(vars.SUPERVISED_CANCEL_WINDOW_SEC).toBe('30');
    }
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
      provenance: envelope,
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
      provenance: envelope,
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
      provenance: envelope,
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
      provenance: envelope,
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

  it('signs a gateway supervised call through the existing client with a fake fetch', async () => {
    const calls: Array<{ url: string; signature: string | null }> = [];
    const client = createGatewayClient({
      origin: ORIGIN,
      requestSecret: HMAC,
      signingSecret: SECRET,
      now: () => NOW,
      fetchImpl: async (url, init) => {
        const headers = init.headers as Record<string, string>;
        calls.push({ url, signature: headers['X-Luminara-Signature'] ?? null });
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const result = await client.supervisedCall('POST', '/gw/v1/proposals', { mode: 'dry_run' });
    expect('status' in result && result.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${ORIGIN}/gw/v1/proposals`);
    expect(calls[0]?.signature).toMatch(/^t=1700000000,v1=[0-9a-f]{64}$/);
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
