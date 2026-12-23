# Tool gateway client

Suite calls the staging worker `luminara-gateway-staging` for SEO and AEO research when `TOOL_GATEWAY_ENABLED` is on. Staging wrangler turns that flag on and sets `TOOL_GATEWAY_URL` to the staging gateway host. Default and production keep the flag off and the URL empty.

`TOOL_GATEWAY_URL` is empty by default. A non-empty value is accepted only when the host is `luminara-gateway-staging.<account>.workers.dev` over HTTPS. Any other host, including a production site, is refused.

Request signatures use `LUMINARA_GATEWAY_HMAC_SUITE`. Quote and receipt checks use `LUMINARA_GATEWAY_SIGNING_SECRET`. Both are Worker secrets (`wrangler secret put`), not wrangler vars. Do not log them.

Every gateway call also sends `X-Luminara-Provenance`: canonical JSON of a signed `provenance-envelope.v1`. The envelope HMAC uses `LUMINARA_GATEWAY_HMAC_SUITE`. `body_sha256` is the SHA-256 of the raw request body.

A paid run that needs approval returns an approval card. Suite stores it for the signed-in account and shows it to a person. An id that starts with `agent_` or `bot_` cannot decide. The receipt check is HMAC-SHA256 over the unix time, a period, and canonical JSON with sorted keys.

Proxy, CAPTCHA, and robots-override parameters are refused before a call. Page reads stay on Browser. This client does not crawl around a block.

The gateway catalog on the current Browser draft does not yet list DataForSEO, Search Console, or an AI answer provider. With the flag on, a job that is not allowlisted returns not measured and does not call the old provider.

Supervised action routes on the gateway (`/gw/v1/leases`, `/gw/v1/proposals`, `/gw/v1/stop`) use the same client through `supervisedCall`. Those calls run only when `TOOL_GATEWAY_ENABLED` is on. When that flag is on, Suite issues and reads leases on the gateway so `lease_id` and `epoch` stay shared. A gateway failure is returned to the caller. Suite supervised routes also need `SUPERVISED_ACTION_ENABLED`. Staging wrangler turns that flag on. Production keeps it off and still returns 404 if it is flipped.
