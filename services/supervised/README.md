# Supervised action layer

Suite stages SEO, AEO, and GEO edits behind a human decision. The contracts in `docs/contracts/` are the source of truth: `action-proposal.v1`, `authority-lease.v1`, `action-receipt.v1`, plus `approval-receipt.v1`, `provenance-envelope.v1`, and `handoff-assignment.v1`.

## Invariants

- `SUPERVISED_ACTION_ENABLED` is true in the staging wrangler block only. Default and production stay false. Production refuses the routes even if the flag is flipped.
- Gateway calls still go through the existing Suite gateway client and only when `TOOL_GATEWAY_ENABLED` is on. Every gateway call carries a signed `X-Luminara-Provenance` envelope.
- When the tool gateway is on, Browser is the source of truth for leases. Suite stores the gateway `lease_id` and `epoch`, and later apply and verify use the gateway proposal id. Apply uses the current grantee agent. Verify uses the authenticated checker agent.
- A provenance nonce is remembered. A replayed envelope is refused.
- A failed gateway mirror is not reported as success.
- A read or annotate proposal can proceed. Any other effect, including unknown, waits for a person.
- Only a human id can decide, grant, revoke, or stop. Ids that start with `agent_` or `bot_` are refused.
- An approval binds to `proposal_id`, `payload_sha256`, lease `epoch`, and expiry, and is used once.
- Dry-run proposals return a diff and write nothing.
- Sends and publishes wait a cancel window after approval. Default 30 seconds.
- Apply re-reads the field with a checker that is not the actor, then writes `action-receipt.v1` on a hash chain per job.
- Lease expiry, revoke, and a stop cascade refuse later work. Revoke and stop bump the epoch. Stop cancels child handoffs and pending proposals.
