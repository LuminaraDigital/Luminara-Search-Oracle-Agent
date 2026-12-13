-- Monday visibility briefing, one row per agency per UTC Monday.
-- Additive. The daily cron writes a row only when VISIBILITY_WATCH_ENABLED is on and the fire is a Monday.
-- Rollback: DROP TABLE visibility_briefings. With the flag off the Worker never reads it.

CREATE TABLE IF NOT EXISTS visibility_briefings (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  week_key TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, week_key)
);

CREATE INDEX IF NOT EXISTS idx_visibility_briefings_account
  ON visibility_briefings(account_id, created_at DESC);
