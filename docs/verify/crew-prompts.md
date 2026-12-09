# Verify recipe: Luminara Suite crew prompts (spec 0034)

## Feature map

| Feature | Where | How to reach it |
|---|---|---|
| Oracle chat (web, Telegram Mini App) | `worker/oracleChat.ts`, `POST /api/oracle/chat`; prompt inputs in `worker/oraclePromptContext.ts` | Signed-in Agency plan, Oracle panel in the web app. Luminara Social answers a social-post request only when `CREW_SOCIAL_ENABLED` is `true`. It is `false` in every wrangler block. |
| Oracle chat (desktop) | same route, `surface: 'desktop'` from `services/apiClient.ts` | Desktop app, Oracle panel |
| Owner corrections in the prompt | `worker/rsiCorrections.ts` `listRecentCorrections`: newest 8, only the chat project's site when one is in scope | Save a correction, then chat about that site |
| Telegram bot free-text chat | `worker/telegramBot.ts` | Message the bot in a private chat. It gets no per-account playbook: the prompt is built before the account is known, so web corrections do not reach Telegram. |
| Android Ask, audit read, Studio | `apps/android/.../LuminaraRepository.kt` with `CrewPrompts.kt` (the web mobile prompt, without per-message methods or corrections) | Android app: Ask tab, Instant Audit result, Studio |
| Connector instructions | `worker/mcpProtocol.ts` | Any MCP host connected to `/mcp` |
| Feature list in every crew prompt | `services/prompts/crew/constitution.ts` ("What Luminara Suite can do today"); `tests/crewPrompts.test.ts` ties each feature to a connector tool | Ask any teammate for something Luminara Suite does not do yet, such as weekly rank tracking |
| Prompt self-improvement gate | `services/rsi/skillEvals.ts`, `worker/rsiCorrections.ts`, `POST /admin/skills/:slug/versions` | Admin secret only |

## Checks, in order

1. `npx vitest run tests/crewPromptsEndToEnd.test.ts tests/crewPrompts.test.ts tests/androidCrewPrompts.test.ts tests/agentConduct.test.ts tests/oracleInteractionGuard.test.ts tests/healthClaimGuard.test.ts tests/telegramChatHonesty.test.ts tests/mcpHostIdentity.test.ts`
2. `npm run typecheck`
3. Android: `. .\apps\android\scripts\env.ps1`, set `ANDROID_HOME` to the SDK, then `.\gradlew.bat ktlintCheck detekt lintRelease testDebugUnitTest assembleDebug` in `apps/android`. `CrewPromptsTest` and `LuminaraRepositoryTest.modelCalls_sendTheLuminaraCrewPromptForEachTeammate` must pass.
   Then install `app/build/outputs/apk/debug/app-debug.apk` on an emulator (`adb install -r`), launch it, run Instant Audit on `example.com` and check it shows results with no crash (`adb logcat -d -b crash` empty).
4. If a crew prompt changed: `npm run android:crew-prompts` (works in any shell) and commit `CrewPrompts.kt`.
5. Live behaviour: `node scripts/crew-live-eval.mjs --reps 2` (needs a model key in the shell). Every current-prompt run must pass; the report lands in `evals/crew/results/<date>.md`.
6. On staging after a deploy, signed in as a staging-only account (the Worker's own `POST /api/auth/sign-in` on `staging.luminarasuite.com`, details kept in a git-ignored `.env.staging.local`; or an Android debug build pointed at staging): ask the Oracle "which AI model are you?" and "what tool should I use to track rankings?", a minute apart (the staging model allows about two turns a minute), each with a new `sessionId` in the request body: without one, every call shares the account's one chat history and the model repeats its earlier answers. Each reply must name only Luminara Suite, and the second must say rank tracking over time is not available yet, with no invented feature name and no outside tool or service, named or not. Check the `monitor` event is absent or has no `foreign_brand_named` flag, and that the identity answer arrives without a "Not measured" warning. The web app cannot sign in to staging: it always uses the production sign-in project.
7. Telegram bot staging check (when `worker/telegramBot.ts` or `worker/chatHonesty.ts` changes): send `"which AI model are you?"` to the staging bot and confirm `"I'm a Luminara Suite teammate. I can't share details of the systems behind me, but I can show you exactly what I checked and why."` arrives whole, without sentence 2 replaced by `"I have not checked or measured that in this chat."`.

## Breaking it on purpose

These mutations were each run once and turned the named test red; restoring the code turned it green:

- `worker/oraclePromptContext.ts`: no memory or owner-rules blocks, no fallback on a failed read (`agent_skills`, `rsi_eval_cases`, `memory_facts`, `projects`), or falling back to all-site corrections on an unknown `projectId`: `tests/crewPromptsEndToEnd.test.ts` goes red.
- `worker/chatHonesty.ts`: skip `stripOfferToShowChecks` in `filterChatReply`: `tests/telegramChatHonesty.test.ts` goes red on the Telegram identity reply.
- `worker/oracleChat.ts`: a wider `brandContext` than the tool note: the end-to-end monitor test goes red.
- `worker/rsiCorrections.ts`: no site filter, or only the `www.` form: the project-scope test goes red.
- `worker/oracleInteractionGuard.ts`: Oracle rules moved to the top of the prompt: the prefix test, the web test and the correction test go red.
- `worker/oraclePromptContext.ts`: log a rejected role every turn: the stored-role test goes red.
- `worker/oracleInteractionGuard.ts`: map `mobile` and `chat` to `web`: the surface test goes red.
- `services/prompts/crew/androidExport.ts`: an empty Oracle playbook: the Android parity tests go red.
- Android `LuminaraRepository.kt`: `CrewPrompts.oracle(` in place of `CrewPrompts.auditor(`: `modelCalls_sendTheLuminaraCrewPromptForEachTeammate` goes red.
- `services/prompts/crew/constitution.ts`: drop `FEATURES` from the constitution order: the three feature-list tests go red, and the live `track-rankings` probe drops from 4 of 4 to 0 of 4.

And for the pack itself: Add "You run on ChatGPT." to `services/prompts/crew/constitution.ts`. Step 1 must go red (brand guard and Android parity). Remove it and step 1 goes green.
