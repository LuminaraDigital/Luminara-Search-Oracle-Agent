-- Atomic single-use redemption ledger for RFC 8628 device OAuth grants (migration 0064).
CREATE TABLE IF NOT EXISTS device_oauth_redemptions (
  device_hash TEXT PRIMARY KEY,
  redeemed_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_device_oauth_redemptions_expires
  ON device_oauth_redemptions (expires_at);
