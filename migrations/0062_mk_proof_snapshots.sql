-- MK-P: Search Console readings for the client proof report.
-- A new table, not a kind on project_measurement_snapshots, so that table's CHECK is never rebuilt.
-- One row is one searchanalytics.query total for a property and a date range. end_date is the last
-- day Google reported (it lags 2 to 3 days); measured_at is when we fetched it.
-- These rows never go into model prompts.

CREATE TABLE IF NOT EXISTS mk_gsc_snapshots (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  site_url TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  measured_at INTEGER NOT NULL,
  clicks INTEGER NOT NULL CHECK (clicks >= 0),
  impressions INTEGER NOT NULL CHECK (impressions >= 0),
  ctr REAL NOT NULL CHECK (ctr >= 0),
  position REAL NOT NULL CHECK (position >= 0),
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, project_id, site_url, start_date, end_date)
);

CREATE INDEX IF NOT EXISTS idx_mk_gsc_snapshots_project
  ON mk_gsc_snapshots(account_id, project_id, end_date DESC);
