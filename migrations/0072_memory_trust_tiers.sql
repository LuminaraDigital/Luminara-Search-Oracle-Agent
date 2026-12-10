-- Trust tiers for memory (docs/plans/memory-trust-tiers.md, section 3). Additive. Set by the server, never by a request.
-- Values: owner_stated, owner_approved, chat_extracted, agent_written, unknown, external (checked in worker/memoryTrust.ts).
ALTER TABLE memory_facts ADD COLUMN trust_tier TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE memory_facts ADD COLUMN origin TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE memory_edges ADD COLUMN trust_tier TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE memory_edges ADD COLUMN origin TEXT NOT NULL DEFAULT 'legacy';

-- Order matters: agent-saved rules are marked before the catch-all owner-rule statement.
-- Every UPDATE touches only rows still 'unknown', so the statements can be run again after
-- deploy to stamp rows the old Worker wrote between migrate and deploy.
UPDATE memory_facts SET trust_tier = 'owner_stated', origin = 'app:memory_facts'
  WHERE trust_tier = 'unknown' AND (source = 'hosted' AND kind <> 'constraint');
UPDATE memory_facts SET trust_tier = 'owner_stated', origin = 'app:unified_remember'
  WHERE trust_tier = 'unknown' AND (source = 'api' AND kind <> 'constraint');
UPDATE memory_facts SET trust_tier = 'agent_written'
  WHERE trust_tier = 'unknown' AND (kind = 'constraint' AND source IN ('mcp', 'mcp_compile_review', 'agent', 'review_compiler'));
UPDATE memory_facts SET trust_tier = 'owner_stated', origin = 'app:mcp_deny'
  WHERE trust_tier = 'unknown' AND (kind = 'constraint' AND substr(source, 1, 9) = 'mcp_deny:');
UPDATE memory_facts SET trust_tier = 'owner_stated', origin = 'app:habitat_rule'
  WHERE kind = 'constraint' AND trust_tier = 'unknown';
UPDATE memory_facts SET trust_tier = 'chat_extracted'
  WHERE trust_tier = 'unknown' AND (kind <> 'constraint' AND (source = 'chat' OR substr(source, 1, 11) = 'oracle_chat'));
UPDATE memory_facts SET trust_tier = 'agent_written'
  WHERE trust_tier = 'unknown' AND (kind <> 'constraint' AND (source IN ('mcp', 'agent') OR substr(source, 1, 5) = 'dream'));
UPDATE memory_facts SET trust_tier = 'external', origin = 'finding'
  WHERE trust_tier = 'unknown' AND (kind <> 'constraint' AND substr(source, 1, 8) = 'finding:');

UPDATE memory_edges SET trust_tier = 'agent_written'
  WHERE trust_tier = 'unknown' AND (source_ref IN ('mcp', 'mcp_compile_review') OR derivation = 'model');
UPDATE memory_edges SET trust_tier = 'external'
  WHERE derivation = 'verified' AND trust_tier = 'unknown';
UPDATE memory_edges SET trust_tier = 'owner_stated'
  WHERE derivation = 'user' AND trust_tier = 'unknown';
