/**
 * Execute browse_* tools against the Patchright session API (Wave B3).
 * Honest not_measured / BROWSER_UNAVAILABLE when the crawler is unset or down.
 *
 * Worker-safe: this module is imported by services/tools/registry.ts from the
 * Cloudflare Worker, so it must not pull browser-only modules (configService,
 * apiClient) into the worker program. The health probe below is a plain fetch
 * against GET /health, which the crawler serves without the auth token.
 */
import type { PaidToolRuntime, ToolResult } from '../tools/types';
import { BrowserActionLoop } from './loop';
import { confirmDoneGoalOverlap, verifyDone } from './verify';
import type { ObservePayload, ObservedAction, VerifyChecks } from './types';
import { ClaimLedger } from '../evidenceBound';

export type BrowserMeshTransport = {
  nodeId: string;
  fetch: (path: string, init?: RequestInit) => Promise<Response>;
};

export type BrowserActionRuntime = PaidToolRuntime & {
  /** Absolute crawler base URL. Empty/unset => BROWSER_UNAVAILABLE unless browserMesh resolves. */
  patchrightUrl?: string | null;
  crawlerToken?: string | null;
  /** Optional Cloudflare Service Binding transport to a paired Luminara-Browser VM node. */
  resolveBrowserMesh?: () => Promise<BrowserMeshTransport | null>;
  /** Resolved mesh transport populated per call (internal). */
  _mesh?: BrowserMeshTransport | null;
};

function requireString(args: Record<string, unknown>, key: string): string | null {
  const v = args[key];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function unavailable(detail: string): ToolResult {
  return {
    text: `Browse unavailable: ${detail}. Verdict: not_measured. Configure PATCHRIGHT_URL (and CRAWLER_TOKEN if required) pointing at a healthy crawler; do not invent page interaction outcomes.`,
    structuredContent: {
      measurementStatus: 'not_measured',
      code: 'BROWSER_UNAVAILABLE',
      detail,
    },
  };
}

function resolveBase(rt: BrowserActionRuntime): string | null {
  const raw = (rt.patchrightUrl || '').trim().replace(/\/$/, '');
  return raw || null;
}

function authHeaders(rt: BrowserActionRuntime): Record<string, string> {
  const headers: Record<string, string> = {};
  const token = (rt.crawlerToken || '').trim();
  if (token) headers['x-crawler-token'] = token;
  const accountId = (rt.accountId || '').trim();
  if (accountId) headers['x-luminara-account-id'] = accountId;
  return headers;
}

function asObserve(raw: unknown): ObservePayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.fingerprint !== 'string' || typeof o.url !== 'string') return null;
  const actions = Array.isArray(o.actions)
    ? (o.actions as ObservedAction[]).filter((a) => a && typeof a.id === 'string')
    : [];
  return {
    url: String(o.url),
    title: typeof o.title === 'string' ? o.title : '',
    text: typeof o.text === 'string' ? o.text : '',
    actions,
    fingerprint: o.fingerprint,
    marker: typeof o.marker === 'string' ? o.marker : undefined,
  };
}

async function crawlerFetch(
  rt: BrowserActionRuntime,
  path: string,
  init: RequestInit,
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const mesh = rt._mesh;
  if (mesh) {
    const encodedNode = encodeURIComponent(mesh.nodeId);
    let mapped = path;
    let method = init.method || 'GET';
    if (path === '/session' && method === 'POST') {
      mapped = `/mesh/node/${encodedNode}/session/open`;
    } else if (path === '/health') {
      mapped = `/mesh/node/${encodedNode}/health`;
    } else if (method === 'DELETE' && path.startsWith('/session/')) {
      mapped = `/mesh/node/${encodedNode}${path}/close`;
      method = 'POST';
    } else {
      mapped = `/mesh/node/${encodedNode}${path}`;
    }
    try {
      const res = await mesh.fetch(mapped, {
        ...init,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(init.headers || {}),
        },
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return { ok: res.ok && body.success !== false && body.ok !== false, status: res.status, body };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        body: { error: err instanceof Error ? err.message : 'mesh fetch failed', code: 'BROWSER_UNAVAILABLE' },
      };
    }
  }

  const base = resolveBase(rt);
  if (!base) return { ok: false, status: 0, body: { error: 'PATCHRIGHT_URL unset' } };
  try {
    const res = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(rt),
        ...(init.headers || {}),
      },
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok && body.success !== false, status: res.status, body };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      body: { error: err instanceof Error ? err.message : 'fetch failed', code: 'BROWSER_UNAVAILABLE' },
    };
  }
}

