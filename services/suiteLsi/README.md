# Suite to LSI events

Version 1 contract: `docs/contracts/suite-lsi-events.v1.json`.

`suite.site_checked` is sent after a Visibility Watch change when `SUITE_LSI_BRIDGE_ENABLED` is on. `suite.lead_opportunity` uses the same sender and is not hooked to Instant Audit. `lsi.listing_created` arrives at `POST /api/lsi/events`.

Version 2 (`docs/contracts/suite-lsi-events.v2.json`) adds `suite.listing_suggestion`, handoff, decision and receipt. `id` is the idempotency key. Those routes stay off until `SUITE_LSI_LINK_ENABLED` is true. A link needs a code, an explicit consent, and a redeem. Unlink revokes the MCP credential immediately. The credential can call `whoami`, `list_projects` and `get_project_context` only, up to the plan cap.

The contract file is the same bytes as LSI. The header is `X-Luminara-Signature` with value `t=<unix>,v1=<hex>`. The signed string is `<t>.<raw body>`. `SUITE_LSI_OUTBOUND_SECRET` matches LSI `SUITE_BRIDGE_INBOUND_SECRET`. `SUITE_LSI_INBOUND_SECRET` matches LSI `SUITE_BRIDGE_OUTBOUND_SECRET`. Both are at least 32 characters. `SUITE_LSI_WEBHOOK_URL` is LSI's `POST /api/v1/suite/events` URL.
