/**
 * Staging-only supervised action routes. Production and a missing flag return 404.
 * Human session ids decide. Agent and bot ids are refused.
 */
import type { Env } from './env';
import { billingId, identify, json } from './workerUtils';
import { flagEnabled } from './preprodFlags';
import { gatewayAccess } from '../services/gateway/suiteSeoAeo';
import { createGatewayClient } from '../services/gateway/toolGatewayClient';
import {
  createSupervisedLayer,
  DEFAULT_CANCEL_WINDOW_SEC,
  emptyState,
  type SupervisedState,
} from '../services/supervised/layer';
import { isHumanId } from '../services/supervised/sign';

type Identify = typeof identify;

const memory = new Map<string, SupervisedState>();

export function supervisedActionEnabled(env: Env): boolean {
  const environment = (env.ENVIRONMENT ?? '').trim().toLowerCase();
  if (environment !== 'staging' && environment !== 'test') return false;
  return flagEnabled(env.SUPERVISED_ACTION_ENABLED);
}

function cancelWindowSec(env: Env): number {
  const raw = Number(env.SUPERVISED_CANCEL_WINDOW_SEC ?? DEFAULT_CANCEL_WINDOW_SEC);
  if (!Number.isFinite(raw) || raw < 0) return DEFAULT_CANCEL_WINDOW_SEC;
  return Math.floor(raw);
}

function stateKey(accountId: string): string {
  return `supervised:v1:${accountId}`;
}

async function loadState(env: Env, accountId: string): Promise<SupervisedState> {
  const cached = memory.get(accountId);
  if (cached) return cached;
  const kv = env.LUMINARA_KV;
  if (kv) {
    const raw = await kv.get(stateKey(accountId));
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as SupervisedState;
        memory.set(accountId, parsed);
        return parsed;
      } catch {
        // Fall through to an empty state when the stored blob is unreadable.
      }
    }
  }
  const fresh = emptyState();
  memory.set(accountId, fresh);
  return fresh;
}

async function saveState(env: Env, accountId: string, state: SupervisedState): Promise<void> {
  memory.set(accountId, state);
  const kv = env.LUMINARA_KV;
  if (!kv) return;
  await kv.put(stateKey(accountId), JSON.stringify(state), { expirationTtl: 86_400 });
}

