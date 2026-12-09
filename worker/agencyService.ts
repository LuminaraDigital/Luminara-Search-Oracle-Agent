/**
 * Track MK-4 agency: client approver, two-step sign-off and the portfolio view.
 * Plan: docs/plans/digital-marketing-suite.md section 6 (MK-4).
 *
 * Rules, in the order the code enforces them:
 * 1. MK_AGENCY_ENABLED must be on for every agency action.
 * 2. A client approver is an active client_viewer row with client_approver = 1, for that one client.
 *    Pending invites grant nothing. Another client's project reads as "not found".
 * 3. The client's saved rule decides which steps must approve: staff, client, or staff then client.
 * 4. Each step is recorded against the request's body hash. Any edit to the asset changes the hash, so
 *    the request can no longer be approved and the recorded steps are removed.
 * 5. The request flips to `approved` only when every required step has approved. MK-3 then spends it
 *    once, exactly as before (single use, 30 minutes, hash matched).
 * Nothing here accepts an API key or an MCP token: the routes run behind session auth.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { billingId } from './workerUtils';
import { getProjectById } from './projectService';
import { membershipsForUser, workspaceForAccount, normalizeEmail } from './clientWorkspace';
import { getOwnedPublishRequest, decidePublishRequest, type PublishApprovalArgs } from './mcpGovernance';
import {
  assetBodyHash,
  canApprovePublish,
  verifyFreshForApproval,
  type PublishDeps,
  type PublishFailure,
} from './publishService';
import {
  APPROVAL_MODES,
  agencyEnabled,
  approvalModeFor,
  requiredSteps,
  voidPendingSteps,
  type ApprovalMode,
  type ApprovalStep,
} from './agencyPolicy';

export const MAX_NOTE_CHARS = 500;

const fail = (status: number, code: string, error: string): PublishFailure => ({ ok: false, status, code, error });

type Actor = { step: ApprovalStep; accountId: string; clientId: string | null };

/**
 * Which step this person can act on for this project, or a refusal. Owner and granted staff act as
 * `staff`; an active client approver for this project's client acts as `client`. Anyone outside the
 * workspace, or a client login for another client, gets the same 404 as a missing project.
 */
async function actorFor(
  env: Env,
  user: HostedIdentity,
  project: { id: string; accountId: string; clientId?: string | null },
): Promise<{ ok: true; actor: Actor } | PublishFailure> {
  const accountId = project.accountId;
  if (await canApprovePublish(env, user, accountId)) {
    return { ok: true, actor: { step: 'staff', accountId, clientId: project.clientId ?? null } };
  }
  const member = (await membershipsForUser(env, user.id)).find(
    (m) => m.accountId === accountId && (m.role === 'staff' || m.role === 'client_viewer'),
  );
  if (!member) return fail(404, 'NOT_FOUND', 'Project not found');
  if (member.role === 'client_viewer') {
    if (member.clientId !== (project.clientId ?? null)) return fail(404, 'NOT_FOUND', 'Project not found');
    if (member.clientApprover) return { ok: true, actor: { step: 'client', accountId, clientId: member.clientId } };
  }
  return fail(403, 'NOT_APPROVER', 'You are not an approver for this client.');
}

type StepRow = { step: ApprovalStep; decision: 'approved' | 'rejected'; decided_by: string; note: string | null; body_hash: string; decided_at: number };

async function stepRows(env: Env, accountId: string, requestId: string): Promise<StepRow[]> {
  const res = await env.DB!.prepare(
    `SELECT step, decision, decided_by, note, body_hash, decided_at FROM publish_approval_steps WHERE request_id = ? AND account_id = ?`,
  )
    .bind(requestId, accountId)
    .all<StepRow>();
  return res.results ?? [];
}

