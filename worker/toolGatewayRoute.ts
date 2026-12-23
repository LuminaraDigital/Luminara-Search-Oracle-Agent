/**
 * Human decision for a gateway spend card. The flag-off path is a 404.
 * The signed-in user id is the decider. An agent id is refused before any gateway call.
 */
import type { Env } from './env';
import { billingId, identify, json } from './workerUtils';
import { createGatewayClient, isHumanDecider } from '../services/gateway/toolGatewayClient';
import { gatewayAccess, readGatewayApproval } from '../services/gateway/suiteSeoAeo';

const ID_RE = /^apr_[A-Za-z0-9._:-]{1,80}$/;

type Identify = typeof identify;

export async function handleToolGatewayRoute(
  request: Request,
  env: Env,
  path: string,
  deps: { identify?: Identify; fetchImpl?: typeof fetch; now?: () => number } = {},
): Promise<Response | null> {
  const match = /^\/gateway\/approvals\/([^/]+)(\/decide)?$/.exec(path);
  if (!match) return null;
  const id = decodeURIComponent(match[1] ?? '');
  const decide = Boolean(match[2]);
  if (!ID_RE.test(id)) return json({ ok: false, error: 'Not found' }, 404);
  const lane = gatewayAccess(env);
  if (!lane || lane.status !== 'ready') return json({ ok: false, error: 'Not found' }, 404);
  if (request.method !== 'GET' && request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);
  if (decide && request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);
  if (!decide && request.method !== 'GET') return json({ ok: false, error: 'Method not allowed' }, 405);

  const who = await (deps.identify ?? identify)(request, env);
  if (!who.user) return json({ ok: false, error: 'Sign in to review this spend.' }, 401);
  const accountId = billingId(who.user);
  if (!isHumanDecider(who.user.id)) {
    return json({ ok: false, error: 'An agent cannot decide a spend.', code: 'agent_cannot_decide' }, 403);
  }

  if (!decide) {
    const card = await readGatewayApproval(env, accountId, id);
    if (!card) return json({ ok: false, error: 'This approval was not found.' }, 404);
    return json({ ok: true, approval: card });
  }

  const raw = await request.text();
  if (raw.length > 2000) return json({ ok: false, error: 'Request body is too large.' }, 413);
  let body: unknown;
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch {
    return json({ ok: false, error: 'Request body must be JSON.' }, 400);
  }
  const decision = body && typeof body === 'object' && 'decision' in body ? (body as { decision?: unknown }).decision : undefined;
  if (decision !== 'approve' && decision !== 'reject') {
    return json({ ok: false, error: 'Decision must be approve or reject.' }, 400);
  }
  const client = createGatewayClient({
    origin: lane.origin,
    requestSecret: lane.requestSecret,
    signingSecret: lane.signingSecret,
    fetchImpl: deps.fetchImpl ?? fetch,
    now: deps.now ?? (() => Math.floor(Date.now() / 1000)),
    actorId: who.user.id.trim(),
  });
  const result = await client.decide(id, { decision, decided_by_user_id: who.user.id.trim() });
  if (!result.ok) return json({ ok: false, error: result.message, code: result.code }, result.status || 502);
  return json({ ok: true, decision });
}
