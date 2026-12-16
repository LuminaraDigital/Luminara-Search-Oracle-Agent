-- Migration 0079: decision checks (Allora fix retest, Phase 1; spec 0033).
-- One row per server re-check of a committed weekly decision: the check, the page it reads,
-- the baseline and, later, the retest. No column holds fetched page text; *_code values come
-- from the closed lists in services/audit/ruleDefinitions.ts.
-- Additive only: one new table and its indexes, no change to an existing table. Safe to run twice.
-- Nothing writes here until DECISION_CHECKS_ENABLED is on (worker/decisionCheckFlags.ts).
-- Privacy: exported and deleted with the account (worker/privacyService.ts) and moved on account
-- link (worker/userStore.ts). Graded rows are purged 180 days after updated_at (Phase 2 job).
-- Rollback: the Worker with the flag off never reads this table; dropping it is optional.

CREATE TABLE IF NOT EXISTS decision_checks (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  decision_id TEXT NOT NULL,
  domain TEXT NOT NULL,
  target_host TEXT NOT NULL,
  target_url TEXT NOT NULL CHECK (length(target_url) <= 1100),
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('rule','action')),
  trigger_id TEXT NOT NULL,
  check_id TEXT NOT NULL,
  baseline_status TEXT NOT NULL CHECK (baseline_status IN ('pass','fail','not_measured')),
  baseline_code TEXT NOT NULL,
  baseline_http_status INTEGER,
  baseline_at INTEGER NOT NULL,
  due_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  auto_retest INTEGER NOT NULL DEFAULT 0,
  retest_status TEXT CHECK (retest_status IS NULL OR retest_status IN ('pass','fail','not_measured')),
  retest_code TEXT,
  retest_http_status INTEGER,
  retest_at INTEGER,
  retest_attempts INTEGER NOT NULL DEFAULT 0,
  manual_retest_at INTEGER,
  notified_at INTEGER,
  outcome TEXT CHECK (outcome IS NULL OR outcome IN
    ('cleared','still_present','not_reproduced','not_measured','superseded','expired')),
  state TEXT NOT NULL CHECK (state IN ('open','graded')),
  lease_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (decision_id, check_id, target_url),
  CHECK (state <> 'graded' OR outcome IS NOT NULL),
  CHECK (state <> 'open' OR outcome IS NULL)
);
CREATE INDEX IF NOT EXISTS idx_decision_checks_due ON decision_checks(state, due_at);
CREATE INDEX IF NOT EXISTS idx_decision_checks_account_state ON decision_checks(account_id, state);
CREATE INDEX IF NOT EXISTS idx_decision_checks_decision ON decision_checks(decision_id);
CREATE INDEX IF NOT EXISTS idx_decision_checks_site ON decision_checks(domain, updated_at);
CREATE INDEX IF NOT EXISTS idx_decision_checks_lease ON decision_checks(lease_until) WHERE lease_until IS NOT NULL;
