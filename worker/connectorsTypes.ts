/**
 * Shared types and host-authored Connect Card helpers for the Luminara Connector Fabric.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { webappOrigin } from './agentReportService';
import type {
  ConnectorStatus,
  DiscoveredMcpTool,
  ExternalAuthKind,
  OAuthDiscoveryMetadata,
  ToolManifestDiff,
  summarizeToolRisks,
} from '../services/connectors/catalog';

export interface PendingManifestState {
  readonly hash: string;
  readonly tools: readonly DiscoveredMcpTool[];
  readonly diff: ToolManifestDiff;
  readonly detectedAt: number;
}

export interface InstalledConnector {
  readonly id: string;
  readonly projectId: string | null;
  readonly catalogId: string | null;
  readonly name: string;
  readonly endpointUrl: string;
  readonly authKind: ExternalAuthKind;
  readonly authHeaderName: string;
  readonly hasCredential: boolean;
  readonly enabled: boolean;
  readonly status: ConnectorStatus;
  readonly allowedTools: readonly string[];
  readonly tools: readonly DiscoveredMcpTool[];
  readonly toolSummary: ReturnType<typeof summarizeToolRisks>;
  readonly manifestHash: string | null;
  readonly pendingDrift: PendingManifestState | null;
  readonly oauthMetadata: OAuthDiscoveryMetadata | null;
  readonly instructions: string | null;
  readonly lastProbedAt: number | null;
  readonly lastError: string | null;
  readonly connectUrl: string;
  readonly firstAction: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface NativeConnectorStatus {
  readonly catalogId: 'gsc_readonly' | 'luminara_crm';
  readonly name: string;
  readonly enabled: boolean;
  readonly connected: boolean;
  readonly status: ConnectorStatus;
  readonly detail: string;
  readonly connectUrl: string;
}

export interface ConnectCard {
  readonly kind: 'connector_connect';
  readonly connectorId: string;
  readonly name: string;
  readonly status: ConnectorStatus;
  readonly authKind: ExternalAuthKind | 'native' | 'manual';
  readonly authHeaderName: string;
  readonly connectUrl: string;
  readonly message: string;
  readonly oauthMetadata: OAuthDiscoveryMetadata | null;
}

export type ServiceResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string };

export function isNonHumanAgentCaller(request: Request, user: HostedIdentity): boolean {
  const authHeader = (request.headers.get('Authorization') || '').trim();
  if (/^Bearer\s+(lm_live_|mcp_|lm_hab_)/i.test(authHeader)) return true;
  if (user.id.startsWith('apk:') || user.id.startsWith('hab:')) return true;
  return false;
}

export function connectorSettingsUrl(env: Env, connectorId?: string): string {
  const origin = webappOrigin(env);
  if (!connectorId) return `${origin}/?settings=connectors`;
  return `${origin}/?settings=connectors&connect=${encodeURIComponent(connectorId)}`;
}

/** Fixed-wording host-authored connect card; never embeds caller or upstream strings in `message`. */
export function buildConnectCard(
  env: Env,
  input: {
    connectorId: string;
    name: string;
    status: ConnectorStatus;
    authKind: ExternalAuthKind | 'native' | 'manual';
    authHeaderName?: string;
    oauthMetadata?: OAuthDiscoveryMetadata | null;
  },
): ConnectCard {
  const connectUrl = connectorSettingsUrl(env, input.connectorId);
  let message: string;
  if (input.status === 'drift_detected') {
    message = 'This connector changed its tool manifest since it was pinned. Open Luminara Settings to review the diff and re-pin before calling it.';
  } else if (input.authKind === 'oauth') {
    message = 'Open Luminara Settings to sign in with OAuth (PKCE) or save a personal access token (Bearer). Never paste tokens into chat.';
  } else if (input.authKind === 'native') {
    message = 'Open Luminara Settings to finish connecting this built-in integration.';
  } else if (input.authKind === 'manual') {
    message = 'This connector uses copy-ready packs instead of a live remote endpoint. Open Luminara Settings for setup details.';
  } else {
    message = 'Open Luminara Settings to enter your credential directly into the encrypted vault. Never paste secrets into chat.';
  }
  return {
    kind: 'connector_connect',
    connectorId: input.connectorId,
    name: input.name,
    status: input.status,
    authKind: input.authKind,
    authHeaderName: input.authHeaderName || 'Authorization',
    connectUrl,
    message,
    oauthMetadata: input.oauthMetadata ?? null,
  };
}

export function connectCardIfNeeded(env: Env, connector: InstalledConnector): ConnectCard | null {
  if (connector.status !== 'needs_auth' && connector.status !== 'drift_detected') return null;
  return buildConnectCard(env, {
    connectorId: connector.id,
    name: connector.name,
    status: connector.status,
    authKind: connector.authKind,
    authHeaderName: connector.authHeaderName,
    oauthMetadata: connector.oauthMetadata,
  });
}