async function ensureCrawler(rt: BrowserActionRuntime): Promise<ToolResult | null> {
  if (rt._mesh) {
    const res = await crawlerFetch(rt, '/health', { method: 'GET' });
    if (!res.ok) {
      return unavailable(String(res.body.error || res.body.message || 'paired Luminara Browser node is offline'));
    }
    return null;
  }
  const base = resolveBase(rt);
  if (!base) return unavailable('No paired Luminara Browser node and PATCHRIGHT_URL is not configured');
  const health = await crawlerHealth(base);
  if (!health.ok) {
    return unavailable(health.message || 'crawler health check failed');
  }
  return null;
}

/** Bounded GET /health probe (no auth header: crawler exempts /health). */
async function crawlerHealth(base: string): Promise<{ ok: boolean; message?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(`${base}/health`, { method: 'GET', signal: controller.signal });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { ok: false, message: `HTTP ${res.status}` };
    return { ok: true, message: typeof body.message === 'string' ? body.message : undefined };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'health check failed' };
  } finally {
    clearTimeout(timer);
  }
}

function nonEmptyNeedles(value: unknown): string | string[] | undefined {
  if (typeof value === 'string') {
    const t = value.trim();
    return t ? t : undefined;
  }
  if (Array.isArray(value)) {
    const cleaned = value
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.trim())
      .filter((v) => v.length > 0);
    return cleaned.length ? cleaned : undefined;
  }
  return undefined;
}

function parseChecks(raw: unknown): VerifyChecks | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const c = raw as Record<string, unknown>;
  const out: VerifyChecks = {};
  const urlIncludes = nonEmptyNeedles(c.urlIncludes);
  const textIncludes = nonEmptyNeedles(c.textIncludes);
  const titleIncludes = nonEmptyNeedles(c.titleIncludes);
  if (urlIncludes) out.urlIncludes = urlIncludes;
  if (textIncludes) out.textIncludes = textIncludes;
  if (titleIncludes) out.titleIncludes = titleIncludes;
  // Vacuous {} or empty-string needles are not checks.
  if (!out.urlIncludes && !out.textIncludes && !out.titleIncludes) return undefined;
  return out;
}

export async function executeBrowserActionTool(
  name: string,
  args: Record<string, unknown>,
  rt: BrowserActionRuntime,
): Promise<ToolResult> {
  const mesh = rt._mesh !== undefined ? rt._mesh : rt.resolveBrowserMesh ? await rt.resolveBrowserMesh().catch(() => null) : null;
  const effRt: BrowserActionRuntime = mesh ? { ...rt, _mesh: mesh } : rt;
  switch (name) {
    case 'browse_observe':
      return browseObserve(args, effRt);
    case 'browse_act':
      return browseAct(args, effRt);
    case 'browse_goal':
      return browseGoal(args, effRt);
    case 'browse_close':
      return browseClose(args, effRt);
    case 'browser_extract_recipe':
      return browserExtractRecipe(args, effRt);
    case 'browser_site_batch':
      return browserSiteBatch(args, effRt);
    default:
      return {
        text: `Unknown browse tool: ${name}`,
        structuredContent: { code: 'TOOL_NOT_FOUND' },
        isError: true,
      };
  }
}

