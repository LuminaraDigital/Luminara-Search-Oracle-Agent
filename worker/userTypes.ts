/** Shared identity shape for hosted-key quota and user persistence. */
export type HostedIdentity = {
  /** Login key: Telegram uses String(id); Firebase uses `fb:{uid}`. */
  id: string;
  source: 'telegram' | 'firebase';
  email?: string;
  name?: string;
  /** Set from the Firebase token at login. Undefined leaves the stored flag alone. */
  emailVerified?: boolean;
  /**
   * Shared billing + workspace id after upsert/link.
   * Stars, TON, and (later) Stripe all write `sub:{accountId}`.
   */
  accountId?: string;
};

/**
 * Which credential authenticated an MCP call (Agent Passport tier 2: agent client).
 * `scopes: null` means unrestricted (API keys and cookie sessions today, legacy
 * OAuth tokens until their TTL drains). Scope strings: `mcp:free`, `mcp:research`.
 */
export type McpCredential = {
  kind: 'api_key' | 'oauth' | 'session' | 'habitat' | 'lsi_link';
  /** api_keys.id for api_key, the token record id for habitat; null otherwise. Never a secret. */
  id: string | null;
  scopes: string[] | null;
  /** OAuth dynamic client id. Null for API keys, sessions, and tokens minted before this field. */
  clientId?: string | null;
  /** Project a habitat token is locked to. */
  projectId?: string | null;
  /** Domain of that project. */
  domain?: string | null;
  /** Highest tool risk a habitat token may call. Destructive is never granted. */
  maxRisk?: 'read' | 'write' | null;
  /** Optional per-key RPM / monthly spend ceilings for hosted api_key callers. */
  rpmLimit?: number | null;
  monthlyBudgetCents?: number | null;
};

/** Default credential for callers that predate credential plumbing (tests, cookie sessions). */
export const SESSION_MCP_CREDENTIAL: McpCredential = { kind: 'session', id: null, scopes: null };

/** True when the credential may run hosted paid research. */
export function credentialAllowsResearch(credential: McpCredential): boolean {
  return (
    credential.scopes === null ||
    credential.scopes.includes('mcp:research') ||
    credential.scopes.includes('seo:audit')
  );
}

/** Enterprise Role-Based Access Control (RBAC) roles */
export type OrgRole = 'owner' | 'admin' | 'analyst' | 'auditor' | 'viewer';

/** Granular enterprise permissions */
export type OrgPermission =
  | 'canManageOrg'
  | 'canManageKeys'
  | 'canAudit'
  | 'canExport'
  | 'canViewLogs';

export type Organization = {
  id: string;
  name: string;
  slug: string;
  tier: 'standard' | 'growth' | 'agency' | 'enterprise';
  created_at: number;
  updated_at: number;
};

export type OrganizationMembership = {
  org_id: string;
  user_id: string;
  role: OrgRole;
  status: 'active' | 'invited' | 'suspended';
  joined_at: number;
};

export type AuditLogEntry = {
  id: string;
  org_id: string;
  actor_id: string;
  action: string;
  target_id?: string;
  details?: Record<string, unknown> | string;
  ip_address?: string;
  user_agent?: string;
  prev_hash?: string;
  hash: string;
  created_at: number;
};

export type EncryptedKeyBag = {
  ciphertext: string;
  iv: string;
  salt: string;
  v: number;
};
