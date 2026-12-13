# Visibility Watch

Daily plain-code check of enrolled public sites. Off unless `VISIBILITY_WATCH_ENABLED` is on.

The 08:00 UTC cron job `visibility_watch` loads due rows from `visibility_watches` (migration 0074), reruns the same signals as `run_site_check`, and compares them with `visibility_watch_snapshots`. The first snapshot is a baseline. After that, only a pass/fail flip on the same signal id is a change. A `not_measured` read keeps the last measured status, so a blocked fetch does not open an inbox item.

A change writes `visibility_watch_findings`, a pending `visibility_approvals` row, and a `visibility_watch_runs` row. A quiet check writes a run with outcome `no_change` and does not call a model. The model hook runs only for a change, and only when `visibility_watch_spend` for that account and UTC month can take `VISIBILITY_WATCH_LLM_CENTS` (default 5) without passing `VISIBILITY_WATCH_BUDGET_CENTS` (default 200). The cron does not pass a model, so production spend stays 0 until a caller is attached. Approve and reject update the inbox row. They do not publish to the client site.

One fire handles at most 20 due watches. An account can enroll 20 domains. Both limits are shortcuts until a plan cap exists.

On a Monday UTC fire the same job writes one `visibility_briefings` row per agency from the week's runs and findings, and sends it when that account has a Telegram id. `/watchbrief`, `/watchinbox`, `/watchok` and `/watchno` work on the bot only while the flag is on. They record a decision. They do not publish.
