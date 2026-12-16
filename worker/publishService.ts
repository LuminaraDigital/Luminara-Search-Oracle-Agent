/**
 * Track MK-3 approved publish: request, approve, execute and cancel (WordPress first).
 * Plan: docs/plans/digital-marketing-suite.md section 8.
 *
 * Safety rules, in the order the code enforces them:
 * 1. MK_PUBLISH_ENABLED must be on, or new publishes are refused.
 * 2. The asset must be `ready`, assigned to this project and channel, and pass the asset check at
 *    approval time and again at publish time. With no checker wired the default checker blocks.
 * 3. An approval is bound to a hash of {assetId, bodyHash, target, connectionId, scheduledFor}. Any edit
 *    to the text, title, schedule, destination or connection changes the hash, so the approval no longer fits.
 * 4. The approval is spent before the remote call (single use, 30-minute TTL).
 * 5. The effect ledger runs in noTakeover mode: no database means no publish, and a stale lease means
 *    `unknown`, never a retry.
 * 6. finalizeExternalEffect runs only after a 2xx that carries a remote id.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import {
  consumePublishApproval,
  createPublishRequest,
  decidePublishRequest,
  getOwnedPublishRequest,
  hashToolArgs,
  type PublishApprovalArgs,
} from './mcpGovernance';
import { checkOrRecordExternalEffect, finalizeExternalEffect, markExternalEffect } from './externalEffectsService';
import { getConnectionWithSecret } from './connectorVault';
import {
  createWordPressPost,
  checkWordPressSite,
  decodeWpSecret,
  MAX_CONTENT,
  MAX_TITLE,
  markdownToHtml,
  revertWordPressPostToDraft,
  type WpCredentials,
  type WpDeps,
} from './wordpressPublish';
import { billingId, sha256Hex } from './workerUtils';
import { flagEnabled } from './preprodFlags';
import { approvalModeFor, signoffSatisfied } from './agencyPolicy';

export const PUBLISH_TARGET_WORDPRESS = 'wordpress';
/** A schedule must be at least this far ahead when it is requested. */
const MIN_SCHEDULE_LEAD_MS = 5 * 60 * 1000;

export type AssetCheckInput = {
  accountId: string;
  projectId: string;
  assetId: string;
  title: string;
  bodyMd: string;
  channel: string;
  stage: 'approval' | 'publish';
};
export type AssetCheckResult = { ok: true } | { ok: false; reasons: string[] };
/** The MK-1 asset check (services/marketing/checkAsset.ts on feat/mk-1-brand-kit-asset-check) plugs in here. */
export type AssetChecker = (input: AssetCheckInput) => Promise<AssetCheckResult>;

/** Used when nothing is wired: publishing stays closed rather than skipping the check. */
export const failClosedChecker: AssetChecker = async () => ({
  ok: false,
  reasons: ['The brand and claims check is not connected yet, so nothing can be published.'],
});

export type PublishDeps = { check?: AssetChecker; wp?: WpDeps };

export type PublishFailure = { ok: false; status: number; code: string; error: string; reasons?: string[] };
const fail = (status: number, code: string, error: string, reasons?: string[]): PublishFailure => ({
  ok: false,
  status,
  code,
  error,
  ...(reasons ? { reasons } : {}),
});

export function publishEnabled(env: Env): boolean {
  return flagEnabled(env.MK_PUBLISH_ENABLED);
}

type AssetRow = {
  id: string;
  title: string;
  body_md: string;
  status: string;
  project_id: string | null;
  channel: string | null;
  scheduled_for: number | null;
};

async function loadAsset(env: Env, accountId: string, assetId: string): Promise<AssetRow | null> {
  if (!env.DB || !assetId) return null;
  return env.DB.prepare(
    `SELECT id, title, body_md, status, project_id, channel, scheduled_for
     FROM prepared_assets WHERE id = ? AND account_id = ?`,
  )
    .bind(assetId, accountId)
    .first<AssetRow>();
}

/** Hash of exactly what the owner reads on the approve card: the title and the body text. */
export function assetBodyHash(title: string, bodyMd: string): Promise<string> {
  return sha256Hex(`luminara-publish-body:${JSON.stringify({ title, bodyMd })}`);
}

async function approvalArgsFor(asset: AssetRow, connectionId: string): Promise<PublishApprovalArgs> {
  return {
    assetId: asset.id,
    bodyHash: await assetBodyHash(asset.title, asset.body_md),
    target: PUBLISH_TARGET_WORDPRESS,
    connectionId,
    scheduledFor: asset.scheduled_for ?? null,
  };
}

