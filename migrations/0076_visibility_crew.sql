-- Persistent crew log. One row per action a Watcher, Fixer, Checker or Reporter takes.
-- Additive. Read only when VISIBILITY_CREW_ENABLED is on.
-- Rollback: DROP TABLE visibility_crew_log.

CREATE TABLE IF NOT EXISTS visibility_crew_log (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('watcher', 'fixer', 'checker', 'reporter')),
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_visibility_crew_log_account
  ON visibility_crew_log(account_id, created_at DESC);
