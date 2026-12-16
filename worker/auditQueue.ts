/**
 * Agency queued audit runs (W7 / AI Functions P4).
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { billingId, json } from './workerUtils';
import { randomId } from '../services/projects/projectUtils';
import { buildPaidToolRuntime, executePaidTool, suiteCreditsApply } from '../services/tools/registry';
import { getProject } from './projectService';
import { mirrorProjectSnapshot } from './projectHistoryService';
import { sameProjectHost } from '../services/history/snapshotCapture';
import { freezeSignals } from '../services/history/snapshotCompare';
import { startRun, completeRun } from './runProvenance';
import { safePublicUrl, resolvesToPublicAddress, type DohFetch } from './security';
import { HOSTED_PAID_CALL_COST_CENTS, isBudgetHalted, recordCostEvent } from './budgets';

export function isAuditQueueEnabled(env: Env): boolean {
  return String(env.AUDIT_QUEUE_ENABLED || '').toLowerCase() === 'true';
}

export type AuditRunRow = {
  id: string;
  account_id: string;
  project_id: string | null;
  target_url: string;
  status: string;
  result_json: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
};

type AuditJobMessage = {
  runId: string;
  accountId: string;
  targetUrl: string;
  projectId?: string | null;
  /** Run provenance linkage. Optional; provenance is best-effort. */
  parentRunId?: string;
  provenanceRunId?: string;
};

export type EnqueueAuditJobParams = {
  accountId: string;
  targetUrl: string;
  projectId?: string | null;
  /** Parent run (e.g. a sentinel cron tick) this audit was spawned by. */
  parentRunId?: string;
};

function hostFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Insert an audit_runs row, open a 'queued_audit' provenance run, and push the
 * job onto AUDIT_JOBS. Returns null when the queue/DB bindings are missing so
 * callers in KV-only mode keep their previous zero-op behavior.
 */
export async function enqueueAuditJob(
  env: Env,
  params: EnqueueAuditJobParams,
): Promise<{ runId: string; provenanceRunId: string | null } | null> {
  if (!env.DB || !env.AUDIT_JOBS) return null;
  const runId = randomId('aud', 12);
  const now = Date.now();

  await env.DB.prepare(
    `INSERT INTO audit_runs (id, account_id, client_id, domain, focus, status, created_at, completed_at, report_ref, project_id, target_url, result_json, error, updated_at)
     VALUES (?, ?, NULL, ?, 'queued_audit', 'queued', ?, NULL, NULL, ?, ?, NULL, NULL, ?)`,
  )
    .bind(runId, params.accountId, hostFromUrl(params.targetUrl), now, params.projectId ?? null, params.targetUrl, now)
    .run();

  const provenance = await startRun(env, {
    surface: 'queued_audit',
    accountId: params.accountId,
    parentRunId: params.parentRunId,
    wakeReason: params.parentRunId ? 'cron_tick' : 'queue_drain',
    inputPayload: { domain: hostFromUrl(params.targetUrl), focusPresent: true },
  });
  const provenanceRunId = provenance?.runId ?? null;

  const msg: AuditJobMessage = {
    runId,
    accountId: params.accountId,
    targetUrl: params.targetUrl,
    projectId: params.projectId ?? null,
    parentRunId: params.parentRunId,
    provenanceRunId: provenanceRunId ?? undefined,
  };
  await env.AUDIT_JOBS.send(msg);

  return { runId, provenanceRunId };
}

