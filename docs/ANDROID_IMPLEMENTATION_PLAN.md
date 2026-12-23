# Luminara Search Oracle Agent - Native Android Implementation Plan

**Date:** 2026-10-26
**Status:** APPROVED for Production & Google Play Console Submission
**Package:** `com.luminarasuite.app`
**Target / Compile / Min SDK:** `targetSdk = 36` · `compileSdk = 37` · `minSdk = 26`

---

## 0. Locked Product & Google Play Policy Decisions

| Decision | Choice | Consequence |
| :--- | :--- | :--- |
| Monetization on Android | **Free companion + BYOK (no in-app purchases)** | Strips Stripe web checkout, Telegram Stars, TON Connect, XDC, and Q402 from the Android binary. Satisfies Google Play Payments & Financial Features policies with zero external payment links. Signed-in Settings reads the Worker entitlement (Guest, Free, or the named plan) and today's hosted checks. No Upgrade control, and no checkout or pricing Intent. |
| Authentication | **One guest read + Firebase Auth + BYOK** | Crawl checks stay open with no account. One plain-English read of that crawl is local, then hosted AI needs Firebase Auth (email through the Worker, then the device SDK; Google through Credential Manager into Firebase Auth). The ID token is the same token the Worker already verifies. Signed-in users receive hosted daily checks (`3/day`) and cloud sync. Plans are managed on luminarasuite.com. No Stripe SDK and no Play Billing. |
| Permissions | **`INTERNET` only** | Ultra-lean manifest. Explicitly strips `com.google.android.gms.permission.AD_ID`, `ACCESS_ADSERVICES_AD_ID`, `ACCESS_ADSERVICES_ATTRIBUTION`, and `BIND_GET_INSTALL_REFERRER_SERVICE` via `tools:node="remove"`. |
| Telemetry / Ad SDKs | **Zero third-party ad or crash SDKs** | No Advertising ID, no Firebase Crashlytics/Analytics device IDs collected on Android v1. |
| Honesty Gates (APS) | **Never invent metrics (`not_measured` / `unknown`)** | Unmeasured SEO/AEO/GEO scores remain `null` in DTOs/Room and render explicit `not_measured` badges in UI. Zero em dashes (`U+2014`) in source or copy. |

---

## 1. Architecture & Toolchain

- **Android CLI**: `$env:USERPROFILE\.android\bin\android-cli.exe` (`v1.0.16261425`) for project initialization, SDK management, and artifact description (`android describe`).
- **Gradle & AGP**: Gradle `9.5.0`, AGP `9.3.2`, JDK 17 toolchain (`org.gradle.toolchains.foojay-resolver-convention`).
- **Kotlin & Static Analysis**: Kotlin `2.3.20`, KSP `2.3.11`, Detekt `2.0.0-alpha.6`, Ktlint `14.2.0`.
- **Jetpack Libraries & Dependency Graph**:
  - Compose BOM `2026.08.00` + Material 3 (`Night Foundry` dark theme) + `lifecycle-viewmodel-compose` `2.10.0`
  - Room `3.0.2` (`androidx.room3:room3-runtime`, exported schema in `app/schemas/`)
  - Explicit constructor injection via `LuminaraApplication` (zero reflection/codegen bloat)
  - Retrofit `3.0.0` + OkHttp `5.5.0` + `kotlinx-serialization-json` `1.11.0`
  - DataStore Preferences `1.2.1` + Android Keystore AES-GCM (`CredentialVault` with volatile snapshot cache)
  - Chrome Custom Tabs (`androidx.browser:browser:1.9.0`) for legal/privacy/support links

---

## 2. Package Structure (`apps/android`)