function randomId(prefix: string): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return prefix + [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function readJson(request: Request): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; response: Response }> {
  const raw = await request.text();
  if (raw.length > 20_000) return { ok: false, response: json({ ok: false, error: 'Request body is too large.' }, 413) };
  if (!raw) return { ok: true, value: {} };
  try {
    const value = JSON.parse(raw) as unknown;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, response: json({ ok: false, error: 'Request body must be a JSON object.' }, 400) };
    }
    return { ok: true, value: value as Record<string, unknown> };
  } catch {
    return { ok: false, response: json({ ok: false, error: 'Request body must be JSON.' }, 400) };
  }
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export async function handleSupervisedActionRoute(
  request: Request,
  env: Env,
  path: string,
  deps: {
    identify?: Identify;
    now?: () => number;
    id?: (prefix: string) => string;
    fetchImpl?: typeof fetch;
    resetMemory?: boolean;
  } = {},
): Promise<Response | null> {
  const route = path.split('?')[0] ?? path;
  if (!route.startsWith('/supervised')) return null;
  path = route;
  if (!supervisedActionEnabled(env)) return json({ ok: false, error: 'Not found' }, 404);
  if (deps.resetMemory) memory.clear();

  const secret = env.LUMINARA_GATEWAY_SIGNING_SECRET?.trim() ?? '';
  if (!secret) return json({ ok: false, error: 'LUMINARA_GATEWAY_SIGNING_SECRET is not set.', code: 'missing_secret' }, 503);

  const who = await (deps.identify ?? identify)(request, env);
  if (!who.user) return json({ ok: false, error: 'Sign in to use supervised actions.' }, 401);
  const accountId = billingId(who.user);
  const actorId = who.user.id.trim();
  const state = await loadState(env, accountId);
  const layer = createSupervisedLayer({
    secret,
    state,
    cancelWindowSec: cancelWindowSec(env),
    clock: {
      now: deps.now ?? (() => Math.floor(Date.now() / 1000)),
      id: deps.id ?? randomId,
    },
  });

  const fail = (result: { status: number; code: string; message: string }) =>
    json({ ok: false, error: { code: result.code, message: result.message } }, result.status);

  const gatewayNote = async (gwPath: string, body: Record<string, unknown>) => {
    if (!flagEnabled(env.TOOL_GATEWAY_ENABLED)) return;
    const access = gatewayAccess(env);
    if (!access || access.status !== 'ready') return;
    const client = createGatewayClient({
      origin: access.origin,
      requestSecret: access.requestSecret,
      signingSecret: access.signingSecret,
      fetchImpl: deps.fetchImpl ?? fetch,
      now: deps.now ?? (() => Math.floor(Date.now() / 1000)),
    });
    await client.supervisedCall('POST', gwPath, body);
  };

  if (path === '/supervised/leases' && request.method === 'POST') {
    if (!isHumanId(actorId)) return json({ ok: false, error: { code: 'human_authority_required', message: 'Only a human can grant a lease.' } }, 403);
    const body = await readJson(request);
    if (!body.ok) return body.response;
    const scope = body.value.scope;
    if (!scope || typeof scope !== 'object') return json({ ok: false, error: 'scope is required.' }, 400);
    const issued = await layer.issueLease({
      grantor_id: actorId,
      grantee_app: (asString(body.value.grantee_app) || 'suite') as 'suite',
      grantee_agent_id: asString(body.value.grantee_agent_id) || 'agent_suite_1',
      scope: scope as { targets: string[]; effect_classes: string[] },
      parent_lease_id: asString(body.value.parent_lease_id) || undefined,
      ttlSec: typeof body.value.ttl_sec === 'number' ? body.value.ttl_sec : undefined,
    });
    if (!issued.ok) return fail(issued);
    await saveState(env, accountId, layer.state);
    await gatewayNote('/gw/v1/leases', body.value);
    return json({ ok: true, lease: issued.lease });
  }

  const leaseMatch = /^\/supervised\/leases\/([^/]+)\/(revoke|pause|stop)$/.exec(path);
  if (leaseMatch && request.method === 'POST') {
    const leaseId = decodeURIComponent(leaseMatch[1] ?? '');
    const kind = leaseMatch[2];
    const result = kind === 'revoke'
      ? await layer.revoke(leaseId, actorId)
      : kind === 'pause'
        ? await layer.pause(leaseId, actorId)
        : await layer.stop({ actor_id: actorId, lease_id: leaseId });
    if (!result.ok) return fail(result);
    await saveState(env, accountId, layer.state);
    await gatewayNote(`/gw/v1/leases/${encodeURIComponent(leaseId)}/${kind}`, {});
    return json(result);
  }

  if (path === '/supervised/proposals' && request.method === 'POST') {
    const body = await readJson(request);
    if (!body.ok) return body.response;
    const target = body.value.target;
    if (!target || typeof target !== 'object') return json({ ok: false, error: 'target is required.' }, 400);
    const proposed = await layer.propose({
      actor_id: asString(body.value.actor_id) || actorId,
      provenance: body.value.provenance,
      target: target as { app: 'suite'; surface: 'record'; locator: string },
      effect_class: asString(body.value.effect_class) || 'unknown',
      mode: (asString(body.value.mode) || 'live') as 'live',
      payload: body.value.payload,
      lease_id: asString(body.value.lease_id),
      epoch: typeof body.value.epoch === 'number' ? body.value.epoch : 0,
      job_id: asString(body.value.job_id),
      handoff_id: asString(body.value.handoff_id) || undefined,
      evidence: Array.isArray(body.value.evidence_sha256) ? body.value.evidence_sha256 as string[] : undefined,
    });
    if (!proposed.ok) return fail(proposed);
    await saveState(env, accountId, layer.state);
    await gatewayNote('/gw/v1/proposals', body.value);
    const status = proposed.status === 'awaiting_approval' ? 202 : 200;
    return json({
      ok: true,
      status: proposed.status,
      proposal: proposed.proposal,
      preview: proposed.preview,
      side_effects: proposed.side_effects,
      approval: proposed.card,
    }, status);
  }

  const proposalMatch = /^\/supervised\/proposals\/([^/]+)(?:\/(approve|apply|cancel|verify))?$/.exec(path);
  if (proposalMatch) {
    const proposalId = decodeURIComponent(proposalMatch[1] ?? '');
    const action = proposalMatch[2];
    if (!action && request.method === 'GET') {
      const card = layer.cardFor(proposalId);
      const stored = layer.state.proposals[proposalId];
      if (!stored) return json({ ok: false, error: 'Not found' }, 404);
      return json({
        ok: true,
        proposal: stored.proposal,
        preview: stored.preview,
        status: stored.status,
        hold_until: stored.hold_until,
        approval: card?.card ?? null,
        cancel_window_sec: layer.cancelWindowSec,
      });
    }
    if (action && request.method === 'POST') {
      const body = await readJson(request);
      if (!body.ok) return body.response;
      if (action === 'approve') {
        const decided = await layer.decide({
          proposal_id: proposalId,
          decision: body.value.decision === 'reject' ? 'reject' : 'approve',
          decided_by_user_id: actorId,
          payload_sha256: asString(body.value.payload_sha256) || String(layer.state.proposals[proposalId]?.payload_sha256 ?? ''),
          epoch: typeof body.value.epoch === 'number' ? body.value.epoch : Number(layer.state.proposals[proposalId]?.epoch ?? 0),
        });
        if (!decided.ok) return fail(decided);
        await saveState(env, accountId, layer.state);
        await gatewayNote(`/gw/v1/proposals/${encodeURIComponent(proposalId)}/approve`, { decision: 'approve', decided_by_user_id: actorId });
        return json({ ok: true, status: decided.status, hold_until: decided.hold_until });
      }
      if (action === 'apply') {
        const stored = layer.state.proposals[proposalId];
        const applied = await layer.apply({ proposal_id: proposalId, payload: body.value.payload ?? stored?.payload });
        if (!applied.ok) return fail(applied);
        await saveState(env, accountId, layer.state);
        await gatewayNote(`/gw/v1/proposals/${encodeURIComponent(proposalId)}/apply`, { payload: body.value.payload ?? stored?.payload });
        return json({ ok: true, status: applied.status, preview: applied.preview });
      }
      if (action === 'cancel') {
        const cancelled = await layer.cancel({ proposal_id: proposalId, actor_id: actorId });
        if (!cancelled.ok) return fail(cancelled);
        await saveState(env, accountId, layer.state);
        return json({ ok: true, status: cancelled.status });
      }
      if (action === 'verify') {
        const verified = await layer.verify({
          proposal_id: proposalId,
          checker_id: asString(body.value.checker_id) || 'agent_suite_checker',
        });
        if (!verified.ok) return fail(verified);
        await saveState(env, accountId, layer.state);
        await gatewayNote(`/gw/v1/proposals/${encodeURIComponent(proposalId)}/verify`, { checker_id: asString(body.value.checker_id) });
        return json({ ok: true, receipt: verified.receipt });
      }
    }
    return json({ ok: false, error: 'Method not allowed' }, 405);
  }

  const receiptsMatch = /^\/supervised\/jobs\/([^/]+)\/receipts$/.exec(path);
  if (receiptsMatch && request.method === 'GET') {
    const jobId = decodeURIComponent(receiptsMatch[1] ?? '');
    const read = await layer.readReceipts(jobId);
    if (!read.ok) return fail(read);
    return json({ ok: true, receipts: read.receipts });
  }

  if (path === '/supervised/stop' && request.method === 'POST') {
    const body = await readJson(request);
    if (!body.ok) return body.response;
    const stopped = await layer.stop({
      actor_id: actorId,
      lease_id: asString(body.value.lease_id),
      handoff_id: asString(body.value.handoff_id) || undefined,
    });
    if (!stopped.ok) return fail(stopped);
    await saveState(env, accountId, layer.state);
    await gatewayNote('/gw/v1/stop', body.value);
    return json({ ok: true, lease: stopped.lease, cancelled_handoffs: stopped.cancelled_handoffs, cancelled_proposals: stopped.cancelled_proposals });
  }

  if (path === '/supervised/handoffs' && request.method === 'POST') {
    const body = await readJson(request);
    if (!body.ok) return body.response;
    const offered = await layer.offerHandoff({
      from_agent_id: asString(body.value.from_agent_id) || actorId,
      to_agent_id: asString(body.value.to_agent_id),
      to_app: (asString(body.value.to_app) || 'suite') as 'suite',
      job: asString(body.value.job) || 'seo.edit',
      payload: body.value.payload ?? {},
      lease_id: asString(body.value.lease_id),
      parent_id: asString(body.value.parent_id) || undefined,
    });
    if (!offered.ok) return fail(offered);
    await saveState(env, accountId, layer.state);
    return json({ ok: true, assignment: offered.assignment });
  }

  const handoffMatch = /^\/supervised\/handoffs\/([^/]+)$/.exec(path);
  if (handoffMatch && request.method === 'GET') {
    const id = decodeURIComponent(handoffMatch[1] ?? '');
    const row = layer.state.handoffs[id];
    if (!row) return json({ ok: false, error: 'Not found' }, 404);
    return json({ ok: true, assignment: { ...row.assignment, status: row.status } });
  }

  if (path === '/supervised/fields' && request.method === 'POST') {
    if (!isHumanId(actorId)) return json({ ok: false, error: { code: 'human_authority_required', message: 'Only a person can seed a field.' } }, 403);
    const body = await readJson(request);
    if (!body.ok) return body.response;
    layer.seedField(asString(body.value.locator), asString(body.value.field), asString(body.value.value));
    await saveState(env, accountId, layer.state);
    return json({ ok: true, value: layer.readField(asString(body.value.locator), asString(body.value.field)) });
  }

  if (path === '/supervised/fields' && request.method === 'GET') {
    const url = new URL(request.url);
    return json({ ok: true, value: layer.readField(url.searchParams.get('locator') ?? '', url.searchParams.get('field') ?? '') });
  }

  return json({ ok: false, error: 'Not found' }, 404);
}

/** Test helper. Clears the isolate memory map. */
export function resetSupervisedMemory(): void {
  memory.clear();
}
