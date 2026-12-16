-- White-label brand, public scorecards, referrals and agent templates.
-- Additive. Read only when VISIBILITY_GROWTH_ENABLED is on.
-- Rollback: drop the tables below. With the flag off the Worker never reads them.

CREATE TABLE IF NOT EXISTS visibility_brands (
  account_id TEXT PRIMARY KEY,
  org_name TEXT NOT NULL,
  brand_name TEXT NOT NULL,
  accent TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS visibility_clients (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_visibility_clients_account
  ON visibility_clients(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS visibility_scorecards (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  domain TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS visibility_scorecard_views (
  id TEXT PRIMARY KEY,
  scorecard_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  viewed_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_visibility_scorecard_views_card
  ON visibility_scorecard_views(scorecard_id, viewed_at DESC);

CREATE TABLE IF NOT EXISTS visibility_referrals (
  code TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS visibility_referral_signups (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  account_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (code, account_id)
);

CREATE TABLE IF NOT EXISTS visibility_agent_templates (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  name TEXT NOT NULL,
  body TEXT NOT NULL,
  installed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS visibility_listing_drafts (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  address TEXT NOT NULL,
  schema_json TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
