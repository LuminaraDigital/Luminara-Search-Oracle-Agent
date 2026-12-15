-- Migration 0063: Opt-in clean-room trajectory consent (default OFF) and R2 trace inventory.
-- Supports GDPR/privacy erasure cascading across D1 refs and R2 trajectory objects.

CREATE TABLE IF NOT EXISTS training_consent (
  account_id TEXT PRIMARY KEY,
  opt_in INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS training_trace_refs (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  source_model TEXT NOT NULL,
  provider TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_training_trace_refs_account
  ON training_trace_refs(account_id, deleted_at, created_at DESC);
