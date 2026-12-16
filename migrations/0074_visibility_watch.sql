-- Visibility Watch, approval inbox, run ledger, and inbound LSI events.
-- Additive only: new tables, no change to an existing table. Safe to run twice.
-- The daily cron reads these only when VISIBILITY_WATCH_ENABLED is on.
-- Rollback: drop the tables below. With the flags off the Worker never reads them.

CREATE TABLE IF NOT EXISTS visibility_watches (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  domain TEXT NOT NULL,
  project_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  next_run_at INTEGER NOT NULL,
  last_run_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, domain)
);

CREATE INDEX IF NOT EXISTS idx_visibility_watches_due
  ON visibility_watches(enabled, next_run_at);

CREATE TABLE IF NOT EXISTS visibility_watch_snapshots (
  watch_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  signals_json TEXT NOT NULL,
  checked_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS visibility_watch_findings (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  watch_id TEXT NOT NULL,
  changes_json TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_visibility_watch_findings_account
  ON visibility_watch_findings(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS visibility_approvals (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  finding_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('proposed_fix', 'listing_review')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_visibility_approvals_account
  ON visibility_approvals(account_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS visibility_watch_runs (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  watch_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('baseline', 'no_change', 'changed', 'changed_llm_blocked', 'error')),
  cost_cents INTEGER NOT NULL DEFAULT 0,
  llm_called INTEGER NOT NULL DEFAULT 0 CHECK (llm_called IN (0, 1)),
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_visibility_watch_runs_account
  ON visibility_watch_runs(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS visibility_watch_spend (
  account_id TEXT NOT NULL,
  period_key TEXT NOT NULL,
  spent_cents INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, period_key)
);

CREATE TABLE IF NOT EXISTS lsi_inbound_events (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
