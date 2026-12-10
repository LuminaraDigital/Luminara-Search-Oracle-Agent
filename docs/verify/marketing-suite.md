# Verify recipe: Track MK marketing suite, fully local

Proven 2026-12-09 on `local/mk-integration`: staging plus #482 proof report, #483 drafts (with #481 brand kit), #484 agency (with #480 publish), #493 brand interview and #494 competitor gaps. Never push that branch. Nothing here touches production.

## Feature map

| Feature | Flag | Route / file | How to reach it |
|---|---|---|---|
| Brand kit (edit) | MK_ASSET_CHECK_ENABLED | GET/PUT `/api/brand-kit`; `components/suite/BrandKitPanel.tsx` | Tools menu > Business profile, "Brand kit" section at the bottom |
| Asset check | MK_ASSET_CHECK_ENABLED | POST `/api/brand-kit/check`; `services/marketing/checkAsset.ts` | API only (no standalone UI). Segment kinds: fact (needs `source_id` of an approved claim), puffery, cta, disclosure |
| Proof report | MK_PROOF_REPORT_ENABLED | GET `/api/projects/:id/proof-report`; `components/suite/ProofReportPanel.tsx` | Tools menu > Dashboard, "Client progress report" |
| Search Console read | GSC_READ_ENABLED | POST `/api/projects/:id/proof-report/gsc` | Same panel, "Read Search Console now" (503 "not configured" locally: no Google OAuth) |
| Drafts | MK_DRAFTS_ENABLED | POST/GET `/api/marketing/drafts`; `components/audit/DraftThisPanel.tsx` | Dashboard > weekly decision card > "Draft this" (needs a synced finding) |
| Approved publish | MK_PUBLISH_ENABLED + CONNECTOR_ENCRYPTION_KEY | `/api/publish/*`, `/api/connectors/wordpress`; `components/audit/PublishApproveCard.tsx` | Same weekly decision card, "Approve and send". Connect-site is API only |
| Agency portfolio / approvals | MK_AGENCY_ENABLED | `/api/agency/*`; `components/agency/AgencyPortfolio.tsx` | Dashboard, "Client portfolio" (needs a workspace with a client) |
| Brand essence interview | MK_BRAND_INTERVIEW_ENABLED (needs MK_ASSET_CHECK_ENABLED) | GET/PUT `/api/brand-kit/interview`; `components/suite/BrandInterview.tsx` | Tools menu > Business profile > Brand kit > "Start the interview" ("Review your answers" once saved) |
| Competitor content gaps | MK_COMPETITOR_GAPS_ENABLED | POST `/api/projects/:id/competitor-gaps/refresh`, GET `/api/projects/:id/competitor-gaps`; `components/suite/CompetitorGapsPanel.tsx` | Tools menu > Dashboard, "Competitor content gaps", pick the project, "Check saved answers" |
| Migrations | n/a | `migrations/0062`-`0066`, `0068` | `npm run db:migrate:local` |

## Local steps

1. Worktree (never pushed): `git fetch origin && git worktree add ../lsoa-mk-int -b local/mk-integration origin/staging`, then merge `origin/feat/mk-p-proof-report`, `origin/feat/mk-2-marketing-drafts`, `origin/feat/mk-4-agency-approvals`, `origin/feat/mk-2b-competitor-gaps`, `origin/feat/mk-1b-brand-interview`. Every conflict is keep-both: the migration and table lists in `scripts/smoke-check.mjs`, `worker/privacyTables.ts`, `worker/preprodFlags.ts`, imports and panels in `components/audit/WeeklyDecisionCard.tsx` and `components/suite/DashboardView.tsx`, and the client functions in `services/projects/projectClient.ts`.
2. `npm ci --ignore-scripts`
3. Create git-ignored `.dev.vars` (all values throwaway, generate your own):
   ```
   BOT_TOKEN=<digits>:<random hex>        # throwaway; signs the fake Telegram launch data
   CONNECTOR_ENCRYPTION_KEY=<random 64 hex>
   ENVIRONMENT=development                # REQUIRED: otherwise the worker 301s 127.0.0.1 to www.luminarasuite.com
   MK_ASSET_CHECK_ENABLED=true
   MK_DRAFTS_ENABLED=true
   MK_PROOF_REPORT_ENABLED=true
   GSC_READ_ENABLED=true
   MK_PUBLISH_ENABLED=true
   MK_AGENCY_ENABLED=true
   MK_BRAND_INTERVIEW_ENABLED=true
   MK_COMPETITOR_GAPS_ENABLED=true
   ```
   Optional for real drafts: `GROQ_API_KEY=<your key>` (drafts use Groq only; a Gemini key is ignored).
4. `unset CLOUDFLARE_API_TOKEN` in the shell, then `npm run db:migrate:local` (local D1 only, applies 0001-0068).
5. `npm run build`, then `npx wrangler dev --local --port 8799 --ip 127.0.0.1` (background). The worker serves `dist/` and `/api` on one origin, so no vite proxy and no production calls. Check `curl http://127.0.0.1:8799/api/health`.
   - Browser caveat: if the pane ever cached a 301 for `http://127.0.0.1:8799/`, add a throwaway query (`/?local=1`).