async function browseObserve(
  args: Record<string, unknown>,
  rt: BrowserActionRuntime,
): Promise<ToolResult> {
  const blocked = await ensureCrawler(rt);
  if (blocked) return blocked;

  const sessionId = requireString(args, 'sessionId');
  const url = requireString(args, 'url');

  if (sessionId) {
    const res = await crawlerFetch(rt, `/session/${encodeURIComponent(sessionId)}/observe`, {
      method: 'POST',
      body: JSON.stringify({ screenshot: false }),
    });
    if (!res.ok) {
      return unavailable(String(res.body.error || `observe HTTP ${res.status}`));
    }
    const observe = asObserve(res.body.observe);
    return {
      text: [
        `Observed session ${sessionId}.`,
        `URL: ${observe?.url || '(unknown)'}`,
        `Actions: ${observe?.actions.length ?? 0}`,
        'Use returned action ids only. Never invent selectors.',
      ].join('\n'),
      structuredContent: {
        measurementStatus: 'measured',
        sessionId,
        observe,
      },
    };
  }

  if (!url) {
    return { text: 'url or sessionId required for browse_observe', isError: true };
  }

  const res = await crawlerFetch(rt, '/session', {
    method: 'POST',
    body: JSON.stringify({ url, accountKey: rt.accountId }),
  });
  if (!res.ok) {
    return unavailable(String(res.body.error || `session create HTTP ${res.status}`));
  }
  const newId = String(res.body.sessionId || '');
  const observe = asObserve(res.body.observe);
  return {
    text: [
      `Opened browse session ${newId}.`,
      `URL: ${observe?.url || url}`,
      `Actions: ${observe?.actions.length ?? 0}`,
      'Next: browse_act / browse_goal with action ids from this observe; browse_close when finished.',
    ].join('\n'),
    structuredContent: {
      measurementStatus: 'measured',
      sessionId: newId,
      observe,
    },
  };
}

async function browseAct(
  args: Record<string, unknown>,
  rt: BrowserActionRuntime,
): Promise<ToolResult> {
  if (!rt.canUsePaid) {
    return {
      text: 'browse_act requires Agency apiAccess or hosted crawler entitlement / BYOK path.',
      structuredContent: { code: 'PAID_TOOL_FORBIDDEN' },
      isError: true,
    };
  }
  const blocked = await ensureCrawler(rt);
  if (blocked) return blocked;

  const sessionId = requireString(args, 'sessionId');
  const fingerprint = requireString(args, 'fingerprint');
  const actionId = requireString(args, 'actionId');
  if (!sessionId || !fingerprint || !actionId) {
    return { text: 'sessionId, fingerprint, and actionId are required', isError: true };
  }
  const text = typeof args.text === 'string' ? args.text : undefined;

  const res = await crawlerFetch(rt, `/session/${encodeURIComponent(sessionId)}/act`, {
    method: 'POST',
    body: JSON.stringify({ fingerprint, actionId, ...(text !== undefined ? { text } : {}) }),
  });
  if (!res.ok) {
    const code = typeof res.body.code === 'string' ? res.body.code : undefined;
    return {
      text: `browse_act failed: ${String(res.body.error || res.status)}. Re-observe before retrying a mutation.`,
      structuredContent: {
        measurementStatus: 'not_measured',
        code: code || 'ACT_FAILED',
        sessionId,
      },
      isError: true,
    };
  }
  const observe = asObserve(res.body.observe);
  return {
    text: [
      `Acted ${actionId} on session ${sessionId}.`,
      `URL: ${observe?.url || '(unknown)'}`,
      `Actions now: ${observe?.actions.length ?? 0}`,
    ].join('\n'),
    structuredContent: {
      measurementStatus: 'measured',
      sessionId,
      historyEntry: res.body.historyEntry,
      observe,
    },
  };
}

