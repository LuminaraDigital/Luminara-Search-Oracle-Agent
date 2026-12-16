-- Migration 0088: Connector Fabric metadata on mcp_external_servers (created in 0059).
-- Stores catalog link, auth mode, pinned SHA-256 tool manifest, pending drift payload,
-- optional RFC 9728 OAuth discovery metadata, per-connector instructions, and probe state.
-- Additive only: no change to existing columns. Safe to run once via wrangler d1 migrations.
-- Privacy: worker/privacyTables.ts exports named non-secret columns only (never auth_header_enc);
-- worker/privacyService.ts already deletes mcp_external_servers rows by account_id on erasure.

ALTER TABLE mcp_external_servers ADD COLUMN catalog_id TEXT;
ALTER TABLE mcp_external_servers ADD COLUMN auth_kind TEXT NOT NULL DEFAULT 'none' CHECK (auth_kind IN ('none', 'bearer', 'header', 'oauth'));
ALTER TABLE mcp_external_servers ADD COLUMN auth_header_name TEXT NOT NULL DEFAULT 'Authorization';
ALTER TABLE mcp_external_servers ADD COLUMN status TEXT NOT NULL DEFAULT 'needs_probe' CHECK (status IN ('needs_probe', 'connected', 'needs_auth', 'drift_detected', 'error', 'disabled'));
ALTER TABLE mcp_external_servers ADD COLUMN manifest_hash TEXT;
ALTER TABLE mcp_external_servers ADD COLUMN manifest_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE mcp_external_servers ADD COLUMN pending_manifest_json TEXT;
ALTER TABLE mcp_external_servers ADD COLUMN oauth_metadata_json TEXT;
ALTER TABLE mcp_external_servers ADD COLUMN instructions TEXT;
ALTER TABLE mcp_external_servers ADD COLUMN last_probed_at INTEGER;
ALTER TABLE mcp_external_servers ADD COLUMN last_error TEXT;