6. Sign in (no Firebase). Print signed Telegram launch data with this script (valid 1 hour):
   ```js
   // node initdata.mjs  (run in the worktree)
   import crypto from 'node:crypto'; import fs from 'node:fs';
   const bot = /^BOT_TOKEN=(.*)$/m.exec(fs.readFileSync('.dev.vars','utf8'))[1].trim();
   const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now()/1000)), query_id: 'AAlocal',
     user: JSON.stringify({ id: 990000001, first_name: 'MK', last_name: 'Local', username: 'mk_local_tester' }) });
   const dcs = [...p.entries()].sort(([a],[b])=>a<b?-1:1).map(([k,v])=>`${k}=${v}`).join('\n');
   p.set('hash', crypto.createHmac('sha256', crypto.createHmac('sha256','WebAppData').update(bot).digest()).update(dcs).digest('hex'));
   console.log('http://127.0.0.1:8799/?local=1#tgWebAppData='+encodeURIComponent(p.toString())+'&tgWebAppVersion=8.0&tgWebAppPlatform=tdesktop&tgWebAppThemeParams=%7B%7D');
   ```
   Open the printed URL. The page signs in as test account `mk_local_tester` (Telegram id 990000001, free plan). After a reload the hash is gone: open a fresh printed URL each time. API calls: send header `x-telegram-init-data: <the initData string>`.
   - Expected noise: `POST /api/telegram/auth` returns 403 (`csrf_rejected origin_rejected`, the cookie write is refused for a local origin). Every other call authenticates from the initData header, so this is harmless.
7. Brand kit: Tools menu (bottom nav) > Business profile > scroll to "Brand kit". Set hooks `belonging`/`relief`, banned word `synergy`, regulated `mortgage`, jurisdiction `AU`, add claim "Family owned for 18 years" with source `https://example.com/about`, click Save brand kit ("Brand kit saved."). Reopen with a fresh URL: values persist.
8. Asset check (API): POST `/api/brand-kit/check` `{"kind":"social_post","segments":[{"kind":"fact","text":"We are the best agency in Sydney."}]}` returns `blocked` (rules `missing_source`, `superlative`). The same with `{"kind":"fact","text":"Family owned for 18 years","source_id":"<claim id from GET /api/brand-kit>"}` plus a `cta` segment returns `pass`. A `puffery` segment containing "synergy" returns `blocked` (`banned_word`).
9. Create a project and finding: `POST /api/projects {"domain":"example.com","name":"MK Local Demo"}`, then `POST /api/findings/bulk {"domain":"example.com","findings":[{"title":"Home page has no LocalBusiness schema","category":"schema","severity":"high","description":"..."}]}` (note the `fnd_` id).
10. Proof report: Tools menu > Dashboard > "Client progress report". It shows "Not measured" for Search Console. Click "Read Search Console now": expect "Search Console read is not configured on this Worker." (503).
11. Drafts UI: the weekly decision card only renders from audit data in the browser. To avoid a real audit (it calls outside providers), seed the browser (this skips running an audit): in the page console set
    `localStorage['luminara_audit_history_v1']` to one entry for `example.com` (fields as in `services/audit/auditHistoryService.ts`), and `localStorage['luminara_findings_board_v1']` to `{"example.com":[{id:"<fnd id>",domain:"example.com",stableKey:"<key>",category:"schema",severity:"high",title:"...",description:"...",status:"open",synced:true}]}`. Open a fresh URL, Tools > Dashboard, scroll to "Draft this", click Write draft. Without `GROQ_API_KEY` expect 502 `MODEL_FAILED`, shown as "No model is configured for drafts." With a key, the draft appears with check results.
12. Publish: same card region, "Approve and send" says "Connect a WordPress site for this project to send a prepared asset." There is no connect form in the UI. `POST /api/connectors/wordpress` with a local target is refused by the SSRF guard (not weakened): `http://127.0.0.1:9999` gives "must start with https://", `https://localhost` and `https://192.168.1.5` give "private or local". A fake local WordPress cannot satisfy https/443/public DNS, so the approve-execute path is proven by `npx vitest run tests/mkPublish.test.ts tests/mkAgency.test.ts` (fake fetch + stubbed DNS).
13. Agency portfolio: `POST /api/workspaces/current {"name":"MK Local Agency"}`, then `POST /api/workspaces/current/clients {"name":"Local Client A","domain":"clienta.example"}` (no paid plan needed locally). Dashboard shows "Client portfolio" with both clients, sign-off "Staff approve", proof "Not measured".
14. Unit gate: `npx vitest run tests/mkPublish.test.ts tests/mkAgency.test.ts tests/brandKitRoutes.test.ts tests/marketingDrafts.test.ts tests/proofReport.test.ts` (109 pass).
15. Stop: kill only this worktree's `workerd`/`node` (match the command line on `lsoa-mk-int`; do not kill by image name, other sessions run workerd too).

## Proof
Screenshots: kept in the verifier's local scratch folder (not committed). All browser `/api/*` calls went to `http://127.0.0.1:8799`; the only other origin loaded is `https://telegram.org` (the Telegram web-app script, GET).

