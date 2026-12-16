-- Track MK-3: approved publish (first target: WordPress). Plan: docs/plans/digital-marketing-suite.md section 8.
--
-- prepared_assets stays Prepare-only: its status CHECK still forbids 'published'. The three
-- ADD COLUMNs below say where an asset would go. ADD COLUMN is not idempotent, so confirm with
-- `migrations list` that this file is unapplied before running it by hand.
ALTER TABLE prepared_assets ADD COLUMN project_id TEXT;
ALTER TABLE prepared_assets ADD COLUMN channel TEXT;
ALTER TABLE prepared_assets ADD COLUMN scheduled_for INTEGER;

-- Which staff may approve a publish for the account that owns the workspace. Default 0: only the
-- account owner approves until the owner grants it. client_viewer never approves, whatever this says.
ALTER TABLE client_workspace_members ADD COLUMN publish_approver INTEGER NOT NULL DEFAULT 0;

-- One row per client property. token_enc is AES-GCM in the crmBridgeCrypto format (v1:<iv>:<ct>),
-- with the account id as additional authenticated data. It is never exported.
CREATE TABLE IF NOT EXISTS connector_connections (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('wordpress')),
  external_id TEXT NOT NULL,
  scopes TEXT NOT NULL DEFAULT '',
  token_enc TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (account_id, project_id, provider, external_id)
);

CREATE INDEX IF NOT EXISTS idx_connector_connections_account
  ON connector_connections(account_id, project_id);

-- One row per approved publish attempt. status 'handed_off' means the destination accepted the item
-- (a WordPress draft or a scheduled post). 'unknown' needs a read-back and is never retried by code.
CREATE TABLE IF NOT EXISTS asset_publications (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  asset_body_hash TEXT NOT NULL,
  target TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  approval_id TEXT NOT NULL,
  effect_key TEXT,
  remote_id TEXT,
  remote_url TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'handed_off', 'published', 'unknown', 'failed', 'cancelled')),
  scheduled_for INTEGER,
  detail TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_asset_publications_approval
  ON asset_publications(approval_id);

CREATE INDEX IF NOT EXISTS idx_asset_publications_account
  ON asset_publications(account_id, project_id, created_at DESC);
