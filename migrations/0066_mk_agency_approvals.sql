-- Track MK-4: agency client approvals. Plan: docs/plans/digital-marketing-suite.md section 6 (MK-4).
--
-- No CHECK rebuild: a client approver is a client_viewer row with client_approver = 1, so the role
-- list in client_workspace_members stays as it is. A pending invite grants nothing; the approver check
-- reads active rows only. ADD COLUMN is not idempotent, so confirm with `migrations list` that this
-- file is unapplied before running it by hand.
ALTER TABLE client_workspace_members ADD COLUMN client_approver INTEGER NOT NULL DEFAULT 0;

-- Who must approve a publish for one client: staff only (today's MK-3 behaviour, and the default when
-- no row exists), the client approver only, or staff first and then the client approver.
CREATE TABLE IF NOT EXISTS client_approval_policies (
  workspace_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'staff' CHECK (mode IN ('staff', 'client', 'both')),
  updated_by TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, client_id)
);

CREATE INDEX IF NOT EXISTS idx_client_approval_policies_account
  ON client_approval_policies(account_id);

-- One row per step decision on a publish request. body_hash is the hash the request is bound to, so a
-- step recorded for old text can never count toward new text. A reject carries an optional note.
CREATE TABLE IF NOT EXISTS publish_approval_steps (
  request_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  step TEXT NOT NULL CHECK (step IN ('staff', 'client')),
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
  decided_by TEXT NOT NULL,
  note TEXT,
  body_hash TEXT NOT NULL,
  decided_at INTEGER NOT NULL,
  PRIMARY KEY (request_id, step)
);

CREATE INDEX IF NOT EXISTS idx_publish_approval_steps_account
  ON publish_approval_steps(account_id, decided_at DESC);

-- Who approved, recorded on the publication row itself. approved_by is the person whose decision
-- completed the approval; the other two name each step when a two-step rule applied.
ALTER TABLE asset_publications ADD COLUMN approved_by TEXT;
ALTER TABLE asset_publications ADD COLUMN staff_approved_by TEXT;
ALTER TABLE asset_publications ADD COLUMN client_approved_by TEXT;
