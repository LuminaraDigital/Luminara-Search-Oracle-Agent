-- Opt-in local brief and the one row written per account per slot.

ALTER TABLE social_accounts ADD COLUMN brief_opt_in INTEGER NOT NULL DEFAULT 0;
ALTER TABLE social_accounts ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'UTC';
ALTER TABLE social_accounts ADD COLUMN last_brief_on TEXT;
ALTER TABLE social_accounts ADD COLUMN last_review_on TEXT;

CREATE TABLE IF NOT EXISTS social_briefs (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  local_on TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, kind, local_on),
  CHECK (kind IN ('idea', 'review'))
);

CREATE INDEX IF NOT EXISTS idx_social_briefs_account
  ON social_briefs(account_id, created_at DESC);