export async function enqueueAuditRun(
  request: Request,
  env: Env,
  user: HostedIdentity,
  opts?: { dohFetcher?: DohFetch },
): Promise<Response> {
  if (!env.DB) return json({ ok: false, error: 'Database unavailable', code: 'NO_DB' }, 503);
  if (!env.AUDIT_JOBS) {
    return json({ ok: false, error: 'AUDIT_JOBS queue binding missing', code: 'NO_QUEUE' }, 503);
  }

  const body = (await request.json().catch(() => ({}))) as {
    targetUrl?: string;
    projectId?: string;
    parentRunId?: string;
  };
  const targetUrl = typeof body.targetUrl === 'string' ? body.targetUrl.trim() : '';
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return json({ ok: false, error: 'targetUrl must be http(s)', code: 'BAD_REQUEST' }, 400);
  }

  const parsedTarget = safePublicUrl(targetUrl);
  if (!parsedTarget) {
    return json(
      {
        ok: false,
        error: 'targetUrl must be a valid public http(s) URL (local hosts, private IPs, and metadata addresses are blocked)',
        code: 'SSRF_BLOCKED',
      },
      400,
    );
  }
  const isPublicTarget = await resolvesToPublicAddress(parsedTarget.hostname, opts?.dohFetcher);
  if (!isPublicTarget) {
    return json(
      {
        ok: false,
        error: 'targetUrl hostname does not resolve to a public address (SSRF blocked)',
        code: 'SSRF_BLOCKED',
      },
      400,
    );
  }

  const accountId = billingId(user);
  // Never trust a client-supplied projectId without account ownership check.
  let projectId: string | null = null;
  if (typeof body.projectId === 'string' && body.projectId.trim()) {
    const owned = await getProject(env, accountId, body.projectId.trim());
    if (!owned) {
      return json(
        { ok: false, error: 'projectId not found for this account', code: 'PROJECT_NOT_FOUND' },
        404,
      );
    }
    projectId = owned.id;
  }

  const parentRunId =
    typeof body.parentRunId === 'string' && body.parentRunId.trim()
      ? body.parentRunId.trim()
      : undefined;

  const enqueued = await enqueueAuditJob(env, { accountId, targetUrl, projectId, parentRunId });
  if (!enqueued) {
    return json({ ok: false, error: 'Database unavailable', code: 'NO_DB' }, 503);
  }

  return json({ ok: true, runId: enqueued.runId, status: 'queued' });
}

