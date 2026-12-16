-- Opt-in Suite workspace to LSI org link. A code and a credential are stored as hashes.
-- Unlink sets revoked_at on the link and every credential in one write.

CREATE TABLE IF NOT EXISTS suite_lsi_links (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  lsi_org_id TEXT NOT NULL,
  code_hash TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'linked', 'revoked')),
  consented_at INTEGER,
  revoked_at INTEGER,
  monthly_cap INTEGER NOT NULL DEFAULT 20,
  mcp_calls INTEGER NOT NULL DEFAULT 0,
  mcp_period TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, lsi_org_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS suite_lsi_links_code
  ON suite_lsi_links (code_hash) WHERE code_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS suite_lsi_credentials (
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  lsi_org_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,
  monthly_cap INTEGER NOT NULL,
  calls_used INTEGER NOT NULL DEFAULT 0,
  period_key TEXT NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS suite_lsi_receipts (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  direction TEXT NOT NULL,
  event_type TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
