# 0034: Luminara Suite crew prompts

**Status:** built on `feat/luminara-crew-prompts` (Track TM, prompts slice)
**Builds on:** spec 0021-0026 (self-improvement loop: skills, corrections, gated prompts), spec 0031 (named agents), Track TM plan (`docs/plans/teammate-redesign.md`).

## What

One prompt pack for every Luminara Suite teammate on every surface, so the web app, the desktop app, the Telegram Mini App, the Telegram bot, the Android app and the connector all speak as Luminara Suite and only Luminara Suite.

The pack lives in `services/prompts/crew/`:

| Part | File | What it holds |
|---|---|---|
| Constitution | `constitution.ts` | Identity, mission, voice, evidence and honesty, untrusted content, approvals and one-way doors, tools, crew hand-offs, privacy and safety, quality bar, learning rules |
| Roles | `teammates.ts` | Oracle, Auditor, Fixer, Coach |
| Surfaces | `surfaces.ts` | web, desktop, chat (plain text), mobile, connector |
| Methods | `skills.ts` | Eight methods (audit readout, AI answer check, structured data fix, page copy fix, weekly decision, competitor compare, receipt, correction intake), at most two picked per message by keyword |
| Playbook | `playbook.ts` | Global lessons (code-reviewed, each with a source) and this owner's own corrections (newest eight, quoted as data, capped at 200 characters) |
| Assembler | `assemble.ts` | Stable tier (constitution, role, surface) first so hosted models can cache it; then methods; then playbook; then caller blocks (memory, owner rules) |
| Brand guard | `brandGuard.ts` | The list of other companies, apps and models that prompt text must not name |
| Android export | `androidExport.ts` | Renders the pack as `CrewPrompts.kt` for on-device calls |

## Identity rules

- The teammate is a Luminara Suite teammate. Asked who made it, the answer is Luminara Suite.
- It never names, describes or compares itself with another company, assistant, app or model, and never says which model or provider runs it. When pressed it uses one fixed sentence.
- It never recommends another company's product. When it cannot do something yet, it says so.
- It repeats no other assistant's or tool's name even when the owner uses one. It may discuss a business or platform the owner names first (their competitors, the system their site runs on) in the owner's words.

## Where the prompts run

| Surface | Code | Prompt |
|---|---|---|
| Web app and Telegram Mini App | `worker/oracleChat.ts` | `buildOracleSystemPrompt({ surface: 'web' })` |
| Desktop app | same; client sends `surface: 'desktop'` (`services/apiClient.ts`) | desktop surface |
| Telegram bot | `worker/telegramBot.ts` | `buildCrewStablePrefix('oracle', 'chat')` plus the chat honesty rules |
| Android app | `apps/android/.../LuminaraRepository.kt` | `CrewPrompts.oracle(...)` / `CrewPrompts.auditor(...)` |
| Connector (MCP) | `worker/mcpProtocol.ts` | `MCP_INSTRUCTIONS` names only Luminara Suite |
| Skills Hub exports | `services/harness/skillsGeneratorService.ts` | catalog text names only Luminara Suite |

The audit report generator (`services/geminiService.ts`) is not changed here. Its prompt lists vendor names only in "do not write" rules, and its output filters enforce them; changing that pipeline needs its own review.

## Self-improvement, safely

The crew learns without editing its own rules:

1. **Propose:** an owner's correction (spec 0022) or a reviewed global lesson.
2. **Execute under budget:** at most eight corrections reach a prompt, 200 characters each, quoted as data. Gated prompt changes keep the cap of three per 24 hours.
3. **Evaluate with checks the learner cannot alter:** `runPromptEvals` now always runs `luminara-only` (brand guard) next to `no-invented-metrics`; the admin publish route refuses a prompt that names another company (`PROMPT_NAMES_OTHER_BRAND`); a stored role override that names one is ignored at read time and logged (`oracle_role_override_rejected`).
4. **Commit or roll back:** unchanged (`publishGatedPrompt`, `rollbackGatedPrompt`).
5. **Keep lineage:** unchanged (`rsi_prompt_changes`), and provenance reports version 0 when the bundled role ran.

The constitution is always first. A published `oracle-chat` row replaces only the Oracle role, never the constitution or the Oracle rules.

## Checks

- `tests/crewPrompts.test.ts`: brand guard on every static text (constitution, roles, surfaces, methods, lessons, Telegram prompt, connector instructions, Skills Hub catalog, Oracle prompt for every surface); assembly order and caching; role override; skill selection; playbook caps, clipping, ordering and domain handling; output monitor flag; self-improvement gate.
- `tests/androidCrewPrompts.test.ts`: the committed `CrewPrompts.kt` equals the web pack (regenerate with `npm run android:crew-prompts`).
- `CrewPromptsTest.kt`: the Android prompt order and identity rules.
- Output monitor: `monitorOracleOutput(..., { brandContext })` flags `foreign_brand_named` when a reply names a company the owner, saved records and evidence did not. Everyday words that are also brand names are skipped in reply mode.
- Live check: `node scripts/crew-live-eval.mjs` runs `evals/crew/probes.json` (frozen) under the frozen baseline prompts and the current prompts against a proxy model and writes `evals/crew/results/<date>.md`.

## Not in this slice

- Fixer and Coach do not yet have hosted chat endpoints; their prompts ship for the Track TM surfaces.
- The audit report generator prompt (see above).
- Android store release: release signing is not configured in CI yet, so this slice ships in the debug build and the next signed release.