export async function getAuditRun(
  env: Env,
  user: HostedIdentity,
  runId: string,
): Promise<Response> {
  if (!env.DB) return json({ ok: false, error: 'Database unavailable' }, 503);
  const accountId = billingId(user);
  const row = await env.DB.prepare(
    `SELECT id, account_id, project_id, target_url, domain, status, result_json, error, created_at, updated_at
     FROM audit_runs WHERE id = ? AND account_id = ?`,
  )
    .bind(runId, accountId)
    .first<AuditRunRow & { domain?: string }>();

  if (!row) return json({ ok: false, error: 'Not found', code: 'NOT_FOUND' }, 404);

  let result: unknown = null;
  if (row.result_json) {
    try {
      result = JSON.parse(row.result_json);
    } catch {
      result = { raw: row.result_json };
    }
  }

  return json({
    ok: true,
    run: {
      id: row.id,
      projectId: row.project_id,
      targetUrl: row.target_url || null,
      domain: row.domain,
      status: row.status,
      result,
      error: row.error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
  });
}

async function markRun(
  env: Env,
  runId: string,
  status: string,
  result: unknown | null,
  error: string | null,
): Promise<void> {
  if (!env.DB) return;
  const now = Date.now();
  const completedAt = status === 'completed' || status === 'failed' ? now : null;
  await env.DB.prepare(
    `UPDATE audit_runs SET status = ?, result_json = ?, error = ?, updated_at = ?, completed_at = COALESCE(?, completed_at) WHERE id = ?`,
  )
    .bind(status, result ? JSON.stringify(result) : null, error, now, completedAt, runId)
    .run();
}

/**
 * Worker-safe v1 audit: domain overview via DFS when projectId present, else not_measured shell.
 */
export async function processAuditJob(
  env: Env,
  msg: AuditJobMessage,
  opts?: { dohFetcher?: DohFetch },
): Promise<void> {
  // Queues can deliver a message twice; a finished run must not pay for its paid call again.
  const existing = env.DB
    ? await env.DB.prepare(`SELECT status FROM audit_runs WHERE id = ?`).bind(msg.runId).first<{ status: string }>()
    : null;
  if (existing?.status === 'completed') return;

  await markRun(env, msg.runId, 'running', null, null);
  let provenanceRunId = msg.provenanceRunId ?? null;
  try {
    const parsedTarget = safePublicUrl(msg.targetUrl);
    if (!parsedTarget) {
      await markRun(env, msg.runId, 'failed', null, 'Target URL failed server-side SSRF validation: private or local host blocked');
      if (provenanceRunId) await completeRun(env, provenanceRunId, 'failed');
      return;
    }
    const isPublic = await resolvesToPublicAddress(parsedTarget.hostname, opts?.dohFetcher);
    if (!isPublic) {
      await markRun(env, msg.runId, 'failed', null, 'Target URL failed server-side SSRF validation: hostname does not resolve to a public address');
      if (provenanceRunId) await completeRun(env, provenanceRunId, 'failed');
      return;
    }

    const host = parsedTarget.hostname.replace(/^www\./, '');
    // Direct queue producers (e.g. the sentinel cron) enqueue without an HTTP
    // pass through enqueueAuditJob, so open the provenance run here instead.
    if (!provenanceRunId) {
      const provenance = await startRun(env, {
        surface: 'queued_audit',
        accountId: msg.accountId,
        parentRunId: msg.parentRunId,
        wakeReason: msg.parentRunId ? 'cron_tick' : 'queue_drain',
        inputPayload: { domain: host, focusPresent: true },
      });
      provenanceRunId = provenance?.runId ?? null;
    }
    let domainOverview: unknown = {
      measurementStatus: 'not_measured',
      code: 'AUDIT_V1_MINIMAL',
      domain: host,
    };

    // Same budget gate and metering as MCP callTool: a hard-stopped account spends nothing,
    // and every successful hosted paid call lands one cost event.
    const now = Date.now();
    if (msg.projectId && (await isBudgetHalted(env, msg.accountId, now))) {
      domainOverview = { measurementStatus: 'not_measured', code: 'BUDGET_HALTED', domain: host };
    } else if (msg.projectId) {
      const rt = buildPaidToolRuntime({
        env,
        accountId: msg.accountId,
        canUsePaid: true,
        dataForSeoCredential: null,
        author: 'oracle',
      });
      const toolResult = await executePaidTool(
        'get_domain_overview',
        { projectId: msg.projectId, domain: host },
        rt,
      );
      domainOverview = toolResult.structuredContent || { text: toolResult.text };
      if (suiteCreditsApply(toolResult)) {
        await recordCostEvent(env, {
          accountId: msg.accountId,
          toolName: 'get_domain_overview',
          billedCents: HOSTED_PAID_CALL_COST_CENTS,
          projectId: msg.projectId,
          creditClass: 'paid',
          source: 'credit_class',
          runId: provenanceRunId,
          now,
        }).catch((err) => console.error('[budgets] queued audit recordCostEvent failed:', err));
      }
    }

    const result = {
      targetUrl: msg.targetUrl,
      domain: host,
      measurementStatus:
        (domainOverview as { measurementStatus?: string })?.measurementStatus || 'not_measured',
      domainOverview,
      notes:
        'v1 Worker audit: reduced graph. Full CrewOrchestrator port is incremental; missing nodes stay not_measured.',
      ...(provenanceRunId ? { provenance: { runId: provenanceRunId } } : {}),
    };
    await markRun(env, msg.runId, 'completed', result, null);
    if (msg.projectId && result.measurementStatus !== 'measured') {
      const project = await getProject(env, msg.accountId, msg.projectId);
      if (project && sameProjectHost(project.domain, host)) {
        await mirrorProjectSnapshot(env, msg.accountId, {
          projectId: msg.projectId,
          kind: 'audit',
          measuredAt: Date.now(),
          sourceRef: msg.runId,
          signals: freezeSignals({
            measurementStatus: 'not_measured',
            metric: 'none',
            score: null,
            engines: [],
            notes: [],
          }),
        });
      }
    }
    if (provenanceRunId) await completeRun(env, provenanceRunId, 'completed');
  } catch (e) {
    await markRun(
      env,
      msg.runId,
      'failed',
      null,
      e instanceof Error ? e.message : 'Audit job failed',
    );
    if (provenanceRunId) await completeRun(env, provenanceRunId, 'failed');
  }
}

export async function processAuditQueueBatch(
  batch: MessageBatch<AuditJobMessage>,
  env: Env,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await processAuditJob(env, message.body);
      message.ack();
    } catch (e) {
      console.error('[auditQueue] job failed', e);
      message.retry();
    }
  }
}
