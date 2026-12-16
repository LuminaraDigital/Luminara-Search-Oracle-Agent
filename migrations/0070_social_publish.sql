-- Approved voice profile and a Buffer token for one account.
-- The token column is encrypted. Privacy export lists every column except it.

CREATE TABLE IF NOT EXISTS social_accounts (
  account_id TEXT PRIMARY KEY,
  voice_text TEXT,
  voice_approved_at INTEGER,
  buffer_token_enc TEXT,
  buffer_profile_id TEXT,
  updated_at INTEGER NOT NULL
);