async function credentialsFor(
  env: Env,
  accountId: string,
  connectionId: string,
  projectId: string,
): Promise<{ creds: WpCredentials; externalId: string } | null> {
  const conn = await getConnectionWithSecret(env, accountId, connectionId);
  if (!conn || conn.summary.provider !== 'wordpress' || conn.summary.projectId !== projectId) return null;
  const secret = decodeWpSecret(conn.secret);
  if (!secret) return null;
  return {
    creds: { base: conn.summary.externalId, username: secret.username, appPassword: secret.appPassword },
    externalId: conn.summary.externalId,
  };
}

/** Owner of the account, or staff the owner explicitly granted. client_viewer never approves. */
export async function canApprovePublish(env: Env, user: HostedIdentity, accountId: string): Promise<boolean> {
  if (billingId(user) === accountId) return true;
  if (!env.DB) return false;
  const row = await env.DB.prepare(
    `SELECT 1 AS ok FROM client_workspace_members m
     JOIN client_workspaces w ON w.id = m.workspace_id
     WHERE m.user_id = ? AND w.account_id = ? AND m.role = 'staff' AND m.status = 'active' AND m.publish_approver = 1
     LIMIT 1`,
  )
    .bind(user.id, accountId)
    .first();
  return Boolean(row);
}

/** Shared preconditions for request and approve: the asset as it is right now, ready to publish. */
async function readyAsset(
  env: Env,
  deps: PublishDeps,
  accountId: string,
  projectId: string,
  assetId: string,
  connectionId: string,
  stage: AssetCheckInput['stage'],
): Promise<{ ok: true; asset: AssetRow; args: PublishApprovalArgs; site: string } | PublishFailure> {
  const asset = await loadAsset(env, accountId, assetId);
  if (!asset) return fail(404, 'ASSET_NOT_FOUND', 'Asset not found');
  if (asset.status !== 'ready') return fail(409, 'ASSET_NOT_READY', 'Mark the asset ready before publishing it.');
  if (asset.project_id !== projectId || asset.channel !== PUBLISH_TARGET_WORDPRESS) {
    return fail(409, 'ASSET_NOT_ASSIGNED', 'Assign the asset to this project and to WordPress first.');
  }
  const connection = await credentialsFor(env, accountId, connectionId, projectId);
  if (!connection) return fail(404, 'CONNECTION_NOT_FOUND', 'Connection not found');
  const verdict = await (deps.check ?? failClosedChecker)({
    accountId,
    projectId,
    assetId,
    title: asset.title,
    bodyMd: asset.body_md,
    channel: PUBLISH_TARGET_WORDPRESS,
    stage,
  });
  if (!verdict.ok) return fail(422, 'ASSET_CHECK_FAILED', 'The asset did not pass the check.', verdict.reasons);
  return { ok: true, asset, args: await approvalArgsFor(asset, connectionId), site: connection.externalId };
}

export type PublishPreview = {
  assetId: string;
  title: string;
  bodyMd: string;
  bodyHash: string;
  target: string;
  site: string;
  scheduledFor: number | null;
  /** What WordPress receives: a draft, or a post WordPress itself schedules. Never live. */
  result: 'draft' | 'scheduled';
};

export async function requestPublish(
  env: Env,
  deps: PublishDeps,
  input: { accountId: string; projectId: string; assetId: string; connectionId: string; now?: number },
): Promise<{ ok: true; requestId: string; expiresAt: number; preview: PublishPreview } | PublishFailure> {
  if (!publishEnabled(env)) return fail(403, 'PUBLISH_DISABLED', 'Publishing is not enabled.');
  if (!env.DB) return fail(503, 'NO_DATABASE', 'Database unavailable');
  const ready = await readyAsset(env, deps, input.accountId, input.projectId, input.assetId, input.connectionId, 'approval');
  if (!ready.ok) return ready;
  if (ready.asset.title.length > MAX_TITLE || markdownToHtml(ready.asset.body_md).length > MAX_CONTENT) {
    return fail(422, 'ASSET_TOO_LONG', `The title must be at most ${MAX_TITLE} characters and the body short enough to send whole. Shorten it so nothing is cut off.`);
  }
  const now = input.now ?? Date.now();
  if (ready.args.scheduledFor !== null && ready.args.scheduledFor < now + MIN_SCHEDULE_LEAD_MS) {
    return fail(409, 'SCHEDULE_TOO_SOON', 'Pick a time at least five minutes from now, or clear the schedule to send a draft.');
  }
  const created = await createPublishRequest(env, { accountId: input.accountId, projectId: input.projectId, args: ready.args });
  if (!created) return fail(500, 'REQUEST_FAILED', 'Could not create the approval request.');
  return {
    ok: true,
    requestId: created.id,
    expiresAt: created.expiresAt,
    preview: {
      assetId: ready.asset.id,
      title: ready.asset.title,
      bodyMd: ready.asset.body_md,
      bodyHash: ready.args.bodyHash,
      target: PUBLISH_TARGET_WORDPRESS,
      site: ready.site,
      scheduledFor: ready.args.scheduledFor,
      result: ready.args.scheduledFor === null ? 'draft' : 'scheduled',
    },
  };
}

