-- Track MK-2: model-written marketing drafts, stored as prepared_assets rows with new kinds.
-- prepared_assets.kind is plain TEXT with no CHECK (migration 0014), so social_post, email, gbp_post,
-- faq_block and video_script need no table rebuild. This side table holds what prepared_assets cannot:
-- the structured segments, the check result, provenance and the edit trail, one row per asset.
-- The finding-or-decision rule is enforced by the route (ANCHOR_REQUIRED), not by a CHECK.
-- Additive only. Gated by MK_DRAFTS_ENABLED. In the privacy export and in account deletion.

CREATE TABLE IF NOT EXISTS marketing_drafts (
  asset_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  -- The signed-in account that spent the quota. Differs from account_id when a client workspace owns the data.
  billed_account_id TEXT NOT NULL DEFAULT '',
  project_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT '',
  finding_id TEXT,
  decision_id TEXT,
  segments_json TEXT NOT NULL,
  original_segments_json TEXT NOT NULL,
  check_status TEXT NOT NULL,
  check_json TEXT NOT NULL DEFAULT '{}',
  model TEXT NOT NULL DEFAULT '',
  prompt_version TEXT NOT NULL DEFAULT '',
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  byok INTEGER NOT NULL DEFAULT 0,
  corrected_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_marketing_drafts_account
  ON marketing_drafts(account_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_marketing_drafts_billed
  ON marketing_drafts(billed_account_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_marketing_drafts_anchor
  ON marketing_drafts(account_id, finding_id, decision_id);

-- Real token counts from the provider, when it returns usage. NULL means the call reported none.
ALTER TABLE cost_events ADD COLUMN tokens_in INTEGER;
ALTER TABLE cost_events ADD COLUMN tokens_out INTEGER;
