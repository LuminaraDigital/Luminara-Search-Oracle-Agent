# Supervised Action Layer proof report

Local Suite handler evidence, 23 Dec 2026. Fakes only. No network. No paid calls. HMAC secrets are not printed. Signatures below are redacted HMAC outputs from the test signing secret.

Command used: in-process `handleSupervisedActionRoute` with `ENVIRONMENT=test` and `SUPERVISED_ACTION_ENABLED=true`. Identify is a fake session. KV is an in-memory map.

Full suite after this draft: 7418 passed, 3 skipped, 1 todo. Supervised tests: 7 passed.

## Happy path

### 1. Person seeds a field and issues a lease

Request: `POST /supervised/fields` as `user_owner`

```json
{ "locator": "suite:seo:lst_1", "field": "meta_title", "value": "Old title" }
```

Response: HTTP 200, `value` `Old title`.

Request: `POST /supervised/leases` as `user_owner`

```json
{
  "grantee_app": "suite",
  "grantee_agent_id": "agent_suite_1",
  "scope": { "targets": ["suite:seo:lst_1"], "effect_classes": ["read", "write", "send"] }
}
```

Response: HTTP 200. `lease_id` `lea_00000000000000000000000000000001`, `status` `active`, `epoch` 1, `job_id` `job_00000000000000000000000000000002`.

### 2. Dry-run preview has zero side effects

Request: `POST /supervised/proposals` as `agent_suite_1`, `mode` `dry_run`, payload `meta_title` `Old title` to `Harbour flat for sale`.

Response: HTTP 200, `status` `preview`, `side_effects` 0, proposal `prp_00000000000000000000000000000003`. Preview `{ "field": "meta_title", "before": "Old title", "after": "Harbour flat for sale", "kind": "seo" }`. The stored field stayed `Old title`.

### 3. Live write waits for a person, then apply and verify

Live write: HTTP 202, `status` `awaiting_approval`, proposal `prp_00000000000000000000000000000005`, approval `apr_00000000000000000000000000000005`.

Person approve as `user_owner` with the bound `payload_sha256` and epoch 1: HTTP 200, `status` `approved`.

Apply with the approved payload: HTTP 200, `status` `applied`.

Independent verify by `agent_suite_checker`: HTTP 200.

```json
{
  "receipt_id": "arc_00000000000000000000000000000007",
  "proposal_id": "prp_00000000000000000000000000000005",
  "verdict": "verified",
  "verifier": { "app": "suite", "checker_id": "agent_suite_checker" },
  "before_hash": "923d2a5ccdde2671a135d028f3ad6c79a2224e4c23cadf644a95280bf1a0a205",
  "after_hash": "e8a97a6a9babad3ab1de4f5489fcfeaf6e8fb35e947e53240956f1a07d21f2b7",
  "prev_receipt_sha256": "0000000000000000000000000000000000000000000000000000000000000000",
  "receipt_sha256": "6d971b2ae659c3d1cd73648208b3057b73877c64f39a2c10f5d4c7cae515b74f",
  "approval_receipt_id": "apr_00000000000000000000000000000005"
}
```

## Failure cases

### Agent approver refused

Request: `POST /supervised/proposals/prp_00000000000000000000000000000005/approve` as `agent_suite_1`

Response: HTTP 403

```json
{ "error": { "code": "human_authority_required", "message": "Only a signed human owner can approve." } }
```

### Payload changed after approval refused

Request: `POST /supervised/proposals/prp_00000000000000000000000000000005/apply` with `meta_title` `Changed after approval`.

Response: HTTP 409

```json
{ "error": { "code": "payload_changed", "message": "The payload changed after approval." } }
```

### Tampered receipt chain detected

After a verified receipt, the stored `verdict` was rewritten to `mismatch`. `GET /supervised/jobs/job_00000000000000000000000000000002/receipts` returned HTTP 409

```json
{ "error": { "code": "tampered_chain", "message": "The action receipt chain failed verification." } }
```

### Revoked lease refused

Person `POST /supervised/leases/lea_00000000000000000000000000000001/revoke`: HTTP 200, `status` `revoked`, `epoch` 2.

Later proposal with epoch 1: HTTP 409

```json
{ "error": { "code": "lease_revoked", "message": "This lease was revoked." } }
```

### Expired lease refused

A lease with `ttl_sec` 10, then a proposal 11 seconds later: HTTP 409

```json
{ "error": { "code": "lease_expired", "message": "This lease has expired." } }
```

### Stop cascade

Person `POST /supervised/stop` with the root lease and parent handoff: HTTP 200, lease `stopped`, epoch 2.

Cancelled handoffs: `hnd_00000000000000000000000000000007`, `hnd_00000000000000000000000000000008`.

Cancelled proposal: `prp_00000000000000000000000000000009`, later GET status `cancelled`.

The automated tests also cover a send that holds for the 30 second cancel window, a bot approver refused, production 404 even if the flag is on, and a fake gateway `supervisedCall`.

## What remains speculative

Staging deploy was not run. The checked-in flag stays `false`. Live gateway supervised routes were not called. Desktop control is out of scope.