export async function decidePublish(
  env: Env,
  deps: PublishDeps,
  input: {
    accountId: string;
    user: HostedIdentity;
    requestId: string;
    decision: 'approve' | 'deny';
    /** The hash the approver's screen showed. Must still match the stored asset. */
    seenBodyHash?: string;
  },
): Promise<{ ok: true; status: 'approved' | 'denied' } | PublishFailure> {
  if (!env.DB) return fail(503, 'NO_DATABASE', 'Database unavailable');
  if (!(await canApprovePublish(env, input.user, input.accountId))) {
    return fail(403, 'NOT_APPROVER', 'Only the account owner, or staff the owner has allowed, can decide a publish.');
  }
  const row = await getOwnedPublishRequest(env, input.requestId, input.accountId);
  if (!row) return fail(404, 'NOT_FOUND', 'Publish request not found');
  if (row.status !== 'pending') return fail(409, 'ALREADY_DECIDED', 'Already decided');
  if (input.decision === 'deny') {
    const ok = await decidePublishRequest(env, row.id, input.accountId, input.user.id, 'denied');
    return ok ? { ok: true, status: 'denied' } : fail(409, 'UPDATE_FAILED', 'Could not update the request');
  }
  // MK-4: a client with a sign-off rule is approved through /agency/approvals, never by staff alone here.
  if ((await approvalModeFor(env, input.accountId, row.project_id)) !== 'staff') {
    return fail(409, 'USE_AGENCY_APPROVAL', 'This client has a sign-off rule. Approve it from the agency approvals list.');
  }
  const fresh = await verifyFreshForApproval(env, deps, input.accountId, row, input.seenBodyHash);
  if (!fresh.ok) return fresh;
  const ok = await decidePublishRequest(env, row.id, input.accountId, input.user.id, 'approved');
  return ok ? { ok: true, status: 'approved' } : fail(409, 'UPDATE_FAILED', 'Could not update the request');
}

/**
 * Checks a pending request can still be approved: flag on, not expired, and the asset as it is now (and
 * the text the approver's screen showed) still hashes to what the request was made for.
 */
export async function verifyFreshForApproval(
  env: Env,
  deps: PublishDeps,
  accountId: string,
  row: { project_id: string | null; args_json: string; expires_at: number },
  seenBodyHash: string | undefined,
): Promise<{ ok: true; stored: PublishApprovalArgs } | PublishFailure> {
  if (!publishEnabled(env)) return fail(403, 'PUBLISH_DISABLED', 'Publishing is not enabled.');
  if (row.expires_at <= Date.now()) return fail(409, 'EXPIRED', 'This request has expired. Start again.');
  let stored: PublishApprovalArgs;
  try {
    stored = JSON.parse(row.args_json) as PublishApprovalArgs;
  } catch {
    return fail(409, 'BAD_REQUEST_ROW', 'This request cannot be approved.');
  }
  const ready = await readyAsset(env, deps, accountId, row.project_id ?? '', stored.assetId, stored.connectionId, 'approval');
  if (!ready.ok) return ready;
  const [currentHash, storedHash] = await Promise.all([hashToolArgs({ ...ready.args }), hashToolArgs({ ...stored })]);
  if (!currentHash || currentHash !== storedHash || seenBodyHash !== stored.bodyHash) {
    return fail(409, 'ASSET_CHANGED', 'The asset changed after this request was made, or the text on screen is out of date. Start again.');
  }
  return { ok: true, stored };
}

export type PublicationRow = {
  id: string;
  asset_id: string;
  target: string;
  status: string;
  remote_id: string | null;
  remote_url: string | null;
  scheduled_for: number | null;
  detail: string | null;
  created_at: number;
  updated_at: number;
};

