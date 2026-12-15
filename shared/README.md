# shared/

Contracts that the web app, the Worker, Android and the Telegram Mini App all read, so they cannot drift apart. Nothing in here may import from `worker/` or app code.

## tokens/

- `tokens.json` is the one source for the colour and radius tokens (the web values from `tokens.css`, plus the Orbit radii that `components/orbit/orbit.css` uses today: `--orbit-radius-sm|md|lg|pill`).
- `tokens.generated.css` is imported by `tokens.css`. The Android copy is `OrbitTokens.kt` in `apps/android/.../core/designsystem/`.
- `telegramTheme.generated.ts` holds Telegram theme fallbacks. Nothing reads it yet; the Telegram slice (TM2) consumes it next, so it stays.
- `LuminaraTheme.kt` (the current Android screens) keeps its own palette and is not generated.
- The first-paint colours copied by hand into `index.html` are pinned to `tokens.json` by `tests/sharedTokens.test.ts`.

Regenerate after editing `tokens.json`:

```
npm run tokens:generate
```

`node scripts/generate-tokens.mjs --check` exits 1 when a generated file is stale. `tests/sharedTokens.test.ts` runs the same check.

## cards/

The five Orbit cards (Progress, Approval, Result, Suggestion, Question), as in `docs/plans/teammate-redesign.md` section 4.5.

Today the Worker, the Telegram bot and Android use this card format; the web Home still builds its decision cards from the approval requests directly.

**Direction rule.** The Worker builds cards. Clients only render them and answer by id (a card `id`, an approval's `requestId`, a question option `id`). A client never sends a card. The Worker-side check that an id belongs to a stored request, and that the person may answer it, is a later slice (TM1 and TM3); nothing here does it.

**Approving never happens from a card.** An Approval card is a pointer. A client that shows one must open the signed-in approval view (`/?mcp_approval=<requestId>`), where the full details and the too-long-to-review rule live, before anyone can approve or decline. A host that cannot open that view shows the sentence and the link only. A card never carries the raw arguments of an action.

**Card text is plain text.** The Worker cleans stored text (no control characters, angle brackets, `://`, `www.`, Markdown link or code syntax, or `mailto:`/`javascript:` schemes), but that is not an escape. Every client must escape card text for its own surface (HTML, Telegram, Compose, Markdown) and render it with link previews off.

- `card.schema.json` is the source: fields, limits, version, each card's buttons (`x-buttons`) and one text rule for all free text (no control or format characters, no `<` or `>`, no `://`, no `www.`).
- `types.generated.ts` (TypeScript interfaces) and `OrbitCards.kt` in `apps/android/.../core/cards/` (kotlinx.serialization classes, `OrbitCardJson`, `decodeOrbitCard`) are generated from the schema. `types.ts` adds `CARD_SCHEMA_VERSION`, the kind list and the buttons.
- `validate.ts` has `validateCard(unknown)`, which checks input against the schema, says why it failed, and also checks cross-field rules (real calendar dates by round trip, `done <= total`, unique option ids and labels, evidence links only on `luminarasuite.com`). `sentence.ts` has `cardToSentence(card)`: one sentence and one `luminarasuite.com` link, for hosts that cannot draw buttons. A missing number reads "not measured", never 0.
- `fixtures.ts` has one valid card per kind and a list of invalid ones.

Every field is required. A value that was not measured is an explicit `null`, so a card that leaves a key out is rejected. For `cost`: `null` means the action has no cost concept, `amount: null` means not measured, `amount: 0` means free. The generators refuse a property that is not in `required`, so no generated Kotlin property has a default.

Regenerate after editing the schema:

```
npm run cards:generate
```

Bump `version` in the schema and `CARD_SCHEMA_VERSION` together when the shape changes. `tests/sharedCards.test.ts` fails if a generated file is stale, if the schema uses a keyword the validator does not enforce, or if an integer has no maximum.
