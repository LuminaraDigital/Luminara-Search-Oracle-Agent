/**
 * HTTP routes for Track MK-3 approved publish. Every route here calls identify() (web or Mini App
 * session). None accepts an API key or an MCP token, so an agent cannot approve its own publish.
 *
 *   GET    /publish/state?projectId=        flag, connections, ready assets, publications, can-approve
 *   PATCH  /publish/assets/:id              assign a prepared asset (project, channel, schedule)
 *   POST   /publish/requests                ask for approval of the exact text (returns the preview)
 *   POST   /publish/requests/:id/approve    approver only; body {bodyHash} = the hash the screen showed
 *   POST   /publish/requests/:id/deny       approver only
 *   POST   /publish/requests/:id/execute    spend the approval and hand the item to WordPress
 *   POST   /publish/publications/:id/cancel move a handed-off item back to draft
 *   POST   /publish/approvers               owner only: allow or stop a staff member approving
 *   POST   /connectors/wordpress            save a site and application password (encrypted)
 *   DELETE /connectors/:id                  remove a saved connection
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { billingId, json } from './workerUtils';
import { MAX_SMALL_BODY_BYTES, readBody } from './security';
import { openProject } from './tenantGate';
import { findProjectByDomain } from './projectService';
import { workspaceForAccount } from './clientWorkspace';
import { auditOrgIdFor, recordAuditLogBestEffort } from './auditLog';
import { deleteConnection, listConnections, saveConnection } from './connectorVault';
import { checkWordPressSite, encodeWpSecret } from './wordpressPublish';
import {
  PUBLISH_TARGET_WORDPRESS,
  assetBodyHash,
  canApprovePublish,
  cancelPublication,
  cancelScheduledPublications,
  decidePublish,
  executePublish,
  listPublications,
  publishEnabled,
  requestPublish,
  type PublishDeps,
} from './publishService';

export function isPublishPath(path: string): boolean {
  return path === '/publish' || path.startsWith('/publish/') || path === '/connectors/wordpress' || /^\/connectors\/[^/]+$/.test(path);
}

async function bodyOf(request: Request): Promise<Record<string, unknown> | Response> {
  const body = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  return body.value && typeof body.value === 'object' ? (body.value as Record<string, unknown>) : {};
}

const str = (value: unknown, max = 500): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

function failure(f: { status: number; code: string; error: string; reasons?: string[] }): Response {
  return json({ ok: false, code: f.code, error: f.error, ...(f.reasons ? { reasons: f.reasons } : {}) }, f.status);
}

export async function handlePublishRoute(
  request: Request,
  env: Env,
  user: HostedIdentity,
  path: string,
  deps: PublishDeps = {},
): Promise<Response | null> {
  if (!isPublishPath(path)) return null;
  const method = request.method;
  const own = billingId(user);
  const audit = (accountId: string, action: string, targetId: string, details: Record<string, unknown> = {}) =>
    recordAuditLogBestEffort(env, { org_id: auditOrgIdFor(accountId), actor_id: user.id, action, target_id: targetId, details });

  if (path === '/publish/state' && method === 'GET') {
    const params = new URL(request.url).searchParams;
    let projectId = str(params.get('projectId'), 80);
    const domain = str(params.get('domain'), 200).toLowerCase();
    if (!projectId && domain && publishEnabled(env)) {
      projectId = (await findProjectByDomain(env, own, domain))?.id ?? '';
    }
    if (!projectId && !publishEnabled(env)) {
      // Nothing to look up with the flag off, but the kill path still runs for the caller's own account.
      return json({ ok: true, enabled: false, swept: await cancelScheduledPublications(env, deps, own) });
    }
    if (!projectId) return json({ ok: true, enabled: true, projectId: null, connections: [], assets: [], publications: [], canApprove: false });
    const opened = await openProject(env, user, projectId, false);
    if (!opened.ok) return json({ ok: false, error: opened.error }, opened.status);
    const accountId = opened.accountId;
    if (!publishEnabled(env)) {
      // Kill path: with the flag off, anything still scheduled at WordPress goes back to draft.
      const swept = await cancelScheduledPublications(env, deps, accountId);
      return json({ ok: true, enabled: false, swept });
    }
    if (!env.DB) return json({ ok: false, error: 'Database unavailable' }, 503);
    const assets = await env.DB.prepare(
      `SELECT id, title, body_md, scheduled_for FROM prepared_assets
       WHERE account_id = ? AND project_id = ? AND channel = ? AND status = 'ready' ORDER BY updated_at DESC LIMIT 20`,
    )
      .bind(accountId, projectId, PUBLISH_TARGET_WORDPRESS)
      .all<{ id: string; title: string; body_md: string; scheduled_for: number | null }>();
    return json({
      ok: true,
      enabled: true,
      projectId,
      canApprove: await canApprovePublish(env, user, accountId),
      connections: await listConnections(env, accountId, projectId),
      assets: await Promise.all(
        (assets.results ?? []).map(async (a) => ({
          id: a.id,
          title: a.title,
          bodyMd: a.body_md,
          scheduledFor: a.scheduled_for,
          bodyHash: await assetBodyHash(a.title, a.body_md),
        })),
      ),
      publications: await listPublications(env, accountId, projectId),
    });
  }

  const assetMatch = path.match(/^\/publish\/assets\/([^/]+)$/);
  if (assetMatch && method === 'PATCH') {
    if (!publishEnabled(env)) return json({ ok: false, code: 'PUBLISH_DISABLED', error: 'Publishing is not enabled.' }, 403);
    const body = await bodyOf(request);
    if (body instanceof Response) return body;
    const projectId = str(body.projectId, 80);
    const opened = await openProject(env, user, projectId, true);
    if (!opened.ok) return json({ ok: false, error: opened.error }, opened.status);
    if (str(body.channel, 32) !== PUBLISH_TARGET_WORDPRESS) return json({ ok: false, error: 'channel must be wordpress' }, 400);
    const scheduledFor = body.scheduledFor === null || body.scheduledFor === undefined ? null : Number(body.scheduledFor);
    if (scheduledFor !== null && (!Number.isFinite(scheduledFor) || scheduledFor <= 0)) {
      return json({ ok: false, error: 'scheduledFor must be a time in milliseconds or null' }, 400);
    }
    if (!env.DB) return json({ ok: false, error: 'Database unavailable' }, 503);
    const res = await env.DB.prepare(
      `UPDATE prepared_assets SET project_id = ?, channel = ?, scheduled_for = ?, updated_at = ? WHERE id = ? AND account_id = ?`,
    )
      .bind(projectId, PUBLISH_TARGET_WORDPRESS, scheduledFor, Date.now(), assetMatch[1], opened.accountId)
      .run();
    if (Number(res.meta?.changes ?? 0) === 0) return json({ ok: false, error: 'Asset not found' }, 404);
    return json({ ok: true });
  }

  if (path === '/publish/requests' && method === 'POST') {
    const body = await bodyOf(request);
    if (body instanceof Response) return body;
    const projectId = str(body.projectId, 80);
    const opened = await openProject(env, user, projectId, true);
    if (!opened.ok) return json({ ok: false, error: opened.error }, opened.status);
    const result = await requestPublish(env, deps, {
      accountId: opened.accountId,
      projectId,
      assetId: str(body.assetId, 80),
      connectionId: str(body.connectionId, 80),
    });
    if (!result.ok) return failure(result);
    await audit(opened.accountId, 'publish_request', result.requestId, { project_id: projectId, asset_id: result.preview.assetId });
    return json({ ok: true, requestId: result.requestId, expiresAt: result.expiresAt, preview: result.preview });
  }

  const decideMatch = path.match(/^\/publish\/requests\/([^/]+)\/(approve|deny|execute)$/);
  if (decideMatch && method === 'POST') {
    const body = await bodyOf(request);
    if (body instanceof Response) return body;
    const projectId = str(body.projectId, 80);
    const opened = await openProject(env, user, projectId, true);
    if (!opened.ok) return json({ ok: false, error: opened.error }, opened.status);
    const requestId = decideMatch[1]!;
    if (decideMatch[2] === 'execute') {
      const result = await executePublish(env, deps, { accountId: opened.accountId, requestId });
      if (!result.ok) return failure(result);
      await audit(opened.accountId, 'publish_execute', requestId, { publication_id: result.publication.id, status: result.publication.status });
      return json({ ok: true, duplicate: result.duplicate === true, publication: result.publication });
    }
    const result = await decidePublish(env, deps, {
      accountId: opened.accountId,
      user,
      requestId,
      decision: decideMatch[2] as 'approve' | 'deny',
      seenBodyHash: str(body.bodyHash, 100),
    });
    if (!result.ok) return failure(result);
    await audit(opened.accountId, result.status === 'approved' ? 'publish_approve' : 'publish_deny', requestId);
    return json({ ok: true, status: result.status });
  }

  const cancelMatch = path.match(/^\/publish\/publications\/([^/]+)\/cancel$/);
  if (cancelMatch && method === 'POST') {
    const body = await bodyOf(request);
    if (body instanceof Response) return body;
    const opened = await openProject(env, user, str(body.projectId, 80), true);
    if (!opened.ok) return json({ ok: false, error: opened.error }, opened.status);
    const result = await cancelPublication(env, deps, { accountId: opened.accountId, publicationId: cancelMatch[1]! });
    if (!result.ok) return failure(result);
    await audit(opened.accountId, 'publish_cancel', cancelMatch[1]!);
    return json({ ok: true, status: result.status });
  }

  if (path === '/publish/approvers' && method === 'POST') {
    const body = await bodyOf(request);
    if (body instanceof Response) return body;
    const email = str(body.email, 200).toLowerCase();
    const workspace = await workspaceForAccount(env, own);
    if (!workspace || !email || !env.DB) return json({ ok: false, error: 'Only the workspace owner can change this.' }, 403);
    const res = await env.DB.prepare(
      `UPDATE client_workspace_members SET publish_approver = ?
       WHERE workspace_id = ? AND lower(email) = ? AND role = 'staff'`,
    )
      .bind(body.allowed === true ? 1 : 0, workspace.id, email)
      .run();
    if (Number(res.meta?.changes ?? 0) === 0) return json({ ok: false, error: 'No staff member with that email' }, 404);
    await audit(own, 'publish_approver_change', workspace.id, { allowed: body.allowed === true });
    return json({ ok: true });
  }

  if (path === '/connectors/wordpress' && method === 'POST') {
    if (!publishEnabled(env)) return json({ ok: false, code: 'PUBLISH_DISABLED', error: 'Publishing is not enabled.' }, 403);
    const body = await bodyOf(request);
    if (body instanceof Response) return body;
    const projectId = str(body.projectId, 80);
    const opened = await openProject(env, user, projectId, true);
    if (!opened.ok) return json({ ok: false, error: opened.error }, opened.status);
    const username = str(body.username, 120);
    const appPassword = str(body.appPassword, 200);
    if (!username || !appPassword) return json({ ok: false, error: 'username and appPassword are required' }, 400);
    const site = await checkWordPressSite(str(body.siteUrl, 300), deps.wp);
    if (!site.ok) return json({ ok: false, error: site.error }, 400);
    const saved = await saveConnection(env, {
      accountId: opened.accountId,
      projectId,
      provider: 'wordpress',
      externalId: site.base,
      scopes: 'posts:draft,posts:future',
      secret: encodeWpSecret(username, appPassword),
    });
    if (!saved.ok) return json({ ok: false, error: saved.error }, 503);
    await audit(opened.accountId, 'connector_save', saved.id, { provider: 'wordpress', project_id: projectId });
    return json({ ok: true, id: saved.id, site: site.base });
  }

  const connMatch = path.match(/^\/connectors\/([^/]+)$/);
  if (connMatch && method === 'DELETE') {
    // Account owner only: a saved credential is the owner's to remove, and staff cannot reach it by id.
    const ok = await deleteConnection(env, own, connMatch[1]!);
    if (!ok) return json({ ok: false, error: 'Connection not found' }, 404);
    await audit(own, 'connector_delete', connMatch[1]!);
    return json({ ok: true });
  }

  return json({ ok: false, error: 'Not found' }, 404);
}
