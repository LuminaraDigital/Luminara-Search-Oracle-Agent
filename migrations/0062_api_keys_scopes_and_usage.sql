-- Migration 0062: Scoped API keys (expiry, RPM, monthly budget caps) and token-level cost metering.
-- Additive only; safe on existing rows (NULL defaults preserve legacy keys and cost events).

ALTER TABLE api_keys ADD COLUMN scopes_json TEXT;
ALTER TABLE api_keys ADD COLUMN expires_at INTEGER;
ALTER TABLE api_keys ADD COLUMN rpm_limit INTEGER;
ALTER TABLE api_keys ADD COLUMN monthly_budget_cents INTEGER;

ALTER TABLE cost_events ADD COLUMN prompt_tokens INTEGER;
ALTER TABLE cost_events ADD COLUMN completion_tokens INTEGER;
ALTER TABLE cost_events ADD COLUMN model_id TEXT;
ALTER TABLE cost_events ADD COLUMN microcents_billed INTEGER;

CREATE INDEX IF NOT EXISTS idx_cost_events_credential_window
  ON cost_events(credential_kind, credential_id, created_at);