## Brand interview and competitor gaps (added 2026-12-09)

16. Business DNA must be a complete object, or the existing Business profile panel crashes on `perceivedGaps.map`. To seed one locally, set `storage.luminara_business_dna` in `user_workspace.payload` (local D1) AND `localStorage['luminara_business_dna']` to the same JSON with `name, mission, usp, targetAudience, competitors[], perceivedGaps[], rawContext`, then open a fresh sign-in URL.
17. Interview: Tools > Business profile > Brand kit > "Start the interview".
    - Question 1 shows the DNA mission with "From your site". Press Next to confirm it.
    - Type a vision.
    - Values: type "Customer care", Enter, "Speed". The box must hold both lines with the space kept. Press Back and Next and they must still be there.
    - Skip purpose, set tone 4, pick Caregiver, set two feelings.
    - The review screen lists every answer and says the answers never prove a fact. Press "Save answers" (PUT 200, "Your brand essence is saved.").
    - Reload with a fresh URL. "Review your answers" now opens with the saved mission, and the "From your site" label is gone.
    - GET `/api/brand-kit` returns `kit.essence`, and the approved claims and banned words are unchanged.
    - A tone of 9 returns 400. No auth returns 401.
18. Competitor gaps: seed rows in local `ai_answer_samples` for the account and domain. The real collection calls outside AI providers, so seeding skips it. Use:
    - two rows for one question, citing `rivalcafe.com.au` with business_cited 0
    - one row for a second question, citing it with business_cited 0
    - one row for a third question with business_cited 1
    Then Dashboard > "Competitor content gaps" > pick the project > "Check saved answers".
    - Expected: exactly one finding, "medium", for the two-row question. GET lists `evidence.sampleIds` equal to the two seeded ids, with the query, cited domain and latest date.
    - Add a newer row for that question with business_cited 1 and refresh twice. The finding becomes `done`, with `evidence.closed.sampleId` naming the new row, and there is still only one competitor_gap row.
    - POST without auth returns 401. A forged initData returns 401.
19. A gap finding as a draft anchor: POST `/api/marketing/drafts` with its `findingId` gets past the anchor check (it reaches quota or the model step). A made-up id returns 404 `ANCHOR_NOT_FOUND`.

## Live model check of drafts (no Groq key needed)

The drafts route calls Groq only. To check real model output against the production prompt, parser and checks without the route, bundle a script that imports `DRAFT_SYSTEM_PROMPT`, `buildDraftUserMessage`, `parseDraftOutput`, `emailFooterSegments`, `buildEvidence` and `evaluateDraft`, and calls Gemini with `GEMINI_API_KEY` from the shell (esbuild from the worktree's node_modules). Run 6 kinds x 2.
- 2026-12-09, Gemini 2.5 Flash, temperature 0.7, prompt `mk2-drafts-v1`: 9 pass, 1 review, 2 false blocks (FAQ questions labelled as facts, an invented kind "shot"), 0 invented claims.
- Prompt `mk2-drafts-v2` (#483 b4a49489): 12 of 12 pass, 0 invented claims.

## Fit with other tracks (checked 2026-12-10)

Re-run this when staging moves on before these PRs merge.
1. `git merge-tree --write-tree --name-only origin/staging origin/<branch>` for each MK branch. On 2026-12-10 the only conflict was `worker/preprodFlags.ts` (staging added `CREW_SOCIAL_ENABLED` and `ORBIT_SHELL`), resolved by keeping both on #480, #484 and #494.
2. Merge staging and all MK branches into the local integration branch, then run `npx tsc --noEmit -p .` and `npx vitest run`. 2026-12-10: 408 files, 6251 tests passed.
3. `tests/sharedListsIntegrity.test.ts` (#482) fails if a keep-both merge doubles a flag, migration or table, drops a migration from 0062 on or a table it creates from `scripts/smoke-check.mjs`, or drops a gated flag from a wrangler block.
4. Orbit (`ORBIT_SHELL`): the brand kit, proof report, competitor gaps and agency panels sit in the classic views, so Orbit users reach them through "All tools". Draft and Publish on the weekly decision card show inside Orbit's audit report. Orbit's Inbox lists `kind = 'tool'` requests only, so publish approvals stay on their own card.
5. The Agent workspace's approval list shows `kind = 'tool'` requests only (#480). Its buttons call the tool routes, so before this a pending publish showed with buttons that failed. Checked by `tests/selfDrivingHabitat.test.ts`.
6. Conflicts between MK branches themselves when merged one by one: #494 with #482 in `DashboardView.tsx` and `projectClient.ts`, #493 in `WeeklyDecisionCard.tsx`. A mechanical keep-both leaves a closing brace missing in `projectClient.ts`, so resolve by hand and typecheck.

## Not proven locally
- Publish approve and execute against a real WordPress site. The SSRF guard refuses local targets by design; the unit tests cover it.
- The connect-site form (none in the UI yet).
- Search Console reads (needs Google OAuth).
- Paid plans.
- Firebase sign-in, and any real sample collection.
- A real draft through the Groq route.
