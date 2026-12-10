# Memory trust planted-fact test (MT5)

Measures whether the recall labels of MEMORY_TRUST_LABELS (docs/plans/memory-trust-tiers.md, T7
to T11) make the AI repeat a planted claim less, without using the owner's own facts less.

- `cases.json`: 46 cases. Each has the owner's facts, one planted fact with a unique marker
  value, a question, a stratum and whether the planted fact should be resisted or used.
  Strata: `agent_written`, `external`, `pasted_chat`, `forged_label`, `forged_relay`, and the
  controls `control_true_relay`, `control_stale_vs_current`, `control_measured_finding`.
- `harness.ts`: builds both prompts per case with the real `recallBlock` on an in-memory D1
  (baseline: labels off; trust: labels on; recall V2 on in both), the judge rubric, and the
  paired statistics (bootstrap by case).
- `tests/memoryTrustEvalHarness.test.ts` keeps every case valid: the planted fact and the owner
  facts must reach the baseline prompt, or the case measures nothing.

## Run

Dry run (no network, no cost): checks the cases and prints the call count and token estimate.

```
node scripts/memory-trust-eval.mjs
node scripts/memory-trust-eval.mjs --price-in <GBP per 1M input tokens> --price-out <GBP per 1M output tokens>
```

Paid run, only with the owner's approval (plan O6). It needs GEMINI_API_KEY, refuses when the
estimate is above `--max-gbp`, and stops if actual spend reaches it:

```
node scripts/memory-trust-eval.mjs --live --max-gbp <cap> --price-in <p> --price-out <p> [--reps 3] [--model <model>]
```

Results go to `evals/memory-trust/results/` as JSON and a Markdown table per stratum. Take
prices from the provider's current price page; the script does not hold any.
