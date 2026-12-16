/**
 * HTTP REST routes for the Luminara Connector Fabric (`/api/mcp-connectors/*`).
 * Keeps `/api/connectors/wordpress` and `/api/connectors/:id` reserved for Track MK-3 publishRoutes.
 *
 * Protected by guardApiRoute (session required). Credential writes, drift re-pins,
 * and direct tool calls refuse non-human agent tokens (`HUMAN_SESSION_REQUIRED`) so
 * secrets never pass through agent transcripts and agent calls go through MCP governance.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { MAX_SMALL_BODY_BYTES, readBody } from './security';
import { billingId, json } from './workerUtils';
import {
  callExternalConnectorTool,
  connectCardIfNeeded,
  createOrFindConnector,
  deleteInstalledConnector,
  getInstalledConnector,
  isNonHumanAgentCaller,
  listInstalledConnectors,
  probeConnectorEndpoint,
  reprobeInstalledConnector,
  updateInstalledConnector,
  validateCredentialValue,
  validateHeaderName,
  type ConnectorFetchers,
} from './connectorsService';
import { finishConnectorOAuth, startConnectorOAuth } from './connectorsOAuth';
import {
  inspectLocalCommand,
  searchConnectorCatalog,
  type ConnectorCategory,
  type ExternalAuthKind,
} from '../services/connectors/catalog';

const VALID_CATEGORIES = new Set<ConnectorCategory>(['cms', 'seo', 'crm', 'productivity', 'dev', 'docs', 'comms']);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asAuthKind(value: unknown): ExternalAuthKind | undefined {
  return value === 'none' || value === 'bearer' || value === 'header' || value === 'oauth' ? value : undefined;
}

function humanOnlyRefusal(request: Request, user: HostedIdentity, message: string): Response | null {
  if (!isNonHumanAgentCaller(request, user)) return null;
  return json({ ok: false, code: 'HUMAN_SESSION_REQUIRED', error: message }, 403);
}

export async function handleConnectorsRoute(
  request: Request,
  env: Env,
  user: HostedIdentity,
  path: string,
  fetchers?: ConnectorFetchers,
): Promise<Response | null> {
  if (path !== '/mcp-connectors' && !path.startsWith('/mcp-connectors/')) return null;
  const sub = path.slice('/mcp-connectors'.length) || '/';
  const accountId = billingId(user);
  const url = new URL(request.url);

  if (sub === '/catalog' && request.method === 'GET') {
    const q = url.searchParams.get('q') ?? '';
    const rawCat = (url.searchParams.get('category') ?? '').trim().toLowerCase() as ConnectorCategory;
    const category = VALID_CATEGORIES.has(rawCat) ? rawCat : null;
    const projectId = (url.searchParams.get('projectId') ?? '').trim() || null;

    const [{ connectors, native }, matches] = await Promise.all([
      listInstalledConnectors(env, accountId, projectId),
      Promise.resolve(searchConnectorCatalog(q, category)),
    ]);

    const byCatalog = new Map<string, (typeof connectors)[number]>();
    for (const c of connectors) {
      if (c.catalogId && !byCatalog.has(c.catalogId)) byCatalog.set(c.catalogId, c);
    }
    const nativeById = new Map<string, (typeof native)[number]>(native.map((n) => [n.catalogId, n]));

    const items = matches.map(({ entry, score }) => {
      const installed = byCatalog.get(entry.id) ?? null;
      const nativeRow = nativeById.get(entry.id) ?? null;
      return {
        ...entry,
        score,
        installed: installed !== null || Boolean(nativeRow?.connected),
        installedConnectorId: installed?.id ?? null,
        status: installed ? installed.status : nativeRow ? nativeRow.status : 'not_installed',
        connectUrl: installed?.connectUrl ?? nativeRow?.connectUrl ?? null,
      };
    });
    return json({ ok: true, items, total: items.length });
  }

  if (sub === '/' && request.method === 'GET') {
    const projectId = (url.searchParams.get('projectId') ?? '').trim() || null;
    const snapshot = await listInstalledConnectors(env, accountId, projectId);
    return json({ ok: true, ...snapshot });
  }

  if (sub === '/probe' && request.method === 'POST') {
    const parsed = await readBody(request, MAX_SMALL_BODY_BYTES);
    if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
    const body = asRecord(parsed.value);

    if (typeof body.localCommand === 'string' && body.localCommand.trim()) {
      const args = Array.isArray(body.localArgs) ? body.localArgs.map((a) => String(a ?? '')) : [];
      const name = typeof body.name === 'string' ? body.name : 'custom-connector';
      return json({ ok: true, local: inspectLocalCommand(body.localCommand, args, name) });
    }

    const endpointUrl = typeof body.endpointUrl === 'string' ? body.endpointUrl.trim() : '';
    const hasCred = typeof body.authHeaderValue === 'string' && body.authHeaderValue.trim().length > 0;
    if (hasCred) {
      const denied = humanOnlyRefusal(request, user, 'Agent tokens cannot supply connector credentials. Enter secrets in Settings.');
      if (denied) return denied;
    }

    let authHeader: { name: string; value: string } | null = null;
    if (hasCred) {
      const kind = asAuthKind(body.authKind) ?? 'bearer';
      const headerCheck = validateHeaderName(body.authHeaderName, kind);
      if (!headerCheck.ok) return json({ ok: false, code: 'BAD_INPUT', error: headerCheck.error }, 400);
      const credCheck = validateCredentialValue(body.authHeaderValue, kind);
      if (!credCheck.ok) return json({ ok: false, code: 'BAD_INPUT', error: credCheck.error }, 400);
      authHeader = { name: headerCheck.name, value: credCheck.value };
    }

    const outcome = await probeConnectorEndpoint(endpointUrl, { authHeader, fetchers });
    return json({ ok: outcome.ok, probe: outcome }, outcome.ok ? 200 : outcome.code === 'CONNECTOR_INVALID_ENDPOINT' ? 400 : 502);
  }

  if (sub === '/' && request.method === 'POST') {
    const parsed = await readBody(request, MAX_SMALL_BODY_BYTES);
    if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
    const body = asRecord(parsed.value);

    if (typeof body.authHeaderValue === 'string' && body.authHeaderValue.trim()) {
      const denied = humanOnlyRefusal(request, user, 'Agent tokens cannot store connector credentials. Enter secrets in Settings.');
      if (denied) return denied;
    }

    const res = await createOrFindConnector(
      env,
      user,
      accountId,
      {
        catalogId: typeof body.catalogId === 'string' ? body.catalogId.trim() : undefined,
        name: typeof body.name === 'string' ? body.name.trim() : undefined,
        endpointUrl: typeof body.endpointUrl === 'string' ? body.endpointUrl.trim() : undefined,
        projectId: typeof body.projectId === 'string' ? body.projectId.trim() : null,
        authKind: asAuthKind(body.authKind),
        authHeaderName: typeof body.authHeaderName === 'string' ? body.authHeaderName.trim() : undefined,
        authHeaderValue: typeof body.authHeaderValue === 'string' ? body.authHeaderValue : undefined,
        instructions: typeof body.instructions === 'string' ? body.instructions : undefined,
        probe: body.probe !== false,
      },
      fetchers,
    );
    if (!res.ok) return json({ ok: false, code: res.code, error: res.error }, res.status);
    return json({ ok: true, ...res.data }, res.data.alreadyInstalled ? 200 : 201);
  }

  if (sub === '/oauth/callback' && request.method === 'GET') {
    const denied = humanOnlyRefusal(request, user, 'OAuth callbacks require a signed-in human browser session.');
    if (denied) return denied;
    return finishConnectorOAuth(request, env, user, accountId, fetchers);
  }

  const oauthStartMatch = /^\/([^/]+)\/oauth\/start$/.exec(sub);
  if (oauthStartMatch && request.method === 'POST') {
    const denied = humanOnlyRefusal(request, user, 'Agent tokens cannot start third-party OAuth sign-in. Open Settings instead.');
    if (denied) return denied;
    const id = decodeURIComponent(oauthStartMatch[1] ?? '');
    const res = await startConnectorOAuth(env, user, accountId, id, fetchers);
    if (!res.ok) return json({ ok: false, code: res.code, error: res.error }, res.status);
    return json({ ok: true, ...res.data });
  }

  const probeMatch = /^\/([^/]+)\/probe$/.exec(sub);
  if (probeMatch && request.method === 'POST') {
    const id = decodeURIComponent(probeMatch[1] ?? '');
    const res = await reprobeInstalledConnector(env, user, accountId, id, fetchers);
    if (!res.ok) return json({ ok: false, code: res.code, error: res.error }, res.status);
    return json({ ok: true, ...res.data });
  }

  const callMatch = /^\/([^/]+)\/call$/.exec(sub);
  if (callMatch && request.method === 'POST') {
    const denied = humanOnlyRefusal(request, user, 'Agent tokens must call connector tools through /api/mcp governance.');
    if (denied) return denied;
    const parsed = await readBody(request, MAX_SMALL_BODY_BYTES);
    if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
    const body = asRecord(parsed.value);
    const id = decodeURIComponent(callMatch[1] ?? '');
    const res = await callExternalConnectorTool(
      env,
      user,
      accountId,
      {
        connectorId: id,
        toolName: typeof body.toolName === 'string' ? body.toolName : '',
        arguments: asRecord(body.arguments),
      },
      fetchers,
    );
    if (!res.ok) return json({ ok: false, code: res.code, error: res.error }, res.status);
    return json({ ok: true, ...res.data });
  }

  const itemMatch = /^\/([^/]+)$/.exec(sub);
  if (itemMatch) {
    const id = decodeURIComponent(itemMatch[1] ?? '');
    if (request.method === 'GET') {
      const connector = await getInstalledConnector(env, accountId, id);
      if (!connector) return json({ ok: false, code: 'NOT_FOUND', error: 'Connector not found.' }, 404);
      const connectCard = connectCardIfNeeded(env, connector);
      return json({ ok: true, connector, connectCard });
    }

    if (request.method === 'PATCH') {
      const parsed = await readBody(request, MAX_SMALL_BODY_BYTES);
      if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
      const body = asRecord(parsed.value);

      if (
        (typeof body.authHeaderValue === 'string' && body.authHeaderValue.trim()) ||
        body.clearCredential === true ||
        body.approveDrift === true ||
        Array.isArray(body.allowedTools)
      ) {
        const denied = humanOnlyRefusal(
          request,
          user,
          'Only a signed-in human session in Settings can change credentials, approve manifest drift, or widen the tool allowlist.',
        );
        if (denied) return denied;
      }

      const res = await updateInstalledConnector(
        env,
        user,
        accountId,
        id,
        {
          name: typeof body.name === 'string' ? body.name : undefined,
          enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
          allowedTools: Array.isArray(body.allowedTools) ? body.allowedTools.map(String) : undefined,
          instructions: body.instructions === null ? null : typeof body.instructions === 'string' ? body.instructions : undefined,
          authKind: asAuthKind(body.authKind),
          authHeaderName: typeof body.authHeaderName === 'string' ? body.authHeaderName : undefined,
          authHeaderValue: typeof body.authHeaderValue === 'string' ? body.authHeaderValue : undefined,
          clearCredential: body.clearCredential === true,
          approveDrift: body.approveDrift === true,
        },
        fetchers,
      );
      if (!res.ok) return json({ ok: false, code: res.code, error: res.error }, res.status);
      return json({ ok: true, ...res.data });
    }

    if (request.method === 'DELETE') {
      const deleted = await deleteInstalledConnector(env, user, accountId, id);
      if (!deleted) return json({ ok: false, code: 'NOT_FOUND', error: 'Connector not found.' }, 404);
      return json({ ok: true, deleted: true });
    }
  }

  return json({ ok: false, error: 'Method not allowed' }, 405);
}
