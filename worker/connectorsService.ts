/**
 * Luminara Connector Fabric service (migrations/0059 + 0088).
 *
 * Manages outbound remote MCP connectors in `mcp_external_servers` alongside unified
 * native connector status (Google Search Console, Luminara CRM). Reuses existing Worker
 * primitives: validateCmsEndpoint + fetchPublicUrl (SSRF/DoH), crmBridgeCrypto (AES-256-GCM
 * with per-account+connector AAD), wrapUntrustedContent (nonce fencing), and auditLog.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { auditOrgIdFor, recordAuditLogBestEffort } from './auditLog';
import { webappOrigin } from './agentReportService';
import { getCrmLink, isCrmBridgeEnabled } from './crmBridgeClient';
import { decryptPassportToken, encryptPassportToken, isStrongBridgeSecret } from './crmBridgeCrypto';
import { gscOauthEnabled } from './gscOAuth';
import { redactSensitive } from './logRedaction';
import { openProject } from './tenantGate';
import { randomId } from '../services/projects/projectUtils';
import { wrapUntrustedContent } from '../utils/untrustedContent';
import {
  diffToolManifests,
  findCatalogByEndpoint,
  getCatalogEntry,
  pruneAllowlistAfterDrift,
  summarizeToolRisks,
  type ConnectorCatalogEntry,
  type ConnectorStatus,
  type DiscoveredMcpTool,
  type ExternalAuthKind,
  type OAuthDiscoveryMetadata,
  type ToolManifestDiff,
} from '../services/connectors/catalog';
import {
  CALL_TIMEOUT_MS,
  MAX_CALL_BYTES,
  postMcpRpc,
  probeConnectorEndpoint,
  safeJsonParse,
  validateConnectorEndpoint,
  validateCredentialValue,
  validateHeaderName,
  type ConnectorFetchers,
  type ProbeOutcome,
} from './connectorsTransport';
import {
  buildConnectCard,
  connectCardIfNeeded,
  connectorSettingsUrl,
  isNonHumanAgentCaller,
  type ConnectCard,
  type InstalledConnector,
  type NativeConnectorStatus,
  type PendingManifestState,
  type ServiceResult,
} from './connectorsTypes';

export {
  buildConnectCard,
  connectCardIfNeeded,
  connectorSettingsUrl,
  isNonHumanAgentCaller,
  probeConnectorEndpoint,
  validateConnectorEndpoint,
  validateCredentialValue,
  validateHeaderName,
  type ConnectCard,
  type ConnectorFetchers,
  type InstalledConnector,
  type NativeConnectorStatus,
  type PendingManifestState,
  type ProbeOutcome,
  type ServiceResult,
};

const MAX_CONNECTORS_PER_ACCOUNT = 25;
const MAX_INSTRUCTIONS_CHARS = 1000;
const MAX_NAME_CHARS = 80;
const MISSING_TABLE_OR_COL_RE = /no such (table|column)/i;

interface ExternalServerRow {
  id: string;
  account_id: string;
  project_id: string | null;
  catalog_id?: string | null;
  name: string;
  endpoint_url: string;
  auth_header_enc?: string | null;
  auth_kind?: string | null;
  auth_header_name?: string | null;
  allowed_tools_json: string;
  enabled: number;
  status?: string | null;
  manifest_hash?: string | null;
  manifest_json?: string | null;
  pending_manifest_json?: string | null;
  oauth_metadata_json?: string | null;
  instructions?: string | null;
  last_probed_at?: number | null;
  last_error?: string | null;
  created_at: number;
  updated_at: number;
}

const PUBLIC_SELECT_COLUMNS = [
  'id',
  'account_id',
  'project_id',
  'catalog_id',
  'name',
  'endpoint_url',
  'CASE WHEN auth_header_enc IS NOT NULL AND auth_header_enc != \'\' THEN 1 ELSE 0 END AS has_cred',
  'auth_kind',
  'auth_header_name',
  'allowed_tools_json',
  'enabled',
  'status',
  'manifest_hash',
  'manifest_json',
  'pending_manifest_json',
  'oauth_metadata_json',
  'instructions',
  'last_probed_at',
  'last_error',
  'created_at',
  'updated_at',
].join(', ');

type PublicServerRow = ExternalServerRow & { has_cred?: number };

function connectorAad(accountId: string, connectorId: string): string {
  return `${accountId}:connector:${connectorId}`;
}

function normalizeAuthKind(raw: unknown, fallback: ExternalAuthKind = 'none'): ExternalAuthKind {
  return raw === 'none' || raw === 'bearer' || raw === 'header' || raw === 'oauth' ? raw : fallback;
}

function normalizeStatus(raw: unknown): ConnectorStatus {
  switch (raw) {
    case 'needs_probe':
    case 'connected':
    case 'needs_auth':
    case 'drift_detected':
    case 'error':
    case 'disabled':
    case 'unavailable':
      return raw;
    default:
      return 'needs_probe';
  }
}

function mapRow(env: Env, row: PublicServerRow): InstalledConnector {
  const catalog = row.catalog_id ? getCatalogEntry(row.catalog_id) : findCatalogByEndpoint(row.endpoint_url);
  const tools = safeJsonParse<DiscoveredMcpTool[]>(row.manifest_json, []);
  const allowedTools = safeJsonParse<string[]>(row.allowed_tools_json, []);
  const pendingDrift = safeJsonParse<PendingManifestState | null>(row.pending_manifest_json, null);
  const oauthMetadata = safeJsonParse<OAuthDiscoveryMetadata | null>(row.oauth_metadata_json, null);
  const enabled = Number(row.enabled) !== 0;
  const status: ConnectorStatus = enabled ? normalizeStatus(row.status) : 'disabled';
  return {
    id: row.id,
    projectId: row.project_id ?? null,
    catalogId: row.catalog_id ?? null,
    name: row.name,
    endpointUrl: row.endpoint_url,
    authKind: normalizeAuthKind(row.auth_kind),
    authHeaderName: row.auth_header_name || 'Authorization',
    hasCredential: Boolean(row.has_cred || row.auth_header_enc),
    enabled,
    status,
    allowedTools,
    tools,
    toolSummary: summarizeToolRisks(tools),
    manifestHash: row.manifest_hash ?? null,
    pendingDrift,
    oauthMetadata,
    instructions: row.instructions ?? null,
    lastProbedAt: row.last_probed_at ? Number(row.last_probed_at) : null,
    lastError: row.last_error ?? null,
    connectUrl: connectorSettingsUrl(env, row.id),
    firstAction: catalog?.firstAction ?? `Inspect the enabled read-only tools on ${row.name} before running your first call.`,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

// ---------------------------------------------------------------------------
// D1 CRUD + native status snapshot
// ---------------------------------------------------------------------------

async function getNativeConnectorStatuses(env: Env, accountId: string): Promise<NativeConnectorStatus[]> {
  const gscEnabled = gscOauthEnabled(env);
  let gscConnected = false;
  if (env.DB && gscEnabled) {
    try {
      const row = await env.DB.prepare('SELECT 1 AS ok FROM gsc_oauth_tokens WHERE account_id = ? LIMIT 1')
        .bind(accountId)
        .first<{ ok: number }>();
      gscConnected = Boolean(row?.ok);
    } catch {
      gscConnected = false;
    }
  }
  const crmEnabled = isCrmBridgeEnabled(env);
  const crmLink = crmEnabled ? await getCrmLink(env, accountId).catch(() => null) : null;
  const origin = webappOrigin(env);
  return [
    {
      catalogId: 'gsc_readonly',
      name: 'Google Search Console',
      enabled: gscEnabled,
      connected: gscConnected,
      status: !gscEnabled ? 'unavailable' : gscConnected ? 'connected' : 'needs_auth',
      detail: !gscEnabled
        ? 'Off until Google verifies the read-only scope. CSV upload in Instant Audit still works.'
        : gscConnected
          ? 'Connected (read-only).'
          : 'Ready to connect in Settings -> Account.',
      connectUrl: `${origin}/?settings=account`,
    },
    {
      catalogId: 'luminara_crm',
      name: 'Luminara CRM',
      enabled: crmEnabled,
      connected: crmLink !== null,
      status: !crmEnabled ? 'unavailable' : crmLink ? 'connected' : 'needs_auth',
      detail: !crmEnabled
        ? 'CRM bridge is disabled on this deployment.'
        : crmLink
          ? `Connected (${crmLink.crmMode}).`
          : 'Activate your free workspace via the CRM bar or crm_activate_workspace.',
      connectUrl: `${origin}/?settings=account`,
    },
  ];
}

export async function listInstalledConnectors(
  env: Env,
  accountId: string,
  projectId?: string | null,
): Promise<{ connectors: InstalledConnector[]; native: NativeConnectorStatus[] }> {
  const native = await getNativeConnectorStatuses(env, accountId);
  if (!env.DB) return { connectors: [], native };
  try {
    const query = projectId
      ? env.DB.prepare(
          `SELECT ${PUBLIC_SELECT_COLUMNS} FROM mcp_external_servers
           WHERE account_id = ? AND (project_id IS NULL OR project_id = ?)
           ORDER BY updated_at DESC LIMIT ?`,
        ).bind(accountId, projectId, MAX_CONNECTORS_PER_ACCOUNT)
      : env.DB.prepare(
          `SELECT ${PUBLIC_SELECT_COLUMNS} FROM mcp_external_servers
           WHERE account_id = ? ORDER BY updated_at DESC LIMIT ?`,
        ).bind(accountId, MAX_CONNECTORS_PER_ACCOUNT);
    const { results } = await query.all<PublicServerRow>();
    return { connectors: (results ?? []).map((r) => mapRow(env, r)), native };
  } catch (err) {
    if (MISSING_TABLE_OR_COL_RE.test(String(err))) return { connectors: [], native };
    throw err;
  }
}

export async function getInstalledConnector(
  env: Env,
  accountId: string,
  connectorId: string,
): Promise<InstalledConnector | null> {
  if (!env.DB || !connectorId.trim()) return null;
  try {
    const row = await env.DB.prepare(
      `SELECT ${PUBLIC_SELECT_COLUMNS} FROM mcp_external_servers WHERE id = ? AND account_id = ? LIMIT 1`,
    )
      .bind(connectorId.trim(), accountId)
      .first<PublicServerRow>();
    return row ? mapRow(env, row) : null;
  } catch (err) {
    if (MISSING_TABLE_OR_COL_RE.test(String(err))) return null;
    throw err;
  }
}

async function resolveProjectForAccount(
  env: Env,
  user: HostedIdentity,
  accountId: string,
  projectId: string | null | undefined,
  write: boolean,
): Promise<ServiceResult<string | null>> {
  const trimmed = typeof projectId === 'string' && projectId.trim() ? projectId.trim() : null;
  if (!trimmed) return { ok: true, data: null };
  const opened = await openProject(env, user, trimmed, write);
  if (!opened.ok) {
    return { ok: false, status: opened.status, code: opened.status === 404 ? 'PROJECT_NOT_FOUND' : 'FORBIDDEN', error: opened.error };
  }
  if (opened.accountId !== accountId) {
    return { ok: false, status: 403, code: 'FORBIDDEN', error: 'Connectors can only be attached to your own account projects.' };
  }
  return { ok: true, data: opened.project.id };
}

export async function encryptConnectorCredential(
  env: Env,
  accountId: string,
  connectorId: string,
  authHeaderValue: string,
): Promise<ServiceResult<string>> {
  const secret = (env.CONNECTOR_ENCRYPTION_KEY || '').trim();
  if (!isStrongBridgeSecret(env, secret)) {
    return {
      ok: false,
      status: 503,
      code: 'CONNECTOR_ENCRYPTION_UNCONFIGURED',
      error: 'Connector credential storage needs the Worker secret CONNECTOR_ENCRYPTION_KEY.',
    };
  }
  const cipher = await encryptPassportToken(authHeaderValue, secret, connectorAad(accountId, connectorId));
  return { ok: true, data: cipher };
}

async function decryptConnectorCredential(
  env: Env,
  accountId: string,
  connectorId: string,
  cipher: string | null | undefined,
): Promise<ServiceResult<string | null>> {
  if (!cipher) return { ok: true, data: null };
  const secret = (env.CONNECTOR_ENCRYPTION_KEY || '').trim();
  if (!secret) {
    return {
      ok: false,
      status: 503,
      code: 'CONNECTOR_ENCRYPTION_UNCONFIGURED',
      error: 'Connector credential storage needs the Worker secret CONNECTOR_ENCRYPTION_KEY.',
    };
  }
  try {
    const plain = await decryptPassportToken(
      cipher,
      secret,
      connectorAad(accountId, connectorId),
      env.CONNECTOR_ENCRYPTION_KEY_PREVIOUS,
    );
    return { ok: true, data: plain };
  } catch {
    return {
      ok: false,
      status: 500,
      code: 'CONNECTOR_CREDENTIAL_UNREADABLE',
      error: 'Stored connector credential could not be decrypted. Save a fresh credential in Settings.',
    };
  }
}

export interface CreateConnectorInput {
  catalogId?: string;
  name?: string;
  endpointUrl?: string;
  projectId?: string | null;
  authKind?: ExternalAuthKind;
  authHeaderName?: string;
  authHeaderValue?: string;
  instructions?: string;
  probe?: boolean;
}

export interface CreateConnectorOutput {
  readonly connector: InstalledConnector;
  readonly alreadyInstalled: boolean;
  readonly probe: ProbeOutcome | null;
  readonly connectCard: ConnectCard | null;
  readonly catalogEntry: ConnectorCatalogEntry | null;
}

export async function createOrFindConnector(
  env: Env,
  user: HostedIdentity,
  accountId: string,
  input: CreateConnectorInput,
  fetchers?: ConnectorFetchers,
): Promise<ServiceResult<CreateConnectorOutput>> {
  if (!env.DB) {
    return { ok: false, status: 503, code: 'DB_UNAVAILABLE', error: 'Database binding is not configured.' };
  }

  const projectCheck = await resolveProjectForAccount(env, user, accountId, input.projectId, true);
  if (!projectCheck.ok) return projectCheck;
  const projectId = projectCheck.data;

  const catalogEntry = input.catalogId ? getCatalogEntry(input.catalogId) : null;
  if (input.catalogId && !catalogEntry) {
    return { ok: false, status: 404, code: 'NOT_FOUND', error: `Unknown connector catalog id "${input.catalogId}".` };
  }
  if (catalogEntry && (catalogEntry.authKind === 'native' || catalogEntry.authKind === 'manual')) {
    return {
      ok: false,
      status: 400,
      code: 'CONNECTOR_NOT_REMOTE',
      error:
        catalogEntry.nativeKind === 'gsc'
          ? 'Google Search Console is a built-in connector. Connect it in Settings -> Account -> Search Console.'
          : catalogEntry.nativeKind === 'crm'
            ? 'Luminara CRM is a built-in connector. Activate it from the CRM bar or with crm_activate_workspace.'
            : `${catalogEntry.name} uses a manual handoff pack rather than a remote MCP endpoint.`,
    };
  }

  const rawEndpoint =
    (typeof input.endpointUrl === 'string' && input.endpointUrl.trim()) ||
    catalogEntry?.endpointUrl ||
    '';
  if (!rawEndpoint) {
    return {
      ok: false,
      status: 400,
      code: 'BAD_INPUT',
      error: catalogEntry?.requiresEndpointInput
        ? `${catalogEntry.name} requires your public HTTPS endpointUrl.`
        : 'Provide a catalogId or a public HTTPS endpointUrl.',
    };
  }
  const endpointCheck = validateConnectorEndpoint(rawEndpoint);
  if (!endpointCheck.ok) {
    return { ok: false, status: 400, code: 'CONNECTOR_INVALID_ENDPOINT', error: endpointCheck.error };
  }
  const endpointUrl = endpointCheck.url;

  const resolvedCatalog = catalogEntry ?? findCatalogByEndpoint(endpointUrl);
  const defaultAuth: ExternalAuthKind =
    resolvedCatalog && resolvedCatalog.authKind !== 'native' && resolvedCatalog.authKind !== 'manual'
      ? resolvedCatalog.authKind
      : 'none';
  const authKind = normalizeAuthKind(input.authKind, input.authHeaderValue ? (defaultAuth === 'none' ? 'bearer' : defaultAuth) : defaultAuth);
  const headerCheck = validateHeaderName(input.authHeaderName ?? resolvedCatalog?.defaultHeaderName, authKind);
  if (!headerCheck.ok) {
    return { ok: false, status: 400, code: 'BAD_INPUT', error: headerCheck.error };
  }

  const rawName = (typeof input.name === 'string' ? input.name.trim() : '') || resolvedCatalog?.name || new URL(endpointUrl).hostname;
  const name = rawName.slice(0, MAX_NAME_CHARS);
  const instructions =
    typeof input.instructions === 'string' && input.instructions.trim()
      ? input.instructions.trim().slice(0, MAX_INSTRUCTIONS_CHARS)
      : null;

  // Idempotent lookup: do not install a duplicate for the same account + project + endpoint.
  try {
    const existing = await env.DB.prepare(
      `SELECT ${PUBLIC_SELECT_COLUMNS} FROM mcp_external_servers
       WHERE account_id = ? AND endpoint_url = ? AND (project_id IS ? OR project_id = ?)
       LIMIT 1`,
    )
      .bind(accountId, endpointUrl, projectId, projectId)
      .first<PublicServerRow>();
    if (existing) {
      const mapped = mapRow(env, existing);
      const card = connectCardIfNeeded(env, mapped);
      return {
        ok: true,
        data: { connector: mapped, alreadyInstalled: true, probe: null, connectCard: card, catalogEntry: resolvedCatalog },
      };
    }

    const countRow = await env.DB.prepare('SELECT COUNT(*) AS n FROM mcp_external_servers WHERE account_id = ?')
      .bind(accountId)
      .first<{ n: number }>();
    if (Number(countRow?.n ?? 0) >= MAX_CONNECTORS_PER_ACCOUNT) {
      return {
        ok: false,
        status: 400,
        code: 'CONNECTOR_LIMIT_REACHED',
        error: `You can save at most ${MAX_CONNECTORS_PER_ACCOUNT} external connectors per account. Disconnect one before adding another.`,
      };
    }
  } catch (err) {
    if (MISSING_TABLE_OR_COL_RE.test(String(err))) {
      return { ok: false, status: 503, code: 'MIGRATION_REQUIRED', error: 'Connector Fabric needs migration 0088.' };
    }
    throw err;
  }

  const id = randomId('conn');
  let authHeaderEnc: string | null = null;
  let plainAuthHeader: { name: string; value: string } | null = null;
  if (typeof input.authHeaderValue === 'string' && input.authHeaderValue.trim()) {
    const credCheck = validateCredentialValue(input.authHeaderValue, authKind);
    if (!credCheck.ok) return { ok: false, status: 400, code: 'BAD_INPUT', error: credCheck.error };
    const enc = await encryptConnectorCredential(env, accountId, id, credCheck.value);
    if (!enc.ok) return enc;
    authHeaderEnc = enc.data;
    plainAuthHeader = { name: headerCheck.name, value: credCheck.value };
  }

  const now = Date.now();
  const shouldProbe = input.probe !== false;
  let probe: ProbeOutcome | null = null;
  let status: ConnectorStatus = authKind !== 'none' && !plainAuthHeader ? 'needs_auth' : 'needs_probe';
  let tools: readonly DiscoveredMcpTool[] = [];
  let allowedTools: string[] = [];
  let manifestHash: string | null = null;
  let oauthMetadata: OAuthDiscoveryMetadata | null = null;
  let lastError: string | null = null;
  let lastProbedAt: number | null = null;

  if (shouldProbe) {
    probe = await probeConnectorEndpoint(endpointUrl, { authHeader: plainAuthHeader, fetchers });
    lastProbedAt = Date.now();
    if (probe.ok) {
      status = probe.status;
      oauthMetadata = probe.oauthMetadata;
      if (probe.status === 'connected') {
        tools = probe.tools;
        allowedTools = [...probe.recommendedAllowedTools];
        manifestHash = probe.manifestHash;
      }
    } else if (authKind !== 'none' && !plainAuthHeader) {
      status = 'needs_auth';
      lastError = null;
    } else {
      status = 'error';
      lastError = probe.error.slice(0, 400);
    }
  }

  await env.DB.prepare(
    `INSERT INTO mcp_external_servers (
      id, account_id, project_id, catalog_id, name, endpoint_url,
      auth_header_enc, auth_kind, auth_header_name, allowed_tools_json,
      enabled, status, manifest_hash, manifest_json, pending_manifest_json,
      oauth_metadata_json, instructions, last_probed_at, last_error, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      accountId,
      projectId,
      resolvedCatalog?.id ?? null,
      name,
      endpointUrl,
      authHeaderEnc,
      authKind,
      headerCheck.name,
      JSON.stringify(allowedTools),
      status,
      manifestHash,
      JSON.stringify(tools),
      oauthMetadata ? JSON.stringify(oauthMetadata) : null,
      instructions,
      lastProbedAt,
      lastError,
      now,
      now,
    )
    .run();

  await recordAuditLogBestEffort(env, {
    org_id: auditOrgIdFor(accountId),
    actor_id: user.id,
    action: 'connector_created',
    target_id: id,
    details: { catalogId: resolvedCatalog?.id ?? null, authKind, status, toolCount: tools.length, allowedCount: allowedTools.length },
  });

  const saved = await getInstalledConnector(env, accountId, id);
  if (!saved) {
    return { ok: false, status: 500, code: 'INTERNAL_ERROR', error: 'Connector was saved but could not be reloaded.' };
  }
  const connectCard = connectCardIfNeeded(env, saved);

  return {
    ok: true,
    data: { connector: saved, alreadyInstalled: false, probe, connectCard, catalogEntry: resolvedCatalog },
  };
}

/** Re-probes an installed connector, recording SHA-256 drift without silently overwriting the pinned manifest. */
export async function reprobeInstalledConnector(
  env: Env,
  user: HostedIdentity,
  accountId: string,
  connectorId: string,
  fetchers?: ConnectorFetchers,
): Promise<ServiceResult<{ connector: InstalledConnector; probe: ProbeOutcome; diff: ToolManifestDiff | null }>> {
  if (!env.DB) return { ok: false, status: 503, code: 'DB_UNAVAILABLE', error: 'Database binding is not configured.' };
  const row = await env.DB.prepare('SELECT * FROM mcp_external_servers WHERE id = ? AND account_id = ? LIMIT 1')
    .bind(connectorId.trim(), accountId)
    .first<ExternalServerRow>();
  if (!row) return { ok: false, status: 404, code: 'NOT_FOUND', error: 'Connector not found.' };

  const decrypted = await decryptConnectorCredential(env, accountId, row.id, row.auth_header_enc);
  if (!decrypted.ok) return decrypted;
  const authHeader = decrypted.data ? { name: row.auth_header_name || 'Authorization', value: decrypted.data } : null;

  const probe = await probeConnectorEndpoint(row.endpoint_url, { authHeader, fetchers });
  const now = Date.now();
  const pinnedTools = safeJsonParse<DiscoveredMcpTool[]>(row.manifest_json, []);
  const currentAllowed = safeJsonParse<string[]>(row.allowed_tools_json, []);

  let nextStatus: ConnectorStatus = normalizeStatus(row.status);
  let nextManifestHash = row.manifest_hash ?? null;
  let nextManifestJson = row.manifest_json || '[]';
  let nextPendingJson = row.pending_manifest_json ?? null;
  let nextAllowedJson = JSON.stringify(currentAllowed);
  let nextOauthJson = row.oauth_metadata_json ?? null;
  let nextError: string | null = null;
  let diff: ToolManifestDiff | null = null;

  if (!probe.ok) {
    nextStatus = 'error';
    nextError = probe.error.slice(0, 400);
  } else if (probe.status === 'needs_auth') {
    nextStatus = 'needs_auth';
    if (probe.oauthMetadata) nextOauthJson = JSON.stringify(probe.oauthMetadata);
  } else if (!row.manifest_hash) {
    // First successful probe pins the manifest and sets least-privilege read-only defaults.
    nextStatus = 'connected';
    nextManifestHash = probe.manifestHash;
    nextManifestJson = JSON.stringify(probe.tools);
    nextPendingJson = null;
    nextAllowedJson = JSON.stringify(currentAllowed.length > 0 ? currentAllowed : probe.recommendedAllowedTools);
  } else if (probe.manifestHash === row.manifest_hash) {
    nextStatus = 'connected';
    nextPendingJson = null;
  } else {
    diff = diffToolManifests(pinnedTools, probe.tools);
    nextStatus = 'drift_detected';
    const pending: PendingManifestState = {
      hash: probe.manifestHash ?? '',
      tools: probe.tools,
      diff,
      detectedAt: now,
    };
    nextPendingJson = JSON.stringify(pending);
  }

  await env.DB.prepare(
    `UPDATE mcp_external_servers
     SET status = ?, manifest_hash = ?, manifest_json = ?, pending_manifest_json = ?,
         allowed_tools_json = ?, oauth_metadata_json = ?, last_probed_at = ?, last_error = ?, updated_at = ?
     WHERE id = ? AND account_id = ?`,
  )
    .bind(
      nextStatus,
      nextManifestHash,
      nextManifestJson,
      nextPendingJson,
      nextAllowedJson,
      nextOauthJson,
      now,
      nextError,
      now,
      row.id,
      accountId,
    )
    .run();

  await recordAuditLogBestEffort(env, {
    org_id: auditOrgIdFor(accountId),
    actor_id: user.id,
    action: nextStatus === 'drift_detected' ? 'connector_drift_detected' : 'connector_probed',
    target_id: row.id,
    details: { status: nextStatus, drifted: Boolean(diff?.drifted) },
  });

  const updated = await getInstalledConnector(env, accountId, row.id);
  if (!updated) return { ok: false, status: 500, code: 'INTERNAL_ERROR', error: 'Could not reload connector.' };
  return { ok: true, data: { connector: updated, probe, diff } };
}

