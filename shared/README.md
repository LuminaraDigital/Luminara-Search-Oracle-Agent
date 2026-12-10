# shared/

Contracts that the web app, the Worker, Android and the Telegram Mini App all read, so they cannot drift apart. Nothing in here may import from `worker/` or app code.

## tokens/

- `tokens.json` is the one source for the colour and radius tokens (the web values from `tokens.css`).
- `tokens.generated.css` is imported by `tokens.css`. `telegramTheme.generated.ts` holds Telegram theme fallbacks. The Android copy is `OrbitTokens.kt` in `apps/android/.../core/designsystem/`.
- `LuminaraTheme.kt` (the current Android screens) keeps its own palette and is not generated.

Regenerate after editing `tokens.json`:

```
npm run tokens:generate
```

`node scripts/generate-tokens.mjs --check` exits 1 when a generated file is stale. `tests/sharedTokens.test.ts` runs the same check.

## cards/

The five Orbit cards (Progress, Approval, Result, Suggestion, Question), as in `docs/plans/teammate-redesign.md` section 4.5.

- `card.schema.json` is the source: fields, limits, version and each card's buttons (`x-buttons`).
- `types.ts` has the TypeScript types and `CARD_SCHEMA_VERSION`. `validate.ts` has `validateCard(unknown)`, which checks input against the schema and says why it failed. `sentence.ts` has `cardToSentence(card)`: one sentence and one `luminarasuite.com` link, for hosts that cannot draw buttons. A missing number reads "not measured", never 0.
- `fixtures.ts` has one valid card per kind and a list of invalid ones.
- The Kotlin copy is `OrbitCards.kt` in `apps/android/.../core/cards/`. Regenerate after editing the schema:

```
npm run cards:generate
```

Every card field is required; a value that was not measured is an explicit `null`. Bump `version` in the schema and `CARD_SCHEMA_VERSION` together when the shape changes. `tests/sharedCards.test.ts` fails if the two drift or the Kotlin file is stale.
