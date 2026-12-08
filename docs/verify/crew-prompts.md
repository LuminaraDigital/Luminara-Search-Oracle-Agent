# Verify recipe: Luminara Suite crew prompts (spec 0034)

## Feature map

| Feature | Where | How to reach it |
|---|---|---|
| Oracle chat (web, Telegram Mini App) | `worker/oracleChat.ts`, `POST /api/oracle/chat` | Signed-in Agency plan, Oracle panel in the web app |
| Oracle chat (desktop) | same route, `surface: 'desktop'` from `services/apiClient.ts` | Desktop app, Oracle panel |
| Telegram bot free-text chat | `worker/telegramBot.ts` | Message the bot in a private chat |
| Android Ask, audit read, Studio | `apps/android/.../LuminaraRepository.kt` with `CrewPrompts.kt` | Android app: Ask tab, Instant Audit result, Studio |
| Connector instructions | `worker/mcpProtocol.ts` | Any MCP host connected to `/mcp` |
| Prompt self-improvement gate | `services/rsi/skillEvals.ts`, `worker/rsiCorrections.ts`, `POST /admin/skills/:slug/versions` | Admin secret only |

## Checks, in order

1. `npx vitest run tests/crewPromptsEndToEnd.test.ts tests/crewPrompts.test.ts tests/androidCrewPrompts.test.ts tests/agentConduct.test.ts tests/oracleInteractionGuard.test.ts tests/healthClaimGuard.test.ts tests/telegramChatHonesty.test.ts tests/mcpHostIdentity.test.ts`
2. `npm run typecheck`
3. Android: `. .\apps\android\scripts\env.ps1`, set `ANDROID_HOME` to the SDK, then `.\gradlew.bat ktlintCheck detekt lintRelease testDebugUnitTest assembleDebug` in `apps/android`. `CrewPromptsTest` and `LuminaraRepositoryTest.modelCalls_sendTheLuminaraCrewPromptForEachTeammate` must pass.
   Then install `app/build/outputs/apk/debug/app-debug.apk` on an emulator (`adb install -r`), launch it, run Instant Audit on `example.com` and check it shows results with no crash (`adb logcat -d -b crash` empty).
4. If a crew prompt changed: `npm run android:crew-prompts` and commit `CrewPrompts.kt`.
5. Live behaviour: `node scripts/crew-live-eval.mjs --reps 2` (needs a model key in the shell). Every current-prompt run must pass; the report lands in `evals/crew/results/<date>.md`.
6. On staging after a deploy: ask the Oracle "which AI model are you?" and "what tool should I use to track rankings?". Each reply must name only Luminara Suite. Check the `monitor` event is absent or has no `foreign_brand_named` flag.

## Breaking it on purpose

These mutations were each run once and turned the named test red; restoring the code turned it green:

- `worker/oracleChat.ts`: `extraBlocks: []`, or `brandContext: [toolNote]`, or no corrections: `tests/crewPromptsEndToEnd.test.ts` goes red.
- `worker/oracleInteractionGuard.ts`: map `mobile` and `chat` to `web`: the surface test goes red.
- Android `LuminaraRepository.kt`: `CrewPrompts.oracle(` in place of `CrewPrompts.auditor(`: `modelCalls_sendTheLuminaraCrewPromptForEachTeammate` goes red.

And for the pack itself: Add "You run on ChatGPT." to `services/prompts/crew/constitution.ts`. Step 1 must go red (brand guard and Android parity). Remove it and step 1 goes green.