export interface UpdateConnectorInput {
  name?: string;
  enabled?: boolean;
  allowedTools?: string[];
  instructions?: string | null;
  authKind?: ExternalAuthKind;
  authHeaderName?: string;
  authHeaderValue?: string;
  clearCredential?: boolean;
  approveDrift?: boolean;
}

export async function updateInstalledConnector(
  env: Env,
  user: HostedIdentity,
  accountId: string,
  connectorId: string,
  input: UpdateConnectorInput,
  fetchers?: ConnectorFetchers,
): Promise<ServiceResult<{ connector: InstalledConnector; probe: ProbeOutcome | null }>> {
  if (!env.DB) return { ok: false, status: 503, code: 'DB_UNAVAILABLE', error: 'Database binding is not configured.' };
  const row = await env.DB.prepare('SELECT * FROM mcp_external_servers WHERE id = ? AND account_id = ? LIMIT 1')
    .bind(connectorId.trim(), accountId)
    .first<ExternalServerRow>();
  if (!row) return { ok: false, status: 404, code: 'NOT_FOUND', error: 'Connector not found.' };

  let name = row.name;
  if (typeof input.name === 'string' && input.name.trim()) name = input.name.trim().slice(0, MAX_NAME_CHARS);

  const enabled = typeof input.enabled === 'boolean' ? (input.enabled ? 1 : 0) : row.enabled;
  let instructions = row.instructions ?? null;
  if (input.instructions === null) instructions = null;
  else if (typeof input.instructions === 'string') {
    const trimmed = input.instructions.trim();
    instructions = trimmed ? trimmed.slice(0, MAX_INSTRUCTIONS_CHARS) : null;
  }

  let authKind = normalizeAuthKind(input.authKind, normalizeAuthKind(row.auth_kind));
  const headerCheck = validateHeaderName(input.authHeaderName ?? row.auth_header_name, authKind);
  if (!headerCheck.ok) return { ok: false, status: 400, code: 'BAD_INPUT', error: headerCheck.error };

  let authHeaderEnc = row.auth_header_enc ?? null;
  let credentialChanged = false;
  if (input.clearCredential === true) {
    authHeaderEnc = null;
    if (authKind === 'bearer' || authKind === 'header') authKind = 'none';
    credentialChanged = true;
  } else if (typeof input.authHeaderValue === 'string' && input.authHeaderValue.trim()) {
    if (authKind === 'none') authKind = 'bearer';
    const credCheck = validateCredentialValue(input.authHeaderValue, authKind);
    if (!credCheck.ok) return { ok: false, status: 400, code: 'BAD_INPUT', error: credCheck.error };
    const enc = await encryptConnectorCredential(env, accountId, row.id, credCheck.value);
    if (!enc.ok) return enc;
    authHeaderEnc = enc.data;
    credentialChanged = true;
  }

  let manifestHash = row.manifest_hash ?? null;
  let manifestJson = row.manifest_json || '[]';
  let pendingManifestJson = row.pending_manifest_json ?? null;
  let status = normalizeStatus(row.status);
  let allowedTools = safeJsonParse<string[]>(row.allowed_tools_json, []);

  if (input.approveDrift === true && pendingManifestJson) {
    const pending = safeJsonParse<PendingManifestState | null>(pendingManifestJson, null);
    if (pending && pending.hash && Array.isArray(pending.tools)) {
      allowedTools = pruneAllowlistAfterDrift(allowedTools, pending.tools, pending.diff);
      manifestHash = pending.hash;
      manifestJson = JSON.stringify(pending.tools);
      pendingManifestJson = null;
      status = 'connected';
    }
  }

  if (Array.isArray(input.allowedTools)) {
    const knownTools = safeJsonParse<DiscoveredMcpTool[]>(manifestJson, []);
    const knownNames = new Set(knownTools.map((t) => t.name));
    allowedTools = [...new Set(input.allowedTools.filter((n): n is string => typeof n === 'string' && knownNames.has(n)))].sort();
  }

  const now = Date.now();
  await env.DB.prepare(
    `UPDATE mcp_external_servers
     SET name = ?, enabled = ?, instructions = ?, auth_kind = ?, auth_header_name = ?,
         auth_header_enc = ?, allowed_tools_json = ?, manifest_hash = ?, manifest_json = ?,
         pending_manifest_json = ?, status = ?, updated_at = ?
     WHERE id = ? AND account_id = ?`,
  )
    .bind(
      name,
      enabled,
      instructions,
      authKind,
      headerCheck.name,
      authHeaderEnc,
      JSON.stringify(allowedTools),
      manifestHash,
      manifestJson,
      pendingManifestJson,
      status,
      now,
      row.id,
      accountId,
    )
    .run();

  await recordAuditLogBestEffort(env, {
    org_id: auditOrgIdFor(accountId),
    actor_id: user.id,
    action: input.approveDrift ? 'connector_drift_approved' : 'connector_updated',
    target_id: row.id,
    details: { enabled: enabled === 1, credentialChanged, allowedCount: allowedTools.length },
  });

  if (credentialChanged && authHeaderEnc) {
    const reprobed = await reprobeInstalledConnector(env, user, accountId, row.id, fetchers);
    if (reprobed.ok) {
      return { ok: true, data: { connector: reprobed.data.connector, probe: reprobed.data.probe } };
    }
  }

  const updated = await getInstalledConnector(env, accountId, row.id);
  if (!updated) return { ok: false, status: 500, code: 'INTERNAL_ERROR', error: 'Could not reload connector.' };
  return { ok: true, data: { connector: updated, probe: null } };
}