async function recordStep(
  env: Env,
  p: { accountId: string; requestId: string; step: ApprovalStep; decision: 'approved' | 'rejected'; userId: string; note: string | null; bodyHash: string },
): Promise<void> {
  await env.DB!.prepare(
    `INSERT OR REPLACE INTO publish_approval_steps (request_id, account_id, step, decision, decided_by, note, body_hash, decided_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(p.requestId, p.accountId, p.step, p.decision, p.userId, p.note, p.bodyHash, Date.now())
    .run();
}

export type AgencyDecision =
  | { ok: true; status: 'approved' | 'denied' | 'waiting'; waitingFor?: ApprovalStep; accountId: string }
  | PublishFailure;

/** Approve or reject one step of a publish request. `reject` takes an optional note. */
export async function decideAgencyApproval(
  env: Env,
  deps: PublishDeps,
  input: {
    user: HostedIdentity;
    projectId: string;
    requestId: string;
    decision: 'approve' | 'reject';
    seenBodyHash?: string;
    note?: string;
  },
): Promise<AgencyDecision> {
  if (!agencyEnabled(env)) return fail(403, 'AGENCY_DISABLED', 'Agency approvals are not enabled.');
  if (!env.DB) return fail(503, 'NO_DATABASE', 'Database unavailable');
  const project = await getProjectById(env, input.projectId);
  if (!project) return fail(404, 'NOT_FOUND', 'Project not found');
  const who = await actorFor(env, input.user, project);
  if (!who.ok) return who;
  const { actor } = who;
  const accountId = actor.accountId;
  const mode = await approvalModeFor(env, accountId, project.id);
  const steps = requiredSteps(mode);
  if (!steps.includes(actor.step)) {
    return fail(403, 'STEP_NOT_ALLOWED', actor.step === 'staff' ? 'This client signs off themselves. Staff do not approve it.' : 'This client does not use a client approver.');
  }
  const row = await getOwnedPublishRequest(env, input.requestId, accountId);
  if (!row || row.project_id !== project.id) return fail(404, 'NOT_FOUND', 'Publish request not found');
  if (row.status !== 'pending') return fail(409, 'ALREADY_DECIDED', 'Already decided');
  const note = (input.note ?? '').trim().slice(0, MAX_NOTE_CHARS) || null;

  let stored: PublishApprovalArgs;
  try {
    stored = JSON.parse(row.args_json) as PublishApprovalArgs;
  } catch {
    return fail(409, 'BAD_REQUEST_ROW', 'This request cannot be decided.');
  }

  if (input.decision === 'reject') {
    // Any required approver can reject, with a note. A reject ends the request.
    const ok = await decidePublishRequest(env, row.id, accountId, input.user.id, 'denied');
    if (!ok) return fail(409, 'UPDATE_FAILED', 'Could not update the request');
    await recordStep(env, { accountId, requestId: row.id, step: actor.step, decision: 'rejected', userId: input.user.id, note, bodyHash: stored.bodyHash });
    return { ok: true, status: 'denied', accountId };
  }

  const fresh = await verifyFreshForApproval(env, deps, accountId, row, input.seenBodyHash);
  if (!fresh.ok) {
    if (fresh.code === 'ASSET_CHANGED') {
      // An edit voids every approval already given for this request.
      await env.DB.prepare(`DELETE FROM publish_approval_steps WHERE request_id = ? AND account_id = ?`).bind(row.id, accountId).run();
    }
    return fresh;
  }

  const existing = await stepRows(env, accountId, row.id);
  const valid = existing.filter((s) => s.decision === 'approved' && s.body_hash === stored.bodyHash);
  if (actor.step === 'client' && mode === 'both' && !valid.some((s) => s.step === 'staff')) {
    return fail(409, 'STAFF_FIRST', 'Staff approve first. The client approver signs off after that.');
  }
  await recordStep(env, { accountId, requestId: row.id, step: actor.step, decision: 'approved', userId: input.user.id, note: null, bodyHash: stored.bodyHash });
  const done = new Set<ApprovalStep>([actor.step, ...valid.map((s) => s.step)]);
  const missing = steps.find((s) => !done.has(s));
  if (missing) return { ok: true, status: 'waiting', waitingFor: missing, accountId };
  const ok = await decidePublishRequest(env, row.id, accountId, input.user.id, 'approved');
  return ok ? { ok: true, status: 'approved', accountId } : fail(409, 'UPDATE_FAILED', 'Could not update the request');
}

export type PendingApproval = {
  requestId: string;
  assetId: string;
  title: string;
  bodyMd: string;
  bodyHash: string;
  scheduledFor: number | null;
  expiresAt: number;
  mode: ApprovalMode;
  steps: Array<{ step: ApprovalStep; state: 'approved' | 'waiting' }>;
  /** True when this person's step is open right now. */
  canDecide: boolean;
};

/** Pending publish requests for one project, for a person who may see the project. */
export async function listPendingApprovals(
  env: Env,
  user: HostedIdentity,
  projectId: string,
): Promise<{ ok: true; yourStep: ApprovalStep | null; mode: ApprovalMode; pending: PendingApproval[] } | PublishFailure> {
  if (!agencyEnabled(env)) return fail(403, 'AGENCY_DISABLED', 'Agency approvals are not enabled.');
  if (!env.DB) return fail(503, 'NO_DATABASE', 'Database unavailable');
  const project = await getProjectById(env, projectId);
  if (!project) return fail(404, 'NOT_FOUND', 'Project not found');
  const who = await actorFor(env, user, project);
  if (!who.ok) {
    // A client login with no approver flag, or staff without the grant, may look but not decide.
    if (who.status === 403) {
      const mode = await approvalModeFor(env, project.accountId, project.id);
      return { ok: true, yourStep: null, mode, pending: await pendingFor(env, project.accountId, project.id, mode, null, user.id) };
    }
    return who;
  }
  const mode = await approvalModeFor(env, project.accountId, project.id);
  const yourStep = requiredSteps(mode).includes(who.actor.step) ? who.actor.step : null;
  return { ok: true, yourStep, mode, pending: await pendingFor(env, project.accountId, project.id, mode, yourStep, user.id) };
}

async function pendingFor(
  env: Env,
  accountId: string,
  projectId: string,
  mode: ApprovalMode,
  yourStep: ApprovalStep | null,
  userId: string,
): Promise<PendingApproval[]> {
  const res = await env.DB!.prepare(
    `SELECT id, args_json, expires_at FROM mcp_action_requests
     WHERE user_id = ? AND project_id = ? AND kind = 'publish' AND status = 'pending' AND expires_at > ?
     ORDER BY created_at DESC LIMIT 20`,
  )
    .bind(accountId, projectId, Date.now())
    .all<{ id: string; args_json: string; expires_at: number }>();
  const out: PendingApproval[] = [];
  for (const r of res.results ?? []) {
    let stored: PublishApprovalArgs;
    try {
      stored = JSON.parse(r.args_json) as PublishApprovalArgs;
    } catch {
      continue;
    }
    const asset = await env.DB!.prepare(`SELECT title, body_md FROM prepared_assets WHERE id = ? AND account_id = ?`)
      .bind(stored.assetId, accountId)
      .first<{ title: string; body_md: string }>();
    if (!asset) continue;
    // An edited asset no longer matches what was requested: it cannot be approved, so it is not listed.
    if ((await assetBodyHash(asset.title, asset.body_md)) !== stored.bodyHash) continue;
    const steps = (await stepRows(env, accountId, r.id)).filter((s) => s.decision === 'approved' && s.body_hash === stored.bodyHash);
    const stepState = requiredSteps(mode).map((step) => {
      const hit = steps.find((s) => s.step === step);
      return { step, state: hit ? ('approved' as const) : ('waiting' as const) };
    });
    const mine = yourStep ? stepState.find((s) => s.step === yourStep) : null;
    const staffDone = stepState.find((s) => s.step === 'staff')?.state === 'approved';
    const canDecide =
      Boolean(mine) &&
      mine!.state === 'waiting' &&
      !(yourStep === 'client' && mode === 'both' && !staffDone) &&
      !steps.some((s) => s.decided_by === userId && s.step === yourStep);
    out.push({
      requestId: r.id,
      assetId: stored.assetId,
      title: asset.title,
      bodyMd: asset.body_md,
      bodyHash: stored.bodyHash,
      scheduledFor: stored.scheduledFor,
      expiresAt: r.expires_at,
      mode,
      steps: stepState,
      canDecide,
    });
  }
  return out;
}

/** Owner only: choose who signs off for one client. Client or both needs an active client approver first. */
export async function setApprovalPolicy(
  env: Env,
  user: HostedIdentity,
  input: { clientId: string; mode: string },
): Promise<{ ok: true; mode: ApprovalMode } | PublishFailure> {
  if (!agencyEnabled(env)) return fail(403, 'AGENCY_DISABLED', 'Agency approvals are not enabled.');
  if (!env.DB) return fail(503, 'NO_DATABASE', 'Database unavailable');
  const own = billingId(user);
  const workspace = await workspaceForAccount(env, own);
  if (!workspace) return fail(403, 'NOT_OWNER', 'Only the workspace owner can change this.');
  const mode = APPROVAL_MODES.find((m) => m === input.mode);
  if (!mode) return fail(400, 'BAD_MODE', 'mode must be staff, client or both.');
  const clientId = input.clientId.trim().slice(0, 80);
  const known = await env.DB.prepare(`SELECT 1 AS ok FROM projects WHERE account_id = ? AND client_id = ? LIMIT 1`).bind(own, clientId).first();
  if (!clientId || !known) return fail(404, 'NOT_FOUND', 'Client not found');
  if (mode !== 'staff') {
    const approver = await env.DB.prepare(
      `SELECT 1 AS ok FROM client_workspace_members
       WHERE workspace_id = ? AND client_id = ? AND role = 'client_viewer' AND client_approver = 1 AND status = 'active' LIMIT 1`,
    )
      .bind(workspace.id, clientId)
      .first();
    if (!approver) return fail(409, 'NO_CLIENT_APPROVER', 'Invite a client approver and wait for them to accept before asking for client sign-off.');
  }
  await env.DB.prepare(
    `INSERT INTO client_approval_policies (workspace_id, account_id, client_id, mode, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(workspace_id, client_id) DO UPDATE SET mode = excluded.mode, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  )
    .bind(workspace.id, own, clientId, mode, user.id, Date.now())
    .run();
  // A changed rule starts every waiting request over: steps given under the old rule do not carry across.
  await voidPendingSteps(env, own, clientId);
  return { ok: true, mode };
}

/** Owner only: turn the approver flag on or off for a client login (or a pending invite). */
export async function setClientApprover(
  env: Env,
  user: HostedIdentity,
  input: { email: string; allowed: boolean },
): Promise<{ ok: true } | PublishFailure> {
  if (!agencyEnabled(env)) return fail(403, 'AGENCY_DISABLED', 'Agency approvals are not enabled.');
  if (!env.DB) return fail(503, 'NO_DATABASE', 'Database unavailable');
  const workspace = await workspaceForAccount(env, billingId(user));
  const email = normalizeEmail(input.email);
  if (!workspace || !email) return fail(403, 'NOT_OWNER', 'Only the workspace owner can change this.');
  const member = await env.DB.prepare(
    `SELECT user_id, client_id FROM client_workspace_members WHERE workspace_id = ? AND lower(email) = ? AND role = 'client_viewer'`,
  )
    .bind(workspace.id, email)
    .first<{ user_id: string | null; client_id: string | null }>();
  if (member?.user_id && member.client_id && !input.allowed) {
    await voidPendingSteps(env, workspace.accountId, member.client_id, member.user_id);
  }
  const res = await env.DB.prepare(
    `UPDATE client_workspace_members SET client_approver = ? WHERE workspace_id = ? AND lower(email) = ? AND role = 'client_viewer'`,
  )
    .bind(input.allowed ? 1 : 0, workspace.id, email)
    .run();
  if (Number(res.meta?.changes ?? 0) === 0) return fail(404, 'NOT_FOUND', 'No client login with that email');
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Portfolio
// ---------------------------------------------------------------------------

export type PortfolioClient = {
  clientId: string;
  name: string;
  domain: string;
  /** The project to open to review or approve this client's items. */
  projectId: string;
  projects: number;
  approvalMode: ApprovalMode;
  decision: { title: string; weekKey: string; prepareStatus: string } | null;
  assetsReady: number;
  waitingApproval: number;
  scheduled: number;
  handedOff: number;
  published: number;
  proof: { measurement: 'not_measured' } | { measurement: 'measured'; readings: Array<{ label: string; value: string; measuredAt: number }> };
};

type ProjectLite = { id: string; client_id: string | null; name: string; domain: string };

/**
 * TODO(MK-P): read the latest proof-report readings per project once the MK-P tables
 * (migrations/0062_mk_proof_snapshots.sql, PR #482) are on this branch. Until then every client reads
 * "not measured", which is the honest answer and never a made-up zero.
 */
export async function latestProofReadings(
  _env: Env,
  _accountId: string,
  _projectIds: string[],
): Promise<Map<string, Array<{ label: string; value: string; measuredAt: number }>>> {
  return new Map();
}

async function countsBy(env: Env, sql: string, binds: unknown[]): Promise<Map<string, Record<string, number>>> {
  const res = await env.DB!.prepare(sql).bind(...binds).all<Record<string, unknown>>();
  const out = new Map<string, Record<string, number>>();
  for (const r of res.results ?? []) {
    const key = String(r.project_id ?? '');
    const cur = out.get(key) ?? {};
    for (const [k, v] of Object.entries(r)) if (k !== 'project_id') cur[k] = (cur[k] ?? 0) + Number(v ?? 0);
    out.set(key, cur);
  }
  return out;
}

async function portfolioForAccount(env: Env, accountId: string, clientId: string | null): Promise<PortfolioClient[]> {
  const projects = (
    await env.DB!.prepare(
      `SELECT id, client_id, name, domain FROM projects WHERE account_id = ?${clientId ? ' AND client_id = ?' : ''} ORDER BY updated_at DESC LIMIT 200`,
    )
      .bind(...(clientId ? [accountId, clientId] : [accountId]))
      .all<ProjectLite>()
  ).results ?? [];
  if (projects.length === 0) return [];
  const now = Date.now();
  const assets = await countsBy(
    env,
    `SELECT project_id, COUNT(*) AS ready FROM prepared_assets WHERE account_id = ? AND status = 'ready' AND project_id IS NOT NULL GROUP BY project_id`,
    [accountId],
  );
  const waiting = await countsBy(
    env,
    `SELECT project_id, COUNT(*) AS waiting FROM mcp_action_requests
     WHERE user_id = ? AND kind = 'publish' AND status = 'pending' AND expires_at > ? AND project_id IS NOT NULL GROUP BY project_id`,
    [accountId, now],
  );
  const pubs = await countsBy(
    env,
    `SELECT project_id,
        SUM(CASE WHEN status = 'handed_off' AND scheduled_for IS NOT NULL AND scheduled_for > ? THEN 1 ELSE 0 END) AS scheduled,
        SUM(CASE WHEN status = 'handed_off' AND (scheduled_for IS NULL OR scheduled_for <= ?) THEN 1 ELSE 0 END) AS handed_off,
        SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) AS published
     FROM asset_publications WHERE account_id = ? GROUP BY project_id`,
    [now, now, accountId],
  );
  const decisionRows = (
    await env.DB!.prepare(
      `SELECT project_id, domain, title, week_key, prepare_status FROM weekly_decisions
       WHERE account_id = ? AND status = 'open' ORDER BY updated_at DESC LIMIT 400`,
    )
      .bind(accountId)
      .all<{ project_id: string | null; domain: string; title: string; week_key: string; prepare_status: string }>()
  ).results ?? [];
  const proof = await latestProofReadings(env, accountId, projects.map((p) => p.id));

  const grouped = new Map<string, PortfolioClient>();
  for (const p of projects) {
    const key = p.client_id || p.id;
    const decision = decisionRows.find((d) => d.project_id === p.id) ?? decisionRows.find((d) => !d.project_id && d.domain === p.domain);
    const readings = proof.get(p.id) ?? [];
    const current = grouped.get(key);
    const add = (c: PortfolioClient) => {
      c.assetsReady += assets.get(p.id)?.ready ?? 0;
      c.waitingApproval += waiting.get(p.id)?.waiting ?? 0;
      c.scheduled += pubs.get(p.id)?.scheduled ?? 0;
      c.handedOff += pubs.get(p.id)?.handed_off ?? 0;
      c.published += pubs.get(p.id)?.published ?? 0;
      if (!c.decision && decision) c.decision = { title: decision.title, weekKey: decision.week_key, prepareStatus: decision.prepare_status };
      if (readings.length > 0) {
        c.proof = { measurement: 'measured', readings: [...(c.proof.measurement === 'measured' ? c.proof.readings : []), ...readings] };
      }
    };
    if (current) {
      current.projects += 1;
      add(current);
      continue;
    }
    const mode = await approvalModeFor(env, accountId, p.id);
    const fresh: PortfolioClient = {
      clientId: p.client_id || '',
      name: p.name,
      domain: p.domain,
      projectId: p.id,
      projects: 1,
      approvalMode: mode,
      decision: null,
      assetsReady: 0,
      waitingApproval: 0,
      scheduled: 0,
      handedOff: 0,
      published: 0,
      proof: { measurement: 'not_measured' },
    };
    add(fresh);
    grouped.set(key, fresh);
  }
  return [...grouped.values()];
}

/**
 * One list across the clients this person may see. The owner and staff see every client of the
 * workspaces they belong to; a client approver sees only their own client. A plain client login and a
 * pending invite see nothing.
 */
export async function portfolioFor(
  env: Env,
  user: HostedIdentity,
): Promise<{ ok: true; clients: PortfolioClient[] } | PublishFailure> {
  if (!agencyEnabled(env)) return fail(403, 'AGENCY_DISABLED', 'Agency portfolio is not enabled.');
  if (!env.DB) return fail(503, 'NO_DATABASE', 'Database unavailable');
  const own = billingId(user);
  const scopes: Array<{ accountId: string; clientId: string | null }> = [];
  if (await workspaceForAccount(env, own)) scopes.push({ accountId: own, clientId: null });
  for (const m of await membershipsForUser(env, user.id)) {
    if (m.accountId === own) continue;
    if (m.role === 'staff') scopes.push({ accountId: m.accountId, clientId: null });
    else if (m.role === 'client_viewer' && m.clientApprover && m.clientId) scopes.push({ accountId: m.accountId, clientId: m.clientId });
  }
  const clients: PortfolioClient[] = [];
  for (const scope of scopes) clients.push(...(await portfolioForAccount(env, scope.accountId, scope.clientId)));
  return { ok: true, clients };
}
