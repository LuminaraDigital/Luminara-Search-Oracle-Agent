-- Migration 0073: per-project approval rules (Track TM3, behind the ORBIT_RULES flag).
-- One row per project and action type. A project with no row uses the built-in default
-- (read and draft allow; publish, spend, send and delete ask). Rules can only tighten, so for
-- publish, spend, send and delete a stored 'allow' is refused on write and treated as 'ask' on
-- read (worker/projectActionRules.ts); the CHECKs below only pin the vocabulary.
-- Additive only: one new table, no change to an existing table. Safe to run twice.
-- Run this before ORBIT_RULES is turned on: with the flag on and no table, MCP tool calls are refused
-- (retryable) because the rules cannot be read. Rollback: the Worker with ORBIT_RULES off never reads
-- this table (project delete tolerates it missing); dropping it is optional.

CREATE TABLE IF NOT EXISTS project_action_rules (
  project_id  TEXT    NOT NULL,
  action_type TEXT    NOT NULL CHECK (action_type IN ('read', 'draft', 'publish', 'spend', 'send', 'delete')),
  mode        TEXT    NOT NULL CHECK (mode IN ('allow', 'ask', 'block')),
  updated_at  INTEGER NOT NULL,
  updated_by  TEXT    NOT NULL,
  PRIMARY KEY (project_id, action_type)
);
