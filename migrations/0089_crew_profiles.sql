CREATE TABLE IF NOT EXISTS crew_profiles (
  account_id TEXT NOT NULL,
  member TEXT NOT NULL,
  memory TEXT NOT NULL,
  task TEXT NOT NULL,
  cadence TEXT NOT NULL CHECK(cadence IN ('off','daily','weekly')),
  cap INTEGER NOT NULL CHECK(cap BETWEEN 0 AND 500),
  revision TEXT NOT NULL,
  due INTEGER,
  PRIMARY KEY(account_id, member)
);
CREATE INDEX IF NOT EXISTS crew_due ON crew_profiles(due) WHERE due IS NOT NULL;

CREATE TABLE IF NOT EXISTS crew_runs (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  member TEXT NOT NULL,
  slot TEXT NOT NULL,
  started INTEGER NOT NULL,
  state TEXT NOT NULL,
  result TEXT NOT NULL DEFAULT '',
  UNIQUE(account_id, member, slot)
);
CREATE INDEX IF NOT EXISTS crew_recent ON crew_runs(account_id, member, started DESC);
CREATE INDEX IF NOT EXISTS crew_account_usage ON crew_runs(account_id, started);