const PUBLICATION_COLUMNS =
  'id, asset_id, target, status, remote_id, remote_url, scheduled_for, detail, created_at, updated_at';

async function insertPublication(
  env: Env,
  p: { accountId: string; projectId: string; args: PublishApprovalArgs; approvalId: string; effectKey: string | null; status: string; detail?: string; approvedBy?: string | null },
): Promise<string> {
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB!.prepare(
    `INSERT INTO asset_publications
      (id, account_id, project_id, asset_id, asset_body_hash, target, connection_id, approval_id, effect_key,
       status, scheduled_for, detail, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      p.accountId,
      p.projectId,
      p.args.assetId,
      p.args.bodyHash,
      p.args.target,
      p.args.connectionId,
      p.approvalId,
      p.effectKey,
      p.status,
      p.args.scheduledFor,
      p.detail ?? null,
      now,
      now,
    )
    .run();
  await recordApprovers(env, id, p.accountId, p.approvalId, p.approvedBy ?? null);
  return id;
}

/**
 * Writes who approved onto the publication row (MK-4). Best effort on purpose: an unmigrated database
 * must not stop an approved publish, and the approval record itself already names the decider.
 */
async function recordApprovers(env: Env, publicationId: string, accountId: string, approvalId: string, approvedBy: string | null): Promise<void> {
  try {
    const steps = await env.DB!.prepare(`SELECT step, decided_by FROM publish_approval_steps WHERE request_id = ? AND account_id = ? AND decision = 'approved'`)
      .bind(approvalId, accountId)
      .all<{ step: string; decided_by: string }>();
    const by = (step: string) => steps.results?.find((s) => s.step === step)?.decided_by ?? null;
    await env.DB!.prepare(`UPDATE asset_publications SET approved_by = ?, staff_approved_by = ?, client_approved_by = ? WHERE id = ?`)
      .bind(approvedBy, by('staff'), by('client'), publicationId)
      .run();
  } catch {
    // Column or table missing before the MK-4 migration is applied.
  }
}

async function readPublication(env: Env, accountId: string, id: string): Promise<PublicationRow | null> {
  return env.DB!.prepare(`SELECT ${PUBLICATION_COLUMNS} FROM asset_publications WHERE id = ? AND account_id = ?`)
    .bind(id, accountId)
    .first<PublicationRow>();
}

async function setPublication(
  env: Env,
  id: string,
  patch: { status: string; remoteId?: string | null; remoteUrl?: string | null; detail?: string | null },
): Promise<void> {
  await env.DB!.prepare(
    `UPDATE asset_publications
     SET status = ?, remote_id = COALESCE(?, remote_id), remote_url = COALESCE(?, remote_url), detail = ?, updated_at = ?
     WHERE id = ?`,
  )
    .bind(patch.status, patch.remoteId ?? null, patch.remoteUrl ?? null, patch.detail ?? null, Date.now(), id)
    .run();
}

export async function executePublish(
  env: Env,
  deps: PublishDeps,
  input: { accountId: string; requestId: string; now?: number },
): Promise<{ ok: true; duplicate?: boolean; publication: PublicationRow } | PublishFailure> {
  if (!publishEnabled(env)) return fail(403, 'PUBLISH_DISABLED', 'Publishing is not enabled.');
  if (!env.DB) return fail(503, 'NO_DATABASE', 'Database unavailable');
  const row = await getOwnedPublishRequest(env, input.requestId, input.accountId);
  if (!row) return fail(404, 'NOT_FOUND', 'Publish request not found');
  let stored: PublishApprovalArgs;
  try {
    stored = JSON.parse(row.args_json) as PublishApprovalArgs;
  } catch {
    return fail(409, 'BAD_REQUEST_ROW', 'This request cannot be published.');
  }
  // Only an approved, unexpired request can run. The spend itself happens later, once everything else is ready.
  if (row.status !== 'approved' || row.expires_at <= (input.now ?? Date.now())) {
    return fail(409, 'APPROVAL_REQUIRED', 'No valid approval for this exact text. It may be edited, expired, already used or not approved yet.');
  }
  const projectId = row.project_id ?? '';
  const ready = await readyAsset(env, deps, input.accountId, projectId, stored.assetId, stored.connectionId, 'publish');
  if (!ready.ok) return ready;
  const now = input.now ?? Date.now();
  if (ready.args.scheduledFor !== null && ready.args.scheduledFor <= now) {
    return fail(409, 'SCHEDULE_PASSED', 'The scheduled time has passed. Start again with a new time.');
  }
  // MK-4: a rule or approver changed after approval must not let the request through without the client.
  if (!(await signoffSatisfied(env, { accountId: input.accountId, projectId, requestId: row.id, bodyHash: ready.args.bodyHash }))) {
    return fail(409, 'SIGNOFF_REQUIRED', 'This client now needs sign-off that has not been given. Ask the approver to approve it again.');
  }
  const connection = await credentialsFor(env, input.accountId, ready.args.connectionId, projectId);
  if (!connection) return fail(404, 'CONNECTION_NOT_FOUND', 'Connection not found');
  // The public-address check runs on every call to the site, not only when the connection was saved.
  const site = await checkWordPressSite(connection.externalId, deps.wp);
  if (!site.ok) return fail(502, 'DESTINATION_REJECTED', site.error);

  const effect = await checkOrRecordExternalEffect<{ remoteId: string; remoteUrl: string }>(env, {
    accountId: input.accountId,
    projectId,
    targetSystem: PUBLISH_TARGET_WORDPRESS,
    actionKind: 'publish_post',
    // The asset and the slot make the key unique to this one item in this one place.
    payload: {
      assetId: ready.args.assetId,
      slot: ready.args.scheduledFor ?? 'draft',
      bodyHash: ready.args.bodyHash,
      connectionId: ready.args.connectionId,
    },
    noTakeover: true,
    now,
  });
  if (effect.duplicate) {
    if (effect.refused) return fail(503, 'NO_DATABASE', 'Database unavailable');
    if (effect.cachedResult) {
      const existing = await env.DB.prepare(
        `SELECT ${PUBLICATION_COLUMNS} FROM asset_publications
         WHERE account_id = ? AND effect_key = ? AND status IN ('handed_off', 'published') ORDER BY created_at DESC LIMIT 1`,
      )
        .bind(input.accountId, effect.effectKey)
        .first<PublicationRow>();
      if (existing) return { ok: true, duplicate: true, publication: existing };
    }
    if (effect.unknown) {
      const spent = await consumePublishApproval(env, input.accountId, projectId, ready.args, row.id);
      if (!spent) return fail(409, 'APPROVAL_REQUIRED', 'No valid approval for this exact text.');
      const approvalId = spent;
      const id = await insertPublication(env, {
        accountId: input.accountId, projectId, args: ready.args, approvalId, approvedBy: row.decided_by, effectKey: effect.effectKey,
        status: 'unknown', detail: 'An earlier attempt may have reached WordPress. Check the site before trying again.',
      });
      return { ok: false, status: 409, code: 'UNKNOWN_NEEDS_READBACK', error: `An earlier attempt may have reached WordPress. Check the site (publication ${id}) before trying again.` };
    }
    return fail(409, 'IN_PROGRESS', 'This publish is already running.');
  }

  // The approval is rebuilt from the asset as it is now, so an edit since approval finds nothing to spend.
  // It is spent only after the connection and the effect ledger have both accepted the run. If it cannot
  // be spent, the effect row just opened is released so a valid approval can still run.
  const approvalId = await consumePublishApproval(env, input.accountId, projectId, ready.args, row.id);
  if (!approvalId) {
    await markExternalEffect(env, effect.effectKey, input.accountId, 'failed', { reason: 'no_approval' }, Date.now(), 'pending');
    return fail(409, 'APPROVAL_REQUIRED', 'No valid approval for this exact text. It may be edited, expired, already used or not approved yet.');
  }
  const publicationId = await insertPublication(env, {
    accountId: input.accountId, projectId, args: ready.args, approvalId, approvedBy: row.decided_by, effectKey: effect.effectKey, status: 'pending',
  });
  const outcome = await createWordPressPost(
    connection.creds,
    { title: ready.asset.title, bodyMd: ready.asset.body_md, scheduledFor: ready.args.scheduledFor },
    deps.wp,
  );
  if (outcome.kind === 'ok') {
    await finalizeExternalEffect(env, effect.effectKey, input.accountId, { remoteId: outcome.remoteId, remoteUrl: outcome.remoteUrl });
    await setPublication(env, publicationId, { status: 'handed_off', remoteId: outcome.remoteId, remoteUrl: outcome.remoteUrl, detail: outcome.status });
    return { ok: true, publication: (await readPublication(env, input.accountId, publicationId))! };
  }
  if (outcome.kind === 'rejected') {
    await markExternalEffect(env, effect.effectKey, input.accountId, 'failed', { httpStatus: outcome.httpStatus }, Date.now(), 'pending');
    await setPublication(env, publicationId, { status: 'failed', detail: `wordpress_http_${outcome.httpStatus}` });
    return fail(502, 'DESTINATION_REJECTED', 'WordPress refused the post. Check the site address and the application password, then approve again.');
  }
  await markExternalEffect(env, effect.effectKey, input.accountId, 'unknown', { reason: outcome.reason }, Date.now(), 'pending');
  await setPublication(env, publicationId, { status: 'unknown', detail: outcome.reason });
  return fail(502, 'UNKNOWN_NEEDS_READBACK', 'WordPress did not confirm the post. It may exist: check the site before trying again. Luminara will not retry it.');
}

export async function listPublications(env: Env, accountId: string, projectId: string): Promise<PublicationRow[]> {
  if (!env.DB) return [];
  const res = await env.DB.prepare(
    `SELECT ${PUBLICATION_COLUMNS} FROM asset_publications WHERE account_id = ? AND project_id = ? ORDER BY created_at DESC LIMIT 50`,
  )
    .bind(accountId, projectId)
    .all<PublicationRow>();
  return res.results ?? [];
}

/** Moves a handed-off item back to draft at WordPress. Allowed with the flag off: that is its purpose. */
export async function cancelPublication(
  env: Env,
  deps: PublishDeps,
  input: { accountId: string; publicationId: string },
): Promise<{ ok: true; status: 'cancelled' } | PublishFailure> {
  if (!env.DB) return fail(503, 'NO_DATABASE', 'Database unavailable');
  const pub = await env.DB.prepare(
    `SELECT id, project_id, connection_id, remote_id, status, effect_key FROM asset_publications WHERE id = ? AND account_id = ?`,
  )
    .bind(input.publicationId, input.accountId)
    .first<{ id: string; project_id: string; connection_id: string; remote_id: string | null; status: string; effect_key: string | null }>();
  if (!pub) return fail(404, 'NOT_FOUND', 'Publication not found');
  if (pub.status !== 'handed_off' || !pub.remote_id) return fail(409, 'NOT_CANCELLABLE', 'Only an item handed to WordPress can be cancelled.');
  const connection = await credentialsFor(env, input.accountId, pub.connection_id, pub.project_id);
  if (!connection) return fail(409, 'CONNECTION_GONE', 'The connection is gone. Move the post back to draft in WordPress.');
  const site = await checkWordPressSite(connection.externalId, deps.wp);
  if (!site.ok) return fail(502, 'DESTINATION_REJECTED', site.error);
  const reverted = await revertWordPressPostToDraft(connection.creds, pub.remote_id, deps.wp);
  if (!reverted.ok) return fail(502, 'CANCEL_FAILED', 'WordPress did not confirm the change. Move the post back to draft in WordPress.');
  await setPublication(env, pub.id, { status: 'cancelled', detail: 'moved_to_draft' });
  // Retire the ledger row so the same unchanged item and slot can be approved and sent again.
  if (pub.effect_key) await markExternalEffect(env, pub.effect_key, input.accountId, 'cancelled', { publicationId: pub.id }, Date.now(), 'completed');
  return { ok: true, status: 'cancelled' };
}

/**
 * Flag-off kill path: every scheduled item still waiting at WordPress goes back to draft. There is no
 * timer to run this unattended (no second cron), so it runs when an account next opens the publish
 * surface and when an account is deleted. Returns how many were moved and how many could not be.
 */
export async function cancelScheduledPublications(
  env: Env,
  deps: PublishDeps,
  accountId: string,
  now = Date.now(),
): Promise<{ cancelled: number; failed: number }> {
  if (!env.DB) return { cancelled: 0, failed: 0 };
  const rows = await env.DB.prepare(
    `SELECT id FROM asset_publications
     WHERE account_id = ? AND status = 'handed_off' AND scheduled_for IS NOT NULL AND scheduled_for > ? LIMIT 50`,
  )
    .bind(accountId, now)
    .all<{ id: string }>();
  let cancelled = 0;
  let failed = 0;
  for (const row of rows.results ?? []) {
    const result = await cancelPublication(env, deps, { accountId, publicationId: row.id }).catch(() => null);
    if (result?.ok) cancelled += 1;
    else failed += 1;
  }
  return { cancelled, failed };
}
