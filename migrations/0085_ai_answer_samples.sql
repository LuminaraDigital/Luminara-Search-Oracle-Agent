-- MK-2b: AI answer samples kept per account, so topics where an answer cited a rival and not the
-- business can become findings later. One row per buyer question per sample. The answer text is not
-- kept, only which domains were cited. Additive: new table, no change to existing ones.
-- Rollback: DROP TABLE ai_answer_samples;
CREATE TABLE IF NOT EXISTS ai_answer_samples (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  domain TEXT NOT NULL,
  query TEXT NOT NULL,
  provider TEXT NOT NULL,
  business_cited INTEGER NOT NULL DEFAULT 0,
  cited_domains_json TEXT NOT NULL DEFAULT '[]',
  answered_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_answer_samples_unique
  ON ai_answer_samples(account_id, domain, query, answered_at);

CREATE INDEX IF NOT EXISTS idx_ai_answer_samples_account_domain
  ON ai_answer_samples(account_id, domain, answered_at DESC);
