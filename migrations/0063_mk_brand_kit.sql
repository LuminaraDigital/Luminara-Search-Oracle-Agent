-- 0063_mk_brand_kit.sql
-- Track MK-1: one brand kit per account, or per project when project_id is set ('' means the account default).
-- Additive only. The kit holds voice rules, banned words, approved claims (each with a source and optional
-- expiry), regulated topics, jurisdictions, a brand archetype and up to two emotional hooks, as JSON.
-- Gated by MK_ASSET_CHECK_ENABLED. In the privacy export and in account deletion.

CREATE TABLE IF NOT EXISTS brand_kits (
  account_id TEXT NOT NULL,
  project_id TEXT NOT NULL DEFAULT '',
  kit_json TEXT NOT NULL,
  updated_by TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, project_id)
);
