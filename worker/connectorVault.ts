/**
 * Stored credentials for outside destinations, one row per client property (Track MK-3).
 *
 * The secret is encrypted with the same primitive as the CRM passport (crmBridgeCrypto.ts: AES-256-GCM,
 * `v1:<iv>:<ciphertext>`, the account id as additional authenticated data), under its own key,
 * CONNECTOR_ENCRYPTION_KEY, so one leaked or rotated key never opens the other store. The plaintext never
 * leaves this module except to the executor that needs it, and is never exported, logged or returned.
 */
import type { Env } from './env';
import { decryptPassportToken, encryptPassportToken, isStrongBridgeSecret } from './crmBridgeCrypto';

export type ConnectorProvider = 'wordpress';

export type ConnectionSummary = {
  id: string;
  projectId: string;
  provider: ConnectorProvider;
  externalId: string;
  scopes: string;
  createdAt: number;
};

type Row = {
  id: string;
  project_id: string;
  provider: string;
  external_id: string;
  scopes: string;
  token_enc: string;
  created_at: number;
};

function toSummary(row: Row): ConnectionSummary {
  return {
    id: row.id,
    projectId: row.project_id,
    provider: row.provider as ConnectorProvider,
    externalId: row.external_id,
    scopes: row.scopes,
    createdAt: row.created_at,
  };
}

export async function saveConnection(
  env: Env,
  input: {
    accountId: string;
    projectId: string;
    provider: ConnectorProvider;
    externalId: string;
    scopes: string;
    secret: string;
  },
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  if (!env.DB) return { ok: false, error: 'Database unavailable' };
  const key = (env.CONNECTOR_ENCRYPTION_KEY || '').trim();
  if (!isStrongBridgeSecret(env, key)) return { ok: false, error: 'Connector encryption is not configured.' };
  const tokenEnc = await encryptPassportToken(input.secret, key, input.accountId);
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO connector_connections
       (id, account_id, project_id, provider, external_id, scopes, token_enc, key_version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(account_id, project_id, provider, external_id)
     DO UPDATE SET token_enc = excluded.token_enc, scopes = excluded.scopes, key_version = 1, updated_at = excluded.updated_at`,
  )
    .bind(crypto.randomUUID(), input.accountId, input.projectId, input.provider, input.externalId, input.scopes, tokenEnc, now, now)
    .run();
  const row = await env.DB.prepare(
    `SELECT id FROM connector_connections WHERE account_id = ? AND project_id = ? AND provider = ? AND external_id = ?`,
  )
    .bind(input.accountId, input.projectId, input.provider, input.externalId)
    .first<{ id: string }>();
  return row ? { ok: true, id: row.id } : { ok: false, error: 'Could not save the connection.' };
}

export async function listConnections(env: Env, accountId: string, projectId: string): Promise<ConnectionSummary[]> {
  if (!env.DB) return [];
  const res = await env.DB.prepare(
    `SELECT id, project_id, provider, external_id, scopes, token_enc, created_at
     FROM connector_connections WHERE account_id = ? AND project_id = ? ORDER BY created_at`,
  )
    .bind(accountId, projectId)
    .all<Row>();
  return (res.results ?? []).map(toSummary);
}

/** The summary plus the decrypted secret, for the executor only. Null for a missing, foreign or undecryptable row. */
export async function getConnectionWithSecret(
  env: Env,
  accountId: string,
  connectionId: string,
): Promise<{ summary: ConnectionSummary; secret: string } | null> {
  if (!env.DB) return null;
  const key = (env.CONNECTOR_ENCRYPTION_KEY || '').trim();
  if (!key) return null;
  const row = await env.DB.prepare(
    `SELECT id, project_id, provider, external_id, scopes, token_enc, created_at
     FROM connector_connections WHERE id = ? AND account_id = ?`,
  )
    .bind(connectionId, accountId)
    .first<Row>();
  if (!row) return null;
  try {
    const secret = await decryptPassportToken(row.token_enc, key, accountId, env.CONNECTOR_ENCRYPTION_KEY_PREVIOUS);
    return { summary: toSummary(row), secret };
  } catch {
    return null;
  }
}

export async function deleteConnection(env: Env, accountId: string, connectionId: string): Promise<boolean> {
  if (!env.DB) return false;
  const res = await env.DB.prepare(`DELETE FROM connector_connections WHERE id = ? AND account_id = ?`)
    .bind(connectionId, accountId)
    .run();
  return Number(res.meta?.changes ?? 0) > 0;
}

/**
 * Which providers can have their credential revoked from our side. WordPress cannot: an application
 * password is removed by its owner on their own site (Users > Profile), and a remote revoke using the
 * password itself is not verified to work, so none is attempted. Account deletion therefore moves scheduled posts back to draft with
 * the credential, then deletes the stored copy, and the owner is told to remove the password on the site.
 */
export const PROVIDER_REVOKES_REMOTELY: Record<ConnectorProvider, boolean> = { wordpress: false };
