# Track MK: Luminara as a digital marketing app

**Status:** v0.5, 2026-12-09. Review loop closed: CEO gate **GO** in round 3 (section 13). Owner answered D1, D4, D5 (build now), D7 (section 12); D6 in progress. Build started 2026-12-09.
**Build, 2026-12-09:** MK-P #482, MK-1 #481, MK-3 #480, MK-2 #483, MK-4 #484, MK-1b brand interview #493, MK-2b competitor gaps #494. Each one had an independent review, and the fixes are in. All flags default off. Local verify recipe and feature map: `docs/verify/marketing-suite.md`.
**Builds on:** Weekly Decision Loop (`docs/plans/weekly-decision-loop-10x-ship.md`, authoritative spine), Track TM (Orbit teammate redesign, draft PR #474, plan on branch `docs/teammate-redesign-plan`, not on staging), spec 0034 crew prompts and PR #477 (crew FEATURES list, merged to staging), Allora CL0-CL2 (spec 0033, draft PR #424).
**Inherits:** section 2 of `docs/plans/zoro-concepts-implementation-plan.md` (gates, flags, release, rollback, migration rules, privacy rule 2.6, double-check protocol). Not restated here.
**Reference studied:** `indranilbanerjee/digital-marketing-pro` (DMP) v3.47.0, shallow clone of commit `6842faa` (2026-12-03 +0530).

## 1. What the owner asked

Make Luminara a credible choice for companies shopping for a digital marketing app, and build it so it is clearly better than what is on the market, not a copy.

## 2. What DMP is

- A **plugin**, not an app: 164 skill prompts, 24 agent prompts, 101 Python scripts, one live-write hook. It runs inside the buyer's own Claude Code, Cowork, Codex, Cursor and similar hosts, on the buyer's tokens. Team state is shared through Cowork and Drive files.
- Output is **documents**: a full "12-part engagement" writes about 50-60 files per brand in about an hour (their claim). Two of the 12 parts are client-facing.
- Breadth: strategy, campaign plans, content and calendar, email sequences, social scheduling, paid ads (Meta read/write, Google Ads read-only), CRO and A/B math, attribution, MMM and incrementality guides, SEO/AEO/GEO, local SEO, PR, influencer planning, localization, reputation, agency ops, and compliance rules across GDPR, CAN-SPAM, FTC, EU AI Act Article 50 and other jurisdictions.
- Live writes through its own executor need an approval record: 30 minutes to review, 15 minutes to fire, single use and hash-matched. Writes through MCP tools rely on a typed "yes" and the host's permission prompt.
- It tracks recommendations against a metric and a check-by date, but **a person types the result into a local file**. Nothing re-measures automatically, and there is no hosted UI for owners who will not use a terminal.

### Licence: concepts only

DMP's README and `package.json` say MIT; its `LICENSE` file is AGPL-3.0. The clone is shallow, so "added on 2026-12-03" rests on the commit message "Add LICENSE file". Treat it as AGPL. Luminara is AGPL plus a commercial licence (`COMMERCIAL-LICENSE.md`); third-party AGPL code would stop us selling the commercial licence for those parts and breaks the own-brand rule.

Rules for every Track MK session:
- Write our own code, prompts and names. Use Luminara's own primitives (`mcp_action_requests`, `external_effects`), not DMP's terms ("approval record", "pre-publish gate", its rule lists).
- Build sessions must not invoke `digital-marketing-pro:*` skills or agents (they are installed in this environment) or paste their output.
- No "AI-tell scan". Our check is a voice and clarity check, and it never removes provenance or AI disclosure.

### Two more repos the owner pointed at (2026-12-09)

- `imMamdouhaboammar/digital-marketing-pro`: a one-commit copy of DMP **v3.16.0** (July 2026, authored by the DMP author, MIT at that version). Its skills and agents are a subset of v3.47.0; nothing new to take.
- `gnoviawan/agentic-marketing-team` (MIT, Dec 2025): a BMAD module with 7 agents (brand archetype, content creation, market research, competitor analysis, analytics, business strategy, campaign orchestrator); all 9 workflows are marked "Planned". New concepts worth taking, written our own way:
  1. **Brand archetype and emotional hooks** in the brand kit (MK-1): the owner picks an archetype and two emotional hooks; drafts use them as voice guidance.
  2. **Short-form video scripts** (TikTok, Reels, Shorts) as a draft kind `video_script` (MK-2): script and shot list only, no video generation vendor.
  3. **Learning from the owner's edits** (MK-2): the diff between a draft and what the owner approved is recorded as a correction through the existing RSI corrections path (spec 0022), so the next draft improves. Never auto-promoted into the constitution.
  4. **Guided brand essence interview** (MK-1b): mission, vision, values and purpose asked one at a time, plus a position on a tone spectrum (formal to playful). Built on Business DNA extraction, so most answers arrive pre-filled from the site and the owner only confirms. Fits Track DF's non-technical owner.
  5. **Platform format rules as data** (MK-2): per channel, our own table of length limits, hook length, structure (hook, value, call to action) and hashtag counts, written from each platform's own docs. Drafts are generated to it, and `checkAsset` gains a format check.
  6. **Competitor content gaps as findings** (MK-2b): topics competitors are cited for and the business is not become findings, so a draft can answer them under the coherence rule.
  7. **Topic lifecycle label** (later): emerging, peaking or saturated on Idea Scout topics, only where we have dated evidence.
  Not taken: "parallel campaign factory" and mass generation (fails the coherence rule), Chrome DevTools scraping for research (we already have grounded research), kie.ai video generation, colour psychology tables, SWOT and Five Forces templates (Stress Test and Research cover strategy), real-time A/B orchestration (MK-5 gate).

The own-brand rule still applies to MIT code: concepts only, no copied files.

## 3. What Luminara already has (verified on origin/staging 829c569)

| Area | State | Where |
|---|---|---|
| SEO / AEO / GEO audit | Built, live scrape and SERP evidence | Instant Audit, `worker/aiAnswerSample.ts`, `dataForSeoClient.ts`, `pagespeedRoute.ts` |
| Citation Watch | Built; `CITATION_WATCH_LIVE` is `"false"`, so it writes nothing yet | `worker/citationWatch.ts` (merged in #174); a watches screen is in draft #341, stacked on #340 |
| Project monitor and measurement history | Built: snapshots, action outcomes, 30/60/90-day follow-ups | `worker/projectMonitor.ts`, migrations 0048, 0054 |
| Business DNA | Built; has `negativeConstraints` (banned claims, blacklisted competitors); no voice rules or approved-claims list | `types.ts`, `components/suite/BusinessDNAView.tsx` |
| Brand memory | Kept in the browser and synced to D1 inside the signed-in workspace blob; the server cannot query it | `services/memory/brandMemoryVaultService.ts`, `services/sync/workspaceSyncService.ts`, `worker/userStore.ts` |
| Decision Card and prepared assets | Built; `prepared_assets` forbids `published` by CHECK and route (`NO_PUBLISH`) | migration 0014, `worker/weeklyDecisionService.ts` |
| Retest | WDL6a page retest planned in Allora (PR #424); WDL6b same-prompt retest not started; `recheckFix.ts` re-reads one homepage check | |
| Fix drafts | Template-built (no model call), draft only, spend the `ask` bucket; kinds include `faq_block` | `worker/fixDraftRoute.ts`, `services/audit/fixDraft.ts` |
| CMS relay | **Envelope builder only**: no network call, no stored credentials; writes gated by a `userConfirmed` flag | `worker/cmsMcpRelay.ts` (WordPress MCPs, Wix, Squarespace pack) |
| No double execution | Built, 5-minute lease | `worker/externalEffectsService.ts` |
| Single-use approvals | Built: args hashed with SHA-256, single use, 30-minute TTL; approve route is web/Mini App only | `worker/mcpGovernance.ts`, migrations 0011, 0013, 0049 |
| Enquiries, CRM, outcomes ledger | Built; the ledger tracks 6 real-estate enquiry stages keyed by enquiry | Enquiry Desk, `worker/crmConnectors/twentyAdapter.ts`, `worker/outcomesLedgerService.ts` |
| Consent guard | One enquiry contact under AU Spam Act; knows `express` and `inferred_enquiry` only | `worker/recoveryCampaignService.ts` |
| Email sending | Resend sends product mail; no marketing sender | `worker/weeklyVisibilityEmail.ts`, `welcomeEmail.ts` |
| Agency | Workspace, roles, client-viewer limited to one client; white-label PDF on Starter and up; powered-by removal on Agency; custom report domain stored, unused | `worker/clientWorkspace.ts`, `reportBrand.ts`, `services/plans/planEntitlements.ts` |
| Search Console | OAuth connect only, no data read; `GSC_OAUTH_ENABLED` `"false"` in all three blocks; one token row per account | `worker/gscOAuth.ts`, migration 0005 |
| Social posting | None; `rsiPosting.ts` records a chosen post and its metrics, posts nothing | |
| Quotas | Free: 3 hosted audits and 10 asks a day (`README.md:86` saying 25 is stale); any paid plan is unlimited on hosted keys | `worker/quotaMiddleware.ts:40-44` |
| Plans | `free`, `starter`, `growth`, `agency` (plus day passes). "Luminara Digital" is a done-for-you service, not a tier | `worker/planRank.ts`, `components/PricingPage.tsx` |

## 4. Positioning and the coherence rule

The WDL plan refuses rebranding the Suite as an "AI Visibility-to-Revenue OS" category, and the commercial-credibility plan refuses broadening the pitch. Track MK does not rebrand. It answers the buyer's question "what marketing do I do next, and did it work?" starting from what search and AI answers say about the business.

**Line to test:** "Luminara picks the one marketing move AI search rewards this week, prepares it in your voice, and shows a dated before and after of whether it moved." Plus: "Works with the tools you keep: export to your CRM, scheduler or email platform." No competitor names in public copy without a legal check (our own section 7 rule would block them). Reports say "observed change", never "caused", because AI answers are noisy. We do not claim to replace a CRM or suite, and no time or money savings are claimed beside the line (cost arguments stay qualitative, via the Thin Stack Audit).

**Coherence rule:** every MK asset carries a `finding_id` or `decision_id`. There is no blank-canvas generator. Volume features (repurpose one into many, month calendars) are cut because they fight "one decision a week".

**Difference from DMP, stated honestly:** DMP tracks recommendations in files and a person enters the result. Luminara re-measures the same pages automatically, and the same AI prompts once WDL6b lands. It records the before and after with a measured-at date, or says `not_measured`.

## 5. Where it lives (no new surface, no new teammate)

MK adds no new place and no new crew member. MK-P and MK-1 do not depend on TM. MK-2 drafts render in TM surfaces if `ORBIT_SHELL` is live in production by 31 Jan 2027; if not, they render as prepared assets on the existing Decision Card. MK-3 always uses its own `mcp_action_requests` approval and never waits for TM3. The mapping below applies once TM lands.

- Drafts are Result cards in **Fixer's** thread. The name "Content Studio" is dropped (Studio is a parked noun and an existing Android screen).
- Approvals are Approval cards in TM's **Inbox**, governed by TM3 action types `publish`, `send`, `spend` (aligns with the Review inbox in draft PR #398).
- Measurement goes to **Analyst**, which arrives in a later SW slice (TM v1 crew is Auditor, Fixer, Coach); until then **Coach** shows it.
- The "calendar" is **Coach's week view**: the active Decision Card plus its prepared assets for the next 4 weeks. No month grid.

| Surface | What MK needs |
|---|---|
| Web | Everything lands in the Orbit shell behind `ORBIT_SHELL` (planned TM1 flag, not yet in code). |
| Telegram Mini App | After TM2: drafts arrive as bot cards with Copy; approval opens the Mini App approve page (the bot shows no approval cards today, `telegramBot.ts:278`). Optional publish target: the owner's own Telegram channel (no platform review). Stars only, opt-in, within rate limits. |
| Android | No MK screens before TM5 (needs release signing and push). After that it renders TM cards and deep-links to approve. Brand rules edit in the existing `BusinessProfileScreen`. Do not add to the unmerged Android parity PRs (#319, #320, #325, #353). |
| MCP | `draft_marketing_asset` tool for Growth and up; approval still happens in web or Mini App. |

**Who approves:** the account owner, or staff with an explicit grant, in web or Mini App (today only the requester's own account can approve; MK-3 adds the owner-or-granted-staff check). `client_viewer` never approves. Client sign-off for agencies is its own feature (MK-4).

## 6. Phases

Order changed after review: proof first, because "did it work" is the moat and the thing agencies resell. Every phase: own flag defaulting `"false"`, draft-first, rollback line, crew FEATURES list (`services/prompts/crew/constitution.ts`, PR #477) and eval probes updated in the same PR so the crew neither denies nor invents the feature.

| Phase | Scope | Builds on | Flag | Exit |
|---|---|---|---|---|
| **MK-0 Applications (owner, staged)** | Week 1: request Google Business Profile API access only. Google OAuth verification for `webmasters.readonly`: file once MK-P's Search Console read runs on staging, so the screencast shows real use; until then, up to 100 test users. LinkedIn and Meta: file only after D2 picks them and MK-3 runs on staging. Never file LinkedIn on a mockup (one shot: a rejected app cannot re-apply). Owner submits; we prepare the screencasts and texts | | none | Each application filed at its trigger, with dates in this doc |
| **MK-P Client proof report** | MK-P **is** the WDL8 monthly report; there is no second report. Per client workspace: decision taken, asset shipped, before/after with measured-at date, `not_measured` where there is no reading. Version 1 shows page retests and audit snapshots. Same-prompt before/after appears only when WDL6b lands and otherwise reads `not_measured`. Search Console **read client** (new: `searchanalytics.query`, 2-3 day lag shown) is an optional column and never blocks the report. Written to `project_measurement_snapshots` / `project_action_outcomes` (new snapshot kind via new table, not a CHECK rebuild). Does not depend on TM. Reports say "observed change", never "caused" | `recheckFix.ts`, `reportBrand.ts`, `clientWorkspace.ts`, `shareService.ts`, migrations 0048/0054, WDL8 | `MK_PROOF_REPORT_ENABLED`, `GSC_READ_ENABLED` | Build done: report renders with real readings on staging for one test project; every number traces to a snapshot row. Business done: 3 agency design partners (D7) receive it for 2 consecutive months; at least 1 forwards it to its own client or pays for Agency, measured from share-link opens by non-owners |
| **MK-1 Brand kit + asset check** | Brand kit in D1 (voice rules, approved claims with source, regulated topics, jurisdiction), extending `negativeConstraints`; privacy export/delete. Server-side `checkAsset()` (section 7) | Business DNA, `agentOutputValidators.ts` `noInventedMetrics`, `services/audit/healthClaimGuard.ts`, `utils/untrustedContent.ts` | `MK_ASSET_CHECK_ENABLED` | Section 7 eval bar met |
| **MK-2 Drafts as prepared assets** | New `prepared_assets` kinds: `social_post`, `email`, `gbp_post`, `faq_block` (model-written, structured segments). Each tied to a finding or decision. New `draft` quota bucket (section 9) | WDL5, crew prompts | `MK_DRAFTS_ENABLED` | Drafts pass MK-1; they render as Fixer Result cards if `ORBIT_SHELL` is live in production, otherwise as prepared assets on the Decision Card; MCP tool works |
| **MK-3 Approved publish** | Targets in order: WordPress, Google Business Profile, then one social (D2). See section 8 for the data and safety design. Baseline captured at approval time, follow-up scheduled at 30 days | `mcpGovernance.ts` (new `publish` kind and approver check), `externalEffectsService.ts`, `cmsMcpRelay.ts` envelopes, PRs #384, #417. TM3 rules apply once landed; not a prerequisite | `MK_PUBLISH_ENABLED` | No publish without a fresh approval for the exact body; replayed or edited approval refused; timed-out publish goes to `unknown`, never auto-retried |
| **MK-4 Agency** | Client approver role, portfolio across clients, custom report domain (Cloudflare custom hostnames: infra work), proposal and QBR drafts from MK-P data | `clientWorkspace.ts`, `reportBrand.ts`, WDL8 | `MK_AGENCY_ENABLED` | Client approver can approve only their client's items; viewer cannot |
| **MK-5 Demand-gated** | Only if section 10 gates pass: GA4 read; email (export first, then send via provider under approval); read-only ads (Google Ads REST, Meta via our own read-only tool allowlist); landing page review | | `GA4_READ_ENABLED`, `EMAIL_SEND_ENABLED`, `ADS_READ_ENABLED` | Per item, set when gated in |

**Cut:** A/B sample-size calculator, ad creative drafts, repurpose one into many, month calendar, MMM, focus-group simulation, narrative tracking, C2PA, influencer, localization beyond basics. WDL7 reviews and reputation stay in WDL7 (alert storage built, detection not).

**Turning off publish** must also cancel items already handed to a destination's scheduler. Each phase PR states its rollback.

## 7. Asset check (MK-1)

"Every claim has a source" cannot be enforced with today's parts: `agentOutputValidators.ts` attaches findings (even block-severity ones) to provenance and never stops output, `citationSupportHeuristic` passes at 35% token overlap, and the claim ledger is in memory. So:

- Drafts are generated as **structured segments**. Every factual segment carries a `source_id` from a closed set: approved claims in the brand kit, or evidence ids from the audit or claim ledger. Code checks each id and assembles the final text from segments, so nothing free-form is added after the check. Puffery and calls to action carry no source and are allowed.
- **Deterministic blocks:** missing or unknown `source_id`; a number not present in its source (`noInventedMetrics` with evidence numbers); superlatives or comparatives (best, #1, only, guaranteed, cheapest, "N x") without an approved claim; a comparative naming a competitor without an approved claim; health claims (`healthClaimGuard.ts` removes phrases today; MK-1 turns a hit into a block, and rules beyond AU TGA are new); testimonials or reviews without a source, and any fake or AI-made review (FTC 16 CFR 465 and 255; Australian Consumer Law ss18, 29); undisclosed material connections; political or social-issue ads (refused); banned words; spam-law fields for email.
- `brandGuard.ts` applies to crew prompt text only. Customer assets legitimately name platforms ("follow us on LinkedIn") and must not be blocked by it.
- **Model-judged, advisory only:** claim-to-source entailment and voice fit. The judge can move a draft to `needs_review`, never clear a block. Judge model and prompt version are pinned and stored on the asset.
- Every evidence span from scraped or search text goes through `wrapUntrustedContent`; the eval includes an injection case.
- `checkAsset()` runs in the Worker before storing and again at approval and publish, wherever the draft came from. A bring-your-own model is offered for drafting only after it passes the eval.
- **Provenance per asset:** model, prompt version, human approver, timestamps; exportable (EU AI Act Article 50(2) machine-readable marking falls on Luminara as provider and is the obligation to plan for; the 50(4) editorial exception covers public-interest text and likely does not apply to marketing copy). Check current Article 50 timing before MK-3.

**Eval and exit bar:** frozen set of at least 120 human-labelled drafts across the asset kinds, about half with planted span-level defects for every rule, plus hard negatives (legitimate numbers from evidence, plain puffery, naming a platform). Hashed, split dev/test. On test: 0 escapes of blocking defects, at most 5% false blocks on good drafts. Mutation run in CI: any rule that catches nothing fails. Separately, 50 drafts from the production hosted model labelled claim by claim: at most 1 unsupported factual claim passes. The judge stays advisory unless its agreement with human labels (kappa) is at least 0.6.

## 8. Publish design (MK-3)

- `prepared_assets` stays Prepare-only (its CHECK forbids `published`; changing a CHECK needs a SQLite table rebuild, which the migration rules in zoro 2.5 avoid). Add, by `ADD COLUMN`: `project_id`, `channel`, `scheduled_for`.
- New table `asset_publications`: id, account_id, project_id, asset_id, asset_body_hash, target, connection_id, approval_id, effect_key, remote_id, remote_url, status (`pending`, `handed_off`, `published`, `unknown`, `failed`, `cancelled`), scheduled_for, timestamps.
- New table `connector_connections`: account_id, project_id, provider, external_id, scopes, token_enc, key_version. Encrypt in the `crmBridgeCrypto.ts` format (`v1:`, AES-GCM, AAD bound to account). One row per client property, which `gsc_oauth_tokens` (primary key `account_id`) cannot do. On account deletion, revoke at the provider, then delete. Both tables go into `privacyService.ts` export/delete with tests (rule 2.6).
- Approval: reuse `mcp_action_requests`, adding a `publish` kind in code (today `ActionRequestKind` is `tool | budget_override` and create/read/consume filter `kind = 'tool'`), with hashed args `{assetId, bodyHash, target, connectionId, scheduledFor}`, so any edit voids it. Existing 30-minute TTL. A scheduled post consumes the approval when it is handed to the destination's own scheduler (WordPress future post, GBP scheduled post); no standing approvals in this track.
- Executor per target with credentials. `finalizeExternalEffect` only after the remote returns 2xx and an id. A stale lease on a publish goes to `unknown` and needs a read-back, never an automatic retry. Today a pending row older than the 5-minute lease is taken over and re-run, and with no database it returns not-duplicate. MK-3 adds an opt-in `noTakeover` mode used only by publish effects: a stale lease becomes `unknown`, and with no database the publish is refused. Existing callers keep today's behaviour, with a regression test for each. Asset id and slot are in the payload so the effect key is unique.
- Scheduling is handed to the destination. A second cron is not available (account cron-trigger cap, `wrangler.jsonc:10-11`). If Luminara ever needs its own sweep, it uses a queue consumer plus its `QUEUE_HANDLERS` entry in the same PR, or raises the cap first. The shared daily cron (`0 8 * * *`, 15 jobs, 120 s CPU) is not used for time-of-day work. MK-P follow-ups join `outcome_followup` with their own per-run cap.

## 9. Cost and metering

- New quota bucket `draft`, separate from `ask` (fix drafts are templates; model drafts are not). Metered per bundle (brief, draft, judge) by tokens, written to `cost_events` with real counts, not the flat 1 cent in `budgets.ts`.
- Rough bundle: about 25k input and 4.5k output tokens over 4-5 calls. Cheap per bundle on the hosted model at list price, but rate limits are the real constraint: confirm the hosted Groq tier and its tokens-per-minute before MK-2. Oracle's `max_tokens: 2048` is too low for structured long-form.
- Free: 1 bundle a day. Paid: monthly token allowance, never unlimited. Ties to draft PR #422 (free hosted-key ceiling) and draft PR #304 (Lumen prepaid ledger).
- Noise-floor and holdout sampling (section 10) is metered to `cost_events` under an internal account with a monthly cap set before MK-2.

## 10. Gates and measurement

**Growth first.** Through 28 Dec, growth outranks new features (`docs/plans/do-it-for-me-desktop.md:51`; 10 paying agencies at `:22`; 1,000 users at `gemini-decision-shadow.md:13`; 13 users at `:15`; the growth plan itself and its 19 Dec checkpoint are an owner doc outside the repo). So:

- **Before 28 Dec: no MK code.** Owner answers section 12, spec 0035 is written, the week-1 MK-0 application is filed.
- The growth task instead: up to 3 concierge proof reports for agency prospects, built by hand from existing snapshots and labelled with their measured-at dates (commercial-credibility CC5 item 4). These double as MK-P's design-partner trial (D7).
- **MK-P code starts 29 Dec.**

**Does the loop beat a document? (the "10x" question)** Within-user randomised holdout: for users with at least 2 eligible findings, code randomly picks which finding gets the prepared asset. Compare treated and untreated watch sets for the same user over the same 30 days (matches the existing 30-day follow-up horizon). Measure the noise floor first by sampling AI answers repeatedly before treatment. Report counts and a sign test until there are at least 30 published assets; no percentages before then, and no "10x" or ROI figure in copy until a number exists (WDL pushback).

**MK-5 demand gate:** at least 5 paying accounts ask for the item, or 20% of MK-2 users export to that channel.

## 11. Compliance by phase

| Phase | Requirement |
|---|---|
| MK-P | Before `GSC_READ_ENABLED` goes to production: privacy policy carries the Google API Services User Data Policy and Limited Use statement; Search Console data is not sent to model prompts unless the provider's DPA forbids training on it; `connector_connections` is in privacy export and delete |
| MK-1 | Section 7 deterministic rules; consent record model (lawful basis, source, timestamp, wording, jurisdiction); provenance record |
| MK-3 | Platform policies at publish time (Google Business Profile content policy, LinkedIn, Meta synthetic-content rules) |
| MK-5 email | Provider owns the list and unsubscribes; Luminara checks opt-in type and sender authentication; CAN-SPAM postal address, opt-out within 10 business days, no deceptive subjects; inferred consent does not satisfy GDPR, ePrivacy or UK PECR (PECR soft opt-in only for existing customers); sub-processor and DPA updates for the provider, and for Groq when lead data reaches prompts |

## 12. Owner decisions

Now:
- **D1** Accept that through Q1 2027 Luminara will not match suite feature lists (no social scheduler, email sender or ads manager). It wins on next move plus measured proof and exports to the tools buyers keep. **Owner: yes (2026-12-09).**
- **D4** Model drafts are metered, never unlimited; numbers come from the pricing track. **Owner: yes (2026-12-09).**
- **D5** No MK code before 28 Dec. **Owner: overridden (2026-12-09): build now, no waiting.** Build starts 2026-12-09 with MK-P, MK-1 and MK-3 in parallel, then MK-2 and MK-4. Every slice ships behind its flag (default `"false"`) as a draft PR into staging, so the growth push is not exposed to unfinished features. Section 10's "no MK code before 28 Dec" is superseded.
- **D6** Request Google Business Profile API access. **Owner submitted 2026-12-09** from the Luminara Digital Agency Google account, Cloud project `luminara-suite` (number 274315225068), profile "Luminara Digital" (Verified). Google reviews it; approval shows as 300 QPM on the project's Business Profile API quotas.
- **D7** Agency design partners. **Owner: none yet (2026-12-09); the product is how we find them.** MK-P's business exit counts the first 3 agencies that sign up and receive the report.

Later:
- **D2** (decide when MK-3 runs on staging) First social target after WordPress and GBP: LinkedIn direct (one-shot app review), Buffer by pasted personal key (multi-tenant OAuth unconfirmed; legacy REST retires 1 Feb 2027), or the owner's Telegram channel.
- D3 removed: the email provider is a team decision when the MK-5 demand gate passes (Resend is already used for product mail). Tier allowances beyond D4 come from the pricing track (draft mapping: Free 1 bundle a day; Starter monthly allowance and export; Growth larger allowance, week view, approved WordPress/GBP publish; Agency client approver, custom-domain report, spend ceiling).

## 13. Review record

| Round | Reviewers | Verdict | Outcome |
|---|---|---|---|
| 1 | Backend/data, AI/compliance, product/growth, citation verifier on v0.1 | Go with changes in all three scopes: 7 blockers, 20 majors; verifier found 10 material errors | All applied in v0.2 |
| 2 | CEO gate on v0.2 | Go with changes: 1 blocker, 6 majors, 3 minors | All applied in v0.3: staged MK-0 filing (no LinkedIn on a mockup), no code before 28 Dec with concierge reports instead, MK-P is the WDL8 report and never waits on WDL6b/GSC/TM, TM fallback by 31 Jan 2027, positioning line without competitor names or "proves", D1 reframed as breadth-for-depth, business exit with design partners (D7), D2-D4 deferred or narrowed, Google Limited Use row, sampling cost cap |
| 2b | Citation verifier on v0.2 | All 10 round-1 errors fixed; 15 new partial or wrong items, about 50 checks passed | All 15 applied in v0.3: brand memory syncs to D1; no second cron (account cap); Citation Watch merged in #174; `publish` kind and approver check are new code; stale-lease change stated; `ORBIT_SHELL` and Analyst are planned, not built; validator and health guard behaviour; growth citations; migration-rule wording; staging hash 829c569; PR #422/#304 titles; DMP MCP gate; Article 50(4) reading |
| 3 | CEO gate on v0.3 | **GO**; all 10 round-2 findings confirmed; 4 minor wording fixes | Applied in v0.4 without another round (as the gate allowed): opt-in `noTakeover` for publish effects only, TM3 not a prerequisite for MK-3, MK-2 exit honours the 31 Jan fallback, DMP difference line scoped to what is built |

Round 1 findings and where they landed:

| Finding | Fix |
|---|---|
| CMS relay never publishes; marks done before any write | Section 3 row; section 8 executor and finalize-after-2xx |
| `prepared_assets` forbids `published` | Section 8: separate `asset_publications`, ADD COLUMN only |
| "Every claim has a source" unenforceable | Section 7 structured segments, deterministic blocks, eval bar |
| Cost compared to template fix drafts; free tier is 3/10 not 25 | Sections 3, 9 |
| Surface fork with Track TM, "Content Studio", new teammates | Section 5 |
| Tier mapping wrong ("Digital" is not a plan; unlimited drafts) | Sections 3, 12 D4 |
| MK code before 28 Dec breaks the growth gate | Section 10 |
| Approval record already exists (`mcp_action_requests`) | Section 8 |
| Who approves not stated | Section 5 |
| Outcomes ledger is enquiry-only | Section 6 MK-P uses migrations 0048/0054 |
| Retest and GSC read are not built | Sections 3, 6 |
| Timed-out publish can double-post | Section 8 |
| Daily cron cannot schedule publishing | Section 8 |
| Brand memory is browser-only; brandGuard would block customer copy | Sections 3, 6 MK-1, 7 |
| Connector lead times and Buffer/Google Ads changes | MK-0, D2, MK-5 |
| Consent guard does not fit list email | Section 11 |
| No flags or kill switches | Section 6 |
| 10x test self-selected | Section 10 holdout |
| DMP "nothing measures" claim false | Sections 2, 4 |
| DMP terms and AI-tell scan | Section 2 rules |
| Prompt injection from scraped text | Section 7 |
| Positioning drifts to HubSpot-lite | Section 4 coherence rule; cuts in section 6 |
| Android and TMA absent | Section 5 matrix |
| Crew prompts must track features | Section 6 preamble |
| Resend exists; DNA has negativeConstraints; TM plan not on staging; growth figures unsourced | Sections 3, 10, header |
