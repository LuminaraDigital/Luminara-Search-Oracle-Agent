# Luminara teammates: one redesign for web, desktop, Android and the Telegram Mini App (Track TM)

**Date:** 2026-12-08
**Status:** v0.5: all owner decisions D1 to D9 answered (2026-12-10), design direction approved, two review rounds (v0.2 and v0.3) applied. TM0a is done; TM1 may start. Review record in section 12.
**Prototype:** https://claude.ai/artifact/RMs9a6LaNmeeJcsC7iJwyu (private to the owner; example data only)
**Relation to other plans:** additive. Track SW (`founder-swarm-business-brain-additive-plan.md`) still owns the agents, run engine and roster. Track AE (`luminara-agents-everywhere.md`) still owns how hosts connect. This plan owns how every Luminara surface looks and behaves, and the shared card format both of those need. It supersedes the shell in PR #398 (Night Foundry ledger) by building on it, not beside it (section 9).

---

## 1. What the owner asked for

Redesign the desktop app, Android app, web app and Telegram Mini App so they work and look like the strongest agent products out now (xAI's Grok Bot, Meta's Muse, OpenAI's dots), change the design completely, and beat them while also plugging into them, so one product can reach millions of people through other companies' agents.

## 2. What the three products are (read 2026-12-08)

All three are the same category: an **always-on agent with its own computer, memory and approval rules, that you message from the apps you already use.** None is a specialist.

| | Grok Bot (xAI) | Muse (Meta) | dots (OpenAI, 29 Sep 2026) |
|---|---|---|---|
| Unit | Many role bots per team (Sales Outbound, Paid Media, Chief of Staff) that hand work to each other | One personal agent | One named "primary dot" per person; specialist dots for enterprise in preview |
| Where you talk to it | Slack, Teams, meeting calls; macOS and iOS apps | Muse app, desktop, WhatsApp, text or voice | ChatGPT web, desktop, mobile; Slack and Teams; texting later |
| Computer | One cloud computer per person, only their bots use it; live "Working / You're in control" view | Secure Linux VM with a browser, shared with the user | Cloud computer and browser per dot; can be given the user's laptop |
| Control | Choose which action types need a yes (send, spend, delete, publish); Approve / Edit / Discard card | Approve before sending or buying; audit trail of past and planned actions | Custom Rules: allow, ask, block per action; automatic review of risky actions; Activity View to watch and redirect |
| Proactive | Morning suggestions ("Update / Not now" card) | Suggestions that learn long-term goals | Researches on its own when idle, read-only |
| Teaching | Record a task once, it reruns it | Builds a missing tool itself | Learns preferences over time |
| Third parties | Bots sign into your web apps as you; no public bot API on the page | App connections (email, calendar, Instagram); no developer program on the page | "Plugins" to over 4,000 apps through ChatGPT app controls |
| Price | Inside Grok Premium, Super, Ultra; teams and enterprise | Not listed | First dot inside ChatGPT Pro and Business Premium; more dots and more capacity sold later |

Sources, all first-party pages fetched 2026-12-08: `grok.com/product/bot`, `muse.ai`, `openai.com/index/introducing-dots/` (dated 29 Sep 2026, updated 3 Nov 2026). The figures in the table (the 4,000 apps, the plan names) are each company's own claims, not checked by us. OpenAI's 2 Dec 2026 post on wider dots availability was not read and may change the price row.

**What this means for us.** These are general agents. Each of them will need specialists to do one job well, and the plugin catalogues (ChatGPT's 4,000 apps, Grok's signed-in apps) are how they get them. Luminara should be the specialist every general agent hires for one job: **getting a business found and recommended by AI search and normal search, with evidence.** That is the "beat them and join them" model in one sentence:

- **Beat them** at the one job, in our own apps: deeper evidence, real crawls, real AI engine checks, fixes shipped with receipts. A general agent with a browser cannot match a product that has run thousands of visibility audits.
- **Join them** as the connector their agents call (Track AE already serves `https://luminarasuite.com/api/mcp` with OAuth and named agents, `specs/0031-named-agents-over-mcp.md`). Every dot, Grok Bot and Claude session that touches marketing becomes a sales channel instead of a competitor.

### 2.1 Where we win, and how we will know

| Where we win | Why they cannot match it soon | Event that proves it |
|---|---|---|
| A first audit with no account and no paid plan | All three need an account, and dots and Grok Bot need a paid plan | `instant_audit_completed` from visitors with no account |
| A public receipt for every audit and every shipped fix (what was checked, when, what AI answered, what changed) | A general agent's browser session leaves no shareable, dated evidence | Receipt pages opened by people who are not the owner |
| Scheduled re-checks with before and after on Home | Their proactive work is general; they hold no visibility history per page | Accounts with a second audit 7 days after the first |
| One decision, approved anywhere: the same card in the web app, desktop, Android, Telegram, and inside Grok or ChatGPT, cleared everywhere once answered | Each of them keeps approvals inside its own app | Approvals answered from a surface other than the one that raised them |

## 3. Rules this plan keeps

1. **No clone.** We do not copy Grok Bot, Muse or dots: not their names, layouts, illustrations or wording. We take the category's working ideas (named teammates, activity, approval cards, rules, a live view of the work) and build them in Luminara's own language. The GitHub "grokbot clone" projects (Sparkleeop, beatvultures, kylin-feng, Rakazo, OpenMausBot, Codync and others) are not forked, vendored or published into: the owner already ruled this out on 2026-11-12, and their licences and key handling are unreviewed.
2. **One brand, new feel.** The owner settled D3 on 2026-12-08: black and gold, the logo (`public/boot-mark.webp`) and the type (Instrument Serif, Outfit) stay; structure, navigation, components, motion, characters and copy all change, toward modern, fun and agentic (section 5).
3. **The landing is not in this plan** unless the owner says otherwise (decision D1). On 2026-11-15 the owner called it finished.
4. **Never mix designs.** Each surface switches to the new design in one release behind a flag. No old page chrome (headers, sidebars, page frames) survives inside the new shell; an old tool may appear inside a teammate thread only once it is restyled to the new components. The desktop app inherits web Orbit with TM1's flag; the Telegram bot's cards and the Mini App ship together in TM2. The crew characters never appear (for example in notifications) on a surface that still shows the old design.
5. **Trade dress gate.** Before any surface ships, a written side-by-side of each new screen against Grok Bot, Muse and dots, signed off by the owner, including the crew characters. The characters' eyes are not plain circles (slits or small crescents, different per character) so they read as Luminara's own, and the word "dot" is never used for them. Competitors' names never appear in the product UI.
6. **Honesty.** No invented scores, users or results in the product or the mock-ups. Every number on a card comes from a stored row; a missing value says "not measured" (Track SW and spec 0031 rules). The prototype's example business and answers are labelled as example data.
7. **Growth first.** The 28 Dec gate (1,000 activated users) comes first. Nothing here may slow the first Instant Audit; the web slice ships behind a flag and is measured against the old flow.

## 4. The product, redesigned: from 30 views to four places

Today the web app has 41 `AppView` values (`types.ts:9`), Android has 11 screens, and the Mini App is the same `App.tsx` with `TelegramBottomNav`. A new user meets tools. The redesign gives them **teammates who do the work and four places to see it**, the same on every surface.

**What is thrown away:** the app header and page-per-tool navigation, Dashboard, Launchpad, the separate Ask/Oracle page, the Telegram bottom nav, Android's Dashboard/Audit/Ask/Scout/Studio tab structure, and the Night Foundry ledger shell's naming. Their working parts (the audit engine, chat, findings, drafts, memory) move inside the four places below.

### 4.1 Home: the Activity feed

The first screen after sign-in, on every surface. One column of what Luminara's teammates did, are doing and need from you, newest first, grouped by project:

- **Working now**: a live line per running job ("Auditor is checking 38 pages of acme.com.au, 12 done"), tap to watch it (4.4).
- **Needs you**: approval cards and questions, pinned to the top until answered.
- **Done**: results with receipts (what changed, when, the evidence link).
- **Suggested**: at most three proactive suggestions a day, each with one action and "Not now".

This replaces Dashboard, Launchpad and the old landing-into-app hop. An empty account sees one card: "Give Auditor your website" with the domain field inline, which starts the Instant Audit. That keeps the activation event (`instant_audit_completed`) one step from sign-in.

### 4.2 Teammates

Each roster agent from Track SW is a person-like teammate with a name, a gold shape character (section 5; Analyst and Prospector get theirs in their own slice), one job line and its own thread per project:

| Teammate | Job | Built from |
|---|---|---|
| Auditor | Finds what stops AI and search from recommending you | Instant Audit, crawler, `ask_auditor` |
| Fixer | Drafts and ships fixes, with your yes | prepared assets, CMS relay, `ask_fixer` |
| Coach | Picks this week's one decision and checks it happened | weekly decisions, `ask_coach` |
| Analyst (later, SW) | Tracks AI answers and rankings over time | visibility unit tests, forecasts |
| Prospector (later, SW) | Finds and qualifies leads (Agency plan) | enquiry desk, CRM |

Talking to a teammate is the old Ask/Oracle chat, scoped to that teammate's job. "Ask Luminara" (no teammate picked) routes to the right one and says which. Teammates can hand work to each other in the thread ("Auditor found 3 schema faults; handing to Fixer"), shown as one line, not a separate chat.

### 4.3 Inbox: approvals and rules

Every action that writes, spends, publishes or contacts someone waits here as a card (4.5). Above the list, **Rules** sets the default per action type for each project:

| Action type | Allow | Ask (default) | Block |
|---|---|---|---|
| Read and audit | default | | |
| Draft a fix (not published) | default | | |
| Publish to the website (CMS) | | default | |
| Spend paid credits or ad money | | default, with a ceiling | |
| Send email or messages | | default | |
| Delete anything | not offered | default | |

**This is new server behaviour.** Today `decideToolCall` (`worker/mcpGovernance.ts:148`) asks only for `destructive` tools; `write` tools run, or are refused on a paid credit class without a subscription. TM3 therefore adds a map from each tool to one of the six action types, and "Ask" for publish, spend and send becomes the default. Rules can only tighten from there: read and draft can be moved to Ask or Block; publish, spend, send and delete can be moved to Block but never to Allow in v1 (decision D4). A draft never touches a live site.

Safety around rules:
- Only a signed-in person can change a rule. An agent token (MCP, any host) can read rules, never write them.
- Every rule change writes an audit log entry (`worker/auditLog.ts`, as MCP calls do today).
- Approval links never carry a bearer token; they open the signed-in approve-or-deny dialog (spec 0031).
- Approving from a phone notification requires unlocking the phone; the lock screen shows the teammate and action type only, not the content.

This is the Review inbox from PR #398, extended with rules; it uses the existing approve and deny routes (`worker/index.ts:2083`, `/mcp-action-requests/:id/approve|deny`) and the `?mcp_approval=<id>` link (`worker/mcpServer.ts:703`).

### 4.4 Watch it work

Grok Bot and dots let you open the agent's computer. We do not rent a computer per user (Track AE section 3 rules this out on cost and safety). Instead, the **Work panel** shows Luminara's own work as it happens: the page list as the crawler fetches it, each AI engine question and the answer that came back, each fix draft with its diff, each publish with its receipt. It is a ledger, not a video: every line is a stored fact that can be cited later. The typed stream, the progress numeral and the speech bubbles on the Home stage all come from the same Progress card fields; nothing is written for effect. On wide screens it is the right-hand panel; on phones it is a sheet over the thread.

### 4.5 One card format everywhere (the engineering core)

Every surface, and every host through MCP, shows the same five cards:

| Card | Fields | Buttons |
|---|---|---|
| Progress | teammate, project, step, done/total, started | Watch, Stop |
| Approval | teammate, action, target, why, cost, risk, expires | Approve, Edit, Decline |
| Result | teammate, verdict, evidence links, date checked | Open, Share |
| Suggestion | teammate, one action, reason | Do it, Not now |
| Question | teammate, question, options | the options |

The card is a JSON shape with a version, defined once in a new top-level `shared/cards/` directory (none exists today; it needs `tsconfig.json`, Vite and Worker build includes) and rendered four ways: React for web, desktop and the Mini App; Compose for Android; Telegram bot messages with inline buttons; and MCP tool answers (text plus a `luminarasuite.com` link, which is what spec 0031 already returns). A card that a host cannot render as buttons always degrades to one sentence and one link. **This is the piece that lets Luminara live inside Grok Bot, dots and Claude without losing its brand:** the host shows our card, the decision comes back to our Inbox.

## 5. The new design language

Working name **Orbit**, taken from the existing orbit logo mark, not a new brand. The owner's answer to D3 (2026-12-08): keep the brand colours and the premium feel, but make the apps more modern, more fun and less serious, with an agentic look and feel, so they look and feel different from today and from the three competitors. Orbit supersedes the in-app "Night Foundry ledger" layout; `design.md` keeps its palette and type, and its rules for the app chrome change as below.

- **The crew are characters.** Auditor, Fixer and Coach are gold shapes with two-dot faces that blink: a lens with a scanning ring, a faceted diamond, a four-point star. Never human faces, never mascots with limbs. Each has a voice line style: short, warm, first person ("Found a quick win. Can I ship it?").
- **They move by state.** Resting: breathes slowly. Working: scans and says what it is doing. Needs you: bobs and pings until answered. Done: glows and leaves a receipt. This replaces status badges; the same four states drive web, Android, Telegram avatars and notification icons.
- **Mission control.** Home opens on a live stage: the business as a planet horizon (the landing's globe language), the crew in orbit around it with speech bubbles of what each is doing, and a gold comet when one hands work to another. Below it: what needs you, then the trail of what got done.
- **The signature moment.** When a teammate finishes a job, its glow closes into the Result card, and the card turns into a shareable receipt with one tap. This is the moment people screenshot and send on, and it is TM1's acceptance test: an Instant Audit ends in a receipt a visitor with no account can open.
- **Decisions are a deck on phones.** Approvals arrive as a stack of cards. Swiping only skips (left) or opens "Show me" (up); it never says yes. Read and draft actions take one tap on the gold button. Publish, spend, send and delete need a deliberate tap on a button that names the target and cost, followed by a 5-second undo where the action can be reversed, or a confirm step where it cannot. Every gesture has a button, so screen readers can do everything. Ends in "Inbox zero" with a celebrating teammate. Web shows the same card inline with "Ship it", "Show me first", "Not this one".
- **The composer is a command bar.** Pill-shaped, gold-ringed, at the bottom of every screen, with the answering teammate's face in it, `@teammate` mentions, slash chips (`/audit a competitor`, `/fix the top issue`, `/plan my week`, `/watch live`), paste-a-link, and hold to talk (later: the existing voice session in `App.tsx`, state `isVoiceActive`; decision D6). On phones the crew's orb is the raised centre button: hold it to talk.
- **Live panel.** A big serif progress numeral, a typed stream of the current step with a blinking caret, and "This week, together" tiles counting shipped fixes, audits and AI answers checked. A tile with no stored rows is hidden or reads "not measured", never a celebrated 0. The hand-off comet fires only on a real hand-off event.
- **Shape and colour.** Black and gold only. Large radii (20 to 28px), gold gradient borders on the one card that needs you, soft gold glow from the horizon, serif display for questions and numbers, Outfit for everything else. Gold stays for live things and the one action; the 5% accent budget in `design.md` is relaxed to 10% on Home's stage only. Gradient borders only on the one card that needs you; still no gradient text and no glass panels. Questions and numerals stay in roman serif, never italic.
- **Fun, not childish.** Copy reads like a teammate, not a dashboard ("Nice. Your crew has it from here."). No emoji, no confetti, no sounds by default.
- **Motion that respects people and phones.**
  - Honour `prefers-reduced-motion` and Android's "remove animations"; Telegram does not pass the setting reliably, so there is an in-app Calm mode switch.
  - Nothing loops forever: "needs you" bobs three times, then settles to a still gold ring and the count; resting breath is slow and pauses when the tab or app is hidden or on battery saver.
  - At most one animated character on screen at a time on Android and in Telegram.
  - Animation uses CSS transforms and opacity only (no animated blur or glow, no animation libraries on the critical path, as `design.md` already requires).
  - Test on a low-end Android phone before TM5 ships.
- **State is always words too.** Each character has an accessible name and state ("Auditor, working: reading /services/implants") and a polite live-region line; colour and motion never carry state alone. Gold text meets 4.5:1 for body text and 3:1 for large text; gold buttons carry black text. Hold-to-talk has a tap alternative.
- **Personality from timing, not assets.** Each character has one idle loop of its own: Auditor sweeps, Fixer taps, Coach nods.
- **The receipt is the hero.** A foil seal draws once on every receipt, with the date and how many checks it covers. It is Luminara's own mark of proof.
- **Tokens shared by code.** Today the palette lives twice: `tokens.css` for the web and `core/designsystem/LuminaraTheme.kt` for Android. Move it to one `tokens.json` and generate both (plus Telegram theme fallbacks), so the surfaces cannot drift again. The crew's shapes and four motion states become shared components on each platform.
- **`design.md` changes with this.** The TM1 PR amends it: genre becomes Orbit; app pages are no longer "atmosphere subtle only"; the marketing bans (card grids in heroes, glass, gradient wordmarks) stay for marketing and do not apply inside the app; app names become Home, Teammates and Inbox in place of Ask and Dashboard. Where `design.md` and this section disagree, this section wins for the app only.

The prototype (link at the top) shows all of this with example data: web and desktop mission control (Ship it and Not this one work, and the stage reacts), the Android approval deck (Yes and Skip work through three cards to Inbox zero), the crew in a Telegram chat, and a "Meet the crew" sheet of the three characters and their four states.

## 6. Surface by surface

| Surface | Today | After |
|---|---|---|
| Web (`App.tsx`, React) | 30+ views, old header, PR #398 ledger shell unmerged and conflicting | Orbit shell with the four places; old views reachable as tools inside a teammate thread, then retired one by one |
| Desktop (`electron/`, loads the web app) | Wrapper around the web URL | Same Orbit web build plus what a desktop agent needs: tray icon with the "Needs you" count, native notifications for approval cards, a global "Ask Luminara" shortcut, launch at login (off by default) |
| Telegram Mini App (`components/telegram/`) | Same `App.tsx` with `TelegramBottomNav` | Phone layout with Telegram theme and safe areas; the bot sends Progress, Approval and Result cards as messages with inline buttons (`worker/telegramBot.ts` already sends inline keyboards), so a person can run Luminara from chat. Stars-only payments; no external payment links in cards or the Mini App; suggestions are opt-in and stay inside Telegram's rate limits |
| Android (`apps/android`, Compose, 11 screens) | Obsidian Gold screens; no Inbox, Teammates or Activity screen | New UI, not a re-skin: the four places in Compose from the shared tokens and card format. Approval notifications (unlock to approve, no content on the lock screen). Play: notification permission asked when the person first turns on approvals, not at launch; Data safety form updated for activity data; no background-location or exact-alarm permissions |
| Hosts (Grok, ChatGPT, Claude, Antigravity, Cursor) | Track AE connector, 3 named agents, approval links | Cards degrade to sentence plus link; the decision lands in the same Inbox (section 8) |

## 7. How the code changes

1. **Shared contracts.** `shared/cards/` (TypeScript types, a JSON schema, a version number, and fixtures). The Worker builds cards; clients only render. A Kotlin copy is generated from the schema for Android so the two cannot drift.
2. **One activity endpoint.** `GET /api/activity?project=` returns cards for Home, built from tables that already exist: `audit_runs` and `audit_findings` (`migrations/0005_visibility_agent_platform.sql`), `weekly_decisions` and `prepared_assets` (`migrations/0014_weekly_decision_loop.sql`), `mcp_action_requests` (`migrations/0011_mcp_action_requests.sql`). No new table in TM1. When Track SW's run log lands (SW1a), Progress cards read from it.
3. **Rules table.** TM3 adds one migration, `project_action_rules` (project, action type, mode), read in the same governance check that decides when an `mcp_action_requests` row is needed. The migration file name is chosen when it is written (other sessions number migrations in parallel).
4. **Web shell.** Start from PR #398's `components/shell/AppShell.tsx` and root `ledger.css` (branch `feat/app-ledger-redesign`, not on staging), rename to Orbit, add the Work panel and Home. `App.tsx` routing maps old `AppView` values to "teammate + tool" so deep links keep working. PR #398 was converted to a draft on 2026-12-08 so a half-new shell never merges alone; TM1 builds on it. All TM PRs stay drafts until their slice is complete.
5. **Push.** Telegram bot messages (exists), web push for desktop and browser, and Android notifications. Android push needs production push setup first, so it is the last slice.
6. **Feature flag.** There is no per-account flag system today: flags are Worker env vars (`worker/env.ts`, listed in `worker/preprodFlags.ts`), and the only client flag fetch is `fetchTrustFlags` (`services/trust/trustClient.ts:75`). TM1 adds an `ORBIT_SHELL` env flag, a small client flag fetch modelled on `fetchTrustFlags`, per-account assignment for new accounts (new code), and an `isInTelegram` check so the web and Mini App switch separately (they share `App.tsx`).

## 8. Joining them: the plugin side

Track AE stays the owner of connectors. This plan adds three things it needs:

1. **Cards in host answers.** Every MCP tool answer carries the card JSON in structured content and the one-sentence form in text.
2. **ChatGPT.** dots reach apps through ChatGPT's plugin ecosystem; Luminara should be listed there as its own app (same MCP endpoint, OAuth). This is a Luminara package in OpenAI's own directory, which fits the owner's rule, but it is a submission under OpenAI's review and terms with an unknown timeline, so it needs the owner's yes (D5). Track AE's host list already names ChatGPT.
3. **Muse.** Meta's page shows no developer program. Nothing to build until one exists.

**The business model.** Free to connect from any host on the free plan (`mcp:free`, spec 0030), because each connection brings a business into Luminara. Paid plans charge for work, not seats: each plan includes a monthly amount of teammate work (audits run, fixes shipped, AI answers tracked), and Agency adds client projects. Pricing numbers are the owner's call and belong in the pricing track, not here (decision D7). Data from connections is used only to serve that user until the privacy policy is changed and the owner approves anything more.

## 9. Order of work

| Slice | What | Ships to | Depends on |
|---|---|---|---|
| TM0a | Owner decisions D1 to D9. No code | nothing | this plan |
| TM1 | Web only: Orbit shell from PR #398, Home with the empty-state audit card, the audit's live Work panel, and the receipt at the end. Teammates and Inbox as simple lists. The crew appear as static gold shapes with the four states in CSS (no blink or bob loops yet). Flag on for new accounts only. Acceptance test: the receipt, not the stage | staging, then production behind the flag | TM0a; PR #398 drafted or closed into this |
| TM1.5 | The rest of section 5 on web: mission-control stage and comet, command bar with slash chips, live panel tiles, character motion and Calm mode, the receipt seal | staging, then production behind the flag | TM1 read; after 28 Dec, or after the 19 Dec checkpoint if the owner says so |
| TM0b | `tokens.json` generating CSS and Kotlin; card schema in `shared/cards/` with fixtures | nothing user-visible | TM1 shipped |
| TM2 | Telegram Mini App on the Orbit phone layout; bot sends cards with inline buttons | staging, then production | TM0b |
| TM3 | Rules (tool-to-action map, migration, governance check, Inbox UI); card JSON in MCP answers | staging | TM0b; Track AE slice B merged |
| TM4 | Desktop: tray, notifications, global shortcut | signed desktop build | TM1; **blocked** until the desktop items from the 2026-11-20 review are closed |
| TM5 | Android: new Home, Teammates and Inbox screens in Compose; approval notifications | Play internal track | TM0b; Android release signing set up |
| TM6 | Retire old views as they move inside teammate threads; one per PR | production | TM1 read |

**Against the growth gate.** Only TM0a and TM1 may start before 28 Dec 2026; TM2 to TM6 start after. If a growth task (the audit-to-signup funnel, outreach) and TM1 compete for the same day, the growth task wins. TM1 is the only slice that touches the activation path.

**Reading TM1.** With today's traffic no comparison will be statistically sound, so the read is directional: wait for at least 50 new accounts on each side (same weeks, same sources) and compare first-audit completion. The owner holds the kill switch (`ORBIT_SHELL` off) and uses it at once if completion on Orbit is clearly lower.

## 10. Decisions for the owner

| # | Decision | Recommendation |
|---|---|---|
| D1 | Is the landing page in scope? | **Answered 2026-12-10:** no. Keep it; the app moves to Orbit |
| D2 | Does Orbit replace PR #398 (ledger shell)? | **Answered 2026-12-08:** yes. #398 is now a draft and TM1 builds on its shell |
| D3 | Brand colours, or a completely new look? | **Answered 2026-12-08:** keep the brand colours and premium style; make the apps modern, fun, less serious and agentic (section 5) |
| D4 | Can people set publish, spend, send or delete to "Allow"? | **Answered 2026-12-10:** not in v1 |
| D5 | Submit a Luminara app to ChatGPT's directory as the host after Grok? | **Answered 2026-12-10:** yes, after Grok. The submission itself still needs the owner's yes before it is sent |
| D6 | Voice in the composer in TM1? | **Answered 2026-12-10:** no, TM2 or later |
| D7 | Paid plans charge for work included, not seats? | **Answered 2026-12-10:** yes in principle; numbers in the pricing track |
| D8 | If the 19 Dec growth checkpoint is behind, does TM1 pause? | **Answered 2026-12-10:** yes; the owner decides on 19 Dec |
| D9 | Desktop: stay a web wrapper with tray and notifications, or become an always-on native shell? | **Answered 2026-12-10:** wrapper with tray in TM4; revisit after TM4 ships |

## 11. Risks

- **Scope against the growth gate.** Four surfaces is months of work; the 28 Dec target is 20 days away. Only TM0 and TM1 should start before it, and TM1 only behind a flag.
- **PR #398 has conflicts** with staging since 2026-11-15. Rebasing it is the first job of TM1.
- **Concurrent sessions** share the main checkout. All TM work happens in worktrees from `origin/staging`.
- **Host behaviour is untested.** The Grok connector's signed-in half has never been tested live (Track AE section 2); cards in host answers must be checked in each real host before any marketing claim.
- **Copying risk.** The trade dress gate (section 3, rule 5) applies to every screen before release.
- **Rules change server behaviour.** Making publish, spend and send ask by default (TM3) will interrupt agent flows that run without approval today. Announce it in the Ship Log before it ships.

## 12. Review record

- v0.1 (2026-12-08): written from the three product pages (fetched that day), Track AE, spec 0031, `types.ts`, `design.md`, `tokens.css`, `worker/mcpGovernance.ts`, `worker/index.ts` on `origin/staging` at `021b8d67`.
- Round 1, CEO gate: GO WITH FIXES, 13 fixes. Applied: sources line (2), "Where we win" table (2.1), D3 reframed as a rule conflict and a "thrown away" list (3, 4), trade dress gate as a rule (3.5), signature moment and Orbit tied to the existing mark (5), TM0 split so only decisions precede TM1 and nothing after TM1 starts before 28 Dec (9), directional TM1 read with a minimum sample and the owner's kill switch (9), rule-change safety, notification and link rules (4.3), Telegram and Play policy items (6), ChatGPT listing as a submission decision (8), privacy wording (8), D8 and D9 (10), PR #398 draft status (7).
- Round 1, technical verifier: most claims correct. Fixed: 41 `AppView` values; governance today asks only for destructive tools, so default Ask for publish, spend and send is new behaviour needing a tool-to-action map (4.3); no flag system per account exists, so `ORBIT_SHELL`, a client fetch and per-account assignment are new code (7.6); no `shared/` directory exists (4.5); `Waveform.tsx` is visual only (5); migration numbers cited (7.2); `ledger.css` is at the root of the #398 branch (7.4); Android needs new screens, not a re-skin (6); rule 4 contradiction resolved (3.4); the "relax to Allow" sentence removed (4.3). Telegram inline keyboards confirmed in `worker/telegramBot.ts`.
- v0.3 (2026-12-08): owner answered D3 (keep colours, make it modern, fun, less serious, agentic) and approved the rebuilt prototype. Section 5 rewritten around the crew characters, mission control, the approval deck and the command bar.
- Round 2, CEO, design, accessibility and policy review of v0.3: GO WITH FIXES, 11 fixes, all applied: TM1 cut to static characters, Home card, Work panel and receipt, with the rest in a new TM1.5 after the gate (9); 4.2 and 4.4 brought in line with section 5, with bubbles and stream fed only by stored Progress fields (4); empty tiles and comet only on real events (5); never-mix rule covers desktop, bot cards and notification avatars (3.4); motion caps, Calm mode, one animated character on phones, state as text, contrast and a tap alternative to hold-to-talk (5); swipe never approves, and publish, spend, send and delete need a labelled tap plus undo or confirm (5); characters included in the trade dress gate with non-circular eyes and no use of "dot" (3.5); `design.md` amendments listed (5); idle personality by timing and the receipt seal (5).
- Verdict after round 1: go for the owner's decisions (TM0a). A second review round runs on v0.2 after the owner answers D1 to D9.
- v0.5 (2026-12-10): the owner answered D1 and D4 to D9, each as recommended (D2 and D3 were answered on 2026-12-08). No section changes: every answer matches what the plan already assumed. TM0a is done.