```text
apps/android/app/src/main/kotlin/com/luminarasuite/app/
  core/
    auth/          # CredentialVault (Android Keystore AES-GCM + DataStore for tokens & BYOK keys)
    database/      # Room 3 LuminaraDatabase, entities (AuditHistoryEntity, FindingEntity), LuminaraDao
    designsystem/  # LuminaraTheme, Night Foundry colors, typography (tabular-nums), HonestBadge components
    model/         # Shared domain & kotlinx.serialization API models + EvaluationEngine (llms.txt/bot matrix)
    network/       # LuminaraApi (Retrofit 3), DefaultLuminaraRepository
  feature/
    audit/         # Instant Audit screen + AuditViewModel (live crawl probe, 5 checks, crawler matrix, gateway verdict, live recheck)
    ask/           # Ask Oracle screen + AskViewModel (BYOK + hosted Groq/Tavily grounding, verdict + one action, AI report flag)
    dashboard/     # Dashboard screen + DashboardViewModel (offline-first Audit History + Findings Action Board)
    settings/      # Settings screen + SettingsViewModel (Email/Password auth, BYOK keys, GDPR export, Account Deletion)
  LuminaraApplication.kt # Application graph (Room 3 + KeystoreVault + OkHttp/Retrofit + Repository)
  MainActivity.kt        # Edge-to-edge activity + 4-tab NavigationBar workbench
```

---

## 3. Quality & Release Gates

Every phase runs the `/loop` verification pipeline:
1. `./gradlew ktlintCheck detekt lintRelease` (zero formatting, static analysis, or Android Lint errors)
2. `./gradlew test` (unit test suite covering crawler evaluation, honesty gates, repository, and ViewModels)
3. `./gradlew assembleDebug assembleDebugAndroidTest` (proves debug + instrumented test graphs compile)
4. `./gradlew assembleRelease bundleRelease` (R8 minification, resource shrinking, and 4096-bit RSA release signing)
5. `apksigner verify` + `jarsigner -verify -strict` on the produced APK and AAB
6. Root Cloudflare Worker & web gates: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`

### Ask reliability checks

An account switch clears screen state, pending screen jobs, paired browser state and quota. A 401 can reuse a newer token only for the account that sent the request. The credential store compares the original ID token inside the same transaction that saves or rejects a renewal. Firebase SDK sessions share a refresh marker, so that marker cannot identify the account.

To exercise the local relay, set `RELAY_BENCHMARK=1` and run `npx vitest run tests/luminaraRelayAndMetering.test.ts -t "isolates simultaneous" --silent=false`. The test sends eight rounds across eight accounts, checks reply ownership and verifies each account's token totals. It uses SQLite and a simulated upstream. The timings exclude model inference and network transit.

Run `npm run android:verify` for release builds. The script checks the APK with Android build-tools and verifies the AAB with the JDK. Both signatures must match the local upload key. This checks local signing only. Play App Signing and the Play track's next version code need separate verification.

Run these checks from the repository root on Windows. Use a dedicated test emulator. Select its name from `android emulator list` and use the serial printed at startup.

```powershell
. ./apps/android/scripts/env.ps1
android emulator list
android emulator start --headless Luminara_Test
$env:ANDROID_SERIAL = "emulator-5554" # Replace with the serial printed above.
./apps/android/gradlew.bat -p apps/android :app:testDebugUnitTest :app:connectedDebugAndroidTest
```

The device test uses a controlled reply. Stop must remove the preview, restore the editable question and leave conversation history unchanged. Unit tests cover duplicate sends, broken streams, JSON fallback and preview updates. The relay should meter observed usage even when an interrupted stream is excluded from opt-in training.

Before release, repeat the following checks against staging with a test account and a fixed set of questions.

- Compare time to first visible text, total latency, error rate and provider-reported tokens per completed answer against the previous build on the same device and network. Record missing usage as unknown. Keep prompts and credentials out of logs.
- Interrupt a reply during search and again during generation. Confirm that retry requires an explicit send and that interrupted text never appears in the next request. Check provider usage separately because work already performed can still be billed.
- Test hosted and bring-your-own-key modes, a failed search and an exhausted quota. Verify source labels, account isolation after sign-out and the absence of fabricated metrics.

## 4. Orbit (Track TM5) notes

- The Orbit UI is behind the `orbit.android` flag on `/api/health`; the app remembers the last clean answer, and a person can choose "Use the classic app" in Settings (stored on the phone).
- Approval requests of kind `budget_override` are not listed in the app. They are decided on the web, where the run asked for them.
- The brand fonts (Instrument Serif and Outfit) are still to be added; the app keeps Playfair Display and Plus Jakarta Sans until then.
- The app holds no tool names. An approval's details may carry `actionType` (`read`, `draft`, `publish`, `spend`, `send` or `delete`). `read` and `draft` approve with one tap; anything else, a missing value or an unrecognised value needs the named button and a confirm. Until the Worker sends the field, every approval needs the confirm.