async function browseClose(
  args: Record<string, unknown>,
  rt: BrowserActionRuntime,
): Promise<ToolResult> {
  const sessionId = requireString(args, 'sessionId');
  if (!sessionId) return { text: 'sessionId required', isError: true };
  if (!rt._mesh && !resolveBase(rt)) {
    return unavailable('No paired Luminara Browser node and PATCHRIGHT_URL is not configured');
  }
  const res = await crawlerFetch(rt, `/session/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  });
  if (!res.ok && res.status !== 404) {
    return unavailable(String(res.body.error || `close HTTP ${res.status}`));
  }
  return {
    text: `Closed browse session ${sessionId}.`,
    structuredContent: { measurementStatus: 'measured', sessionId, closed: true },
  };
}

async function browseGoal(
  args: Record<string, unknown>,
  rt: BrowserActionRuntime,
): Promise<ToolResult> {
  if (!rt.canUsePaid) {
    return {
      text: 'browse_goal requires Agency apiAccess or hosted crawler entitlement / BYOK path.',
      structuredContent: { code: 'PAID_TOOL_FORBIDDEN' },
      isError: true,
    };
  }
  const blocked = await ensureCrawler(rt);
  if (blocked) return blocked;

  const goal = requireString(args, 'goal');
  if (!goal) return { text: 'goal required', isError: true };
  const projectId = requireString(args, 'projectId');
  const url = requireString(args, 'url');
  let sessionId = requireString(args, 'sessionId');
  const maxSteps =
    typeof args.maxSteps === 'number' && Number.isFinite(args.maxSteps)
      ? Math.max(1, Math.min(30, Math.floor(args.maxSteps)))
      : 15;
  const checks = parseChecks(args.checks);
  if (!checks) {
    return {
      text: 'browse_goal requires checks (urlIncludes and/or textIncludes and/or titleIncludes). Agent DONE is never proof; independent verifier checks are mandatory.',
      structuredContent: {
        measurementStatus: 'not_measured',
        code: 'VERIFIER_CHECKS_REQUIRED',
      },
      isError: true,
    };
  }

  if (!rt.llmGenerate) {
    return unavailable('No LLM configured for browse_goal (OPENROUTER_API_KEY / provider relay)');
  }

  let observe: ObservePayload | null = null;
  if (!sessionId) {
    if (!url) return { text: 'url or sessionId required for browse_goal', isError: true };
    const created = await crawlerFetch(rt, '/session', {
      method: 'POST',
      body: JSON.stringify({ url, accountKey: rt.accountId }),
    });
    if (!created.ok) {
      return unavailable(String(created.body.error || 'session create failed'));
    }
    sessionId = String(created.body.sessionId || '');
    observe = asObserve(created.body.observe);
  } else {
    const obs = await crawlerFetch(rt, `/session/${encodeURIComponent(sessionId)}/observe`, {
      method: 'POST',
      body: JSON.stringify({ screenshot: false }),
    });
    if (!obs.ok) return unavailable(String(obs.body.error || 'observe failed'));
    observe = asObserve(obs.body.observe);
  }

  if (!observe || !sessionId) {
    return unavailable('No observe payload from crawler');
  }

  const sid = sessionId;
  const writeApproved = args.writeApproved === true;
  const loop = new BrowserActionLoop({
    goal,
    initialPage: observe,
    maxSteps,
    enforceTwoTierPolicy: true,
    writeApproved,
    observe: async () => {
      const res = await crawlerFetch(rt, `/session/${encodeURIComponent(sid)}/observe`, {
        method: 'POST',
        body: JSON.stringify({ screenshot: false }),
      });
      const next = asObserve(res.body.observe);
      if (!res.ok || !next) throw new Error(String(res.body.error || 're-observe failed'));
      return next;
    },
    executeAct: async (request) => {
      const res = await crawlerFetch(rt, `/session/${encodeURIComponent(sid)}/act`, {
        method: 'POST',
        body: JSON.stringify({
          fingerprint: request.fingerprint,
          actionId: request.actionId,
          ...(request.text !== undefined ? { text: request.text } : {}),
        }),
      });
      const next = asObserve(res.body.observe);
      if (!res.ok || !next) {
        const err = new Error(String(res.body.error || 'act failed'));
        (err as Error & { code?: string }).code = String(res.body.code || 'ACT_FAILED');
        throw err;
      }
      return next;
    },
    chooseLlm: rt.llmGenerate,
    fieldLlm: rt.llmGenerate,
  });

  let steps = 0;
  while (steps < maxSteps && loop.state.status !== 'done' && loop.state.status !== 'blocked') {
    // act() inside tick() is what sets status to done/blocked, but TS keeps the
    // while-guard narrowing on loop.state.status across the await. The LoopState
    // returned by tick() carries the full status union, so read it from there.
    const after = await loop.tick();
    steps += 1;
    if (after.decision?.choice === 'DONE' || after.status === 'done') break;
    if (after.decision?.choice === 'BLOCKED' || after.status === 'blocked') break;
  }

  const finalPage = loop.state.page;
  const claimedDone = loop.state.status === 'done';
  const verify = verifyDone({
    goal,
    observe: finalPage,
    checks,
  });
  const goalOverlap = confirmDoneGoalOverlap({ goal, observe: finalPage });
  // Always require substantive verifier + goal overlap before minting measured.
  const verified = verify.ok && goalOverlap.ok;

  const ledger = new ClaimLedger();
  ledger.append({
    text: verified
      ? `Browse goal satisfied under independent checks: ${goal}`
      : `Browse goal not verified: ${goal}`,
    status: verified ? 'measured' : 'not_measured',
    sources: verified
      ? [{ kind: 'verifier', excerpt: JSON.stringify(verify.details).slice(0, 500), url: finalPage.url }]
      : [{ kind: 'browse_observe', url: finalPage.url, excerpt: finalPage.title }],
  });

  const summary = [
    `browse_goal: ${goal}`,
    `session=${sid}`,
    `status=${loop.state.status}`,
    `steps=${loop.state.history.length}`,
    `verifier=${verify.status}`,
    `goalOverlap=${goalOverlap.ok ? 'pass' : 'fail'}`,
    `url=${finalPage.url}`,
  ].join('. ');

  if (projectId && verified) {
    try {
      await rt.appendResearchLog(projectId, summary);
    } catch {
      /* research log is best-effort */
    }
  }

  return {
    text: [
      summary,
      claimedDone && !verified
        ? 'Agent claimed DONE but independent verifier / goal-overlap did not pass; treat as not_verified.'
        : '',
      'Agent DONE is not proof. Prefer verifier status.',
      ...ledger.toVerdictLines(4),
    ]
      .filter(Boolean)
      .join('\n'),
    structuredContent: {
      // Fail closed: only verified => measured. Never "estimated" for failed verify.
      measurementStatus: verified ? 'measured' : 'not_measured',
      sessionId: sid,
      status: loop.state.status,
      history: loop.state.history,
      observe: finalPage,
      verify,
      goalOverlap,
      claimLedger: ledger.toJSON(),
    },
    isError: (loop.state.status === 'blocked' || claimedDone) && !verified,
  };
}

async function browserExtractRecipe(
  args: Record<string, unknown>,
  rt: BrowserActionRuntime,
): Promise<ToolResult> {
  if (!rt._mesh) {
    return unavailable('Pair a Luminara Browser node at /browser to run recipe extraction');
  }
  const blocked = await ensureCrawler(rt);
  if (blocked) return blocked;
  const method = args.repair === true ? 'repair' : 'extract';
  const { projectId: _pid, repair: _rep, ...rpcParams } = args;
  const res = await crawlerFetch(rt, '/rpc', {
    method: 'POST',
    body: JSON.stringify({ method, params: rpcParams }),
  });
  if (!res.ok) {
    return unavailable(String(res.body.error || `recipe ${method} HTTP ${res.status}`));
  }
  return {
    text: `Luminara Browser ${method} completed.`,
    structuredContent: { measurementStatus: 'measured', ...res.body },
  };
}

async function browserSiteBatch(
  args: Record<string, unknown>,
  rt: BrowserActionRuntime,
): Promise<ToolResult> {
  if (!rt.canUsePaid) {
    return {
      text: 'browser_site_batch requires Agency apiAccess or hosted crawler entitlement.',
      structuredContent: { code: 'PAID_TOOL_FORBIDDEN' },
      isError: true,
    };
  }
  if (!rt._mesh) {
    return unavailable('Pair a Luminara Browser node at /browser to run site batches');
  }
  const blocked = await ensureCrawler(rt);
  if (blocked) return blocked;
  const { projectId: _pid, repair: _rep, ...rpcParams } = args;
  const res = await crawlerFetch(rt, '/rpc', {
    method: 'POST',
    body: JSON.stringify({ method: 'scrape', params: rpcParams }),
  });
  if (!res.ok) {
    return unavailable(String(res.body.error || `site batch HTTP ${res.status}`));
  }
  return {
    text: 'Luminara Browser site batch completed.',
    structuredContent: { measurementStatus: 'measured', ...res.body },
  };
}