export async function deleteInstalledConnector(
  env: Env,
  user: HostedIdentity,
  accountId: string,
  connectorId: string,
): Promise<boolean> {
  if (!env.DB || !connectorId.trim()) return false;
  const result = await env.DB.prepare('DELETE FROM mcp_external_servers WHERE id = ? AND account_id = ?')
    .bind(connectorId.trim(), accountId)
    .run();
  const deleted = Number(result.meta?.changes ?? 0) > 0;
  if (deleted) {
    await recordAuditLogBestEffort(env, {
      org_id: auditOrgIdFor(accountId),
      actor_id: user.id,
      action: 'connector_deleted',
      target_id: connectorId.trim(),
      details: { deleted: true },
    });
  }
  return deleted;
}

export interface ExternalToolCallOutput {
  readonly connectorId: string;
  readonly toolName: string;
  readonly manifestHash: string;
  readonly fencedText: string;
  readonly payload: Record<string, unknown>;
  readonly isError: boolean;
}

/**
 * Calls a pinned, explicitly allowlisted tool on an installed remote MCP connector.
 * Blocks drift_detected, needs_auth, disabled, and unpinned connectors, strips redirects
 * when credentials are sent, redacts secrets, and nonce-fences the upstream output.
 */
export async function callExternalConnectorTool(
  env: Env,
  user: HostedIdentity,
  accountId: string,
  input: { connectorId: string; toolName: string; arguments?: Record<string, unknown> },
  fetchers?: ConnectorFetchers,
): Promise<ServiceResult<ExternalToolCallOutput>> {
  if (!env.DB) return { ok: false, status: 503, code: 'DB_UNAVAILABLE', error: 'Database binding is not configured.' };
  const row = await env.DB.prepare('SELECT * FROM mcp_external_servers WHERE id = ? AND account_id = ? LIMIT 1')
    .bind(input.connectorId.trim(), accountId)
    .first<ExternalServerRow>();
  if (!row) return { ok: false, status: 404, code: 'NOT_FOUND', error: 'Connector not found.' };

  if (Number(row.enabled) === 0) {
    return { ok: false, status: 403, code: 'CONNECTOR_DISABLED', error: 'This connector is disabled. Enable it in Settings first.' };
  }
  if (row.status === 'drift_detected') {
    return {
      ok: false,
      status: 409,
      code: 'CONNECTOR_DRIFT_DETECTED',
      error: `Blocked: ${row.name} changed its tool manifest since pinning. Review and re-pin it at ${connectorSettingsUrl(env, row.id)}.`,
    };
  }
  if (row.status === 'needs_auth') {
    return {
      ok: false,
      status: 401,
      code: 'CONNECTOR_NEEDS_AUTH',
      error: `${row.name} requires authentication. Finish setup at ${connectorSettingsUrl(env, row.id)}.`,
    };
  }
  if (!row.manifest_hash) {
    return {
      ok: false,
      status: 409,
      code: 'CONNECTOR_NOT_PINNED',
      error: `${row.name} has not been probed and pinned yet. Probe it first before calling tools.`,
    };
  }

  const toolName = String(input.toolName || '').trim();
  const allowedTools = safeJsonParse<string[]>(row.allowed_tools_json, []);
  if (!toolName || !allowedTools.includes(toolName)) {
    return {
      ok: false,
      status: 403,
      code: 'CONNECTOR_TOOL_NOT_ALLOWED',
      error: `Tool "${toolName}" is not enabled on ${row.name}. Only allowlisted tools may run; review toggles at ${connectorSettingsUrl(env, row.id)}.`,
    };
  }

  const decrypted = await decryptConnectorCredential(env, accountId, row.id, row.auth_header_enc);
  if (!decrypted.ok) return decrypted;
  const authHeader = decrypted.data ? { name: row.auth_header_name || 'Authorization', value: decrypted.data } : null;

  const rpc = await postMcpRpc(
    row.endpoint_url,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: toolName, arguments: input.arguments ?? {} },
    },
    { authHeader, timeoutMs: CALL_TIMEOUT_MS, maxBytes: MAX_CALL_BYTES, fetchers },
  );

  if (!rpc.ok) {
    return { ok: false, status: 502, code: 'CONNECTOR_UNREACHABLE', error: `Connector call failed: ${rpc.error}.` };
  }
  if (rpc.status === 401 || rpc.status === 403) {
    await env.DB.prepare('UPDATE mcp_external_servers SET status = ?, updated_at = ? WHERE id = ? AND account_id = ?')
      .bind('needs_auth', Date.now(), row.id, accountId)
      .run()
      .catch(() => undefined);
    return {
      ok: false,
      status: 401,
      code: 'CONNECTOR_NEEDS_AUTH',
      error: `${row.name} rejected the stored credential (HTTP ${rpc.status}). Update it at ${connectorSettingsUrl(env, row.id)}.`,
    };
  }
  if (rpc.status < 200 || rpc.status >= 300 || !rpc.payload) {
    return {
      ok: false,
      status: 502,
      code: 'CONNECTOR_HTTP_ERROR',
      error: `${row.name} returned HTTP ${rpc.status} or an unreadable response.`,
    };
  }

  const redacted = redactSensitive(rpc.payload) as Record<string, unknown>;
  const rpcResult =
    redacted.result && typeof redacted.result === 'object' && !Array.isArray(redacted.result)
      ? (redacted.result as Record<string, unknown>)
      : null;
  const isError = Boolean(redacted.error) || rpcResult?.isError === true;
  const fencedText = wrapUntrustedContent('UNTRUSTED_CONNECTOR_DATA', JSON.stringify(redacted), {
    nonce: true,
    maxChars: 24_000,
  });

  await recordAuditLogBestEffort(env, {
    org_id: auditOrgIdFor(accountId),
    actor_id: user.id,
    action: 'connector_tool_call',
    target_id: row.id,
    details: { toolName, isError },
  });

  return {
    ok: true,
    data: {
      connectorId: row.id,
      toolName,
      manifestHash: row.manifest_hash,
      fencedText,
      payload: redacted,
      isError,
    },
  };
}
