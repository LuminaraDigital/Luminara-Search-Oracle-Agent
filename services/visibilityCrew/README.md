# Visibility crew

Off unless `VISIBILITY_CREW_ENABLED` is on.

Roles live in `roles.ts`: Watcher, Fixer, Checker, Reporter. Each job says the role does not publish on its own. The Fixer publishes only after an inbox item is already `approved`, through a `SitePublisher` (WordPress settings POST, Webflow custom code POST, or a GitHub pull request). The Checker then grades the proposal against the fetched page and nothing else.

Search Console uses the existing `GSC_OAUTH_ENABLED`, `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`. Google Business Profile uses `GBP_OAUTH_CLIENT_ID`, `GBP_OAUTH_CLIENT_SECRET` and `GBP_OAUTH_REFRESH_TOKEN` (`wrangler secret put`). Neither adapter calls Google in this build, so both stay `not_measured`. There is no OpenCore MCP client in this repo.

The audit rows are `visibility_crew_log` (migration 0076). `publish_refused` is written when the status is not approved, and `publish` is not called.
