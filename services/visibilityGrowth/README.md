# Visibility growth

Off unless `VISIBILITY_GROWTH_ENABLED` is on.

`visibility_brands` is the org mark. `visibility_clients` are named clients for that org. The existing `client_workspaces` table is only read, never written, when the console lists a workspace name. The same brand name is prefixed onto agent prompt text, email subjects and PDF lines, and painted on the public scorecard.

`GET /api/scorecards/:slug` is public and writes `visibility_scorecard_views`. The badge is `GET /api/scorecards/:slug/badge.svg` and says Checked by Suite. The page lists stored signal statuses and says not measured when none are stored.

An inbound `lsi.listing_created` also files a listing draft into the approval inbox when this flag is on. The draft has no price and no room count.

Referral codes and agent templates are new tables (migration 0077). A claim and a scorecard view are ledger rows.
