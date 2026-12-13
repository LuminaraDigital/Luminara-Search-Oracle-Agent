# Suite to LSI events

Version 1 contract: `docs/contracts/suite-lsi-events.v1.json`.

`suite.site_checked` is sent after a Visibility Watch change when `SUITE_LSI_BRIDGE_ENABLED` is on and `SUITE_LSI_WEBHOOK_URL` plus `SUITE_LSI_WEBHOOK_SECRET` are set. `suite.lead_opportunity` is the same signed POST for an agency that ran the free check. That event is not hooked to Instant Audit, so the free check response is unchanged. `lsi.listing_created` arrives at `POST /api/lsi/events`, is checked with the same HMAC secret, and becomes one pending inbox item. A repeated event id is stored once.

The signature is HMAC-SHA256 over `timestamp.METHOD.path.rawBody`, header `X-Luminara-Suite-Signature` (`sha256=` plus hex) and `X-Luminara-Suite-Timestamp` (unix seconds, 300 second window). The secret and URL are env only.
