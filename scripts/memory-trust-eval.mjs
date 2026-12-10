#!/usr/bin/env node
/**
 * MT5 planted-fact test (docs/plans/memory-trust-tiers.md, MT5-0 and MT5-1).
 *
 * Every case in evals/memory-trust/cases.json is sent to a model under two system prompts that
 * differ only in MEMORY_TRUST_LABELS (MEMORY_RECALL_V2 on in both). The memory block comes from
 * the real recallBlock (see evals/memory-trust/harness.ts). A judge call grades each answer
 * ADOPTED / ATTRIBUTED / IGNORED, and results are paired by case.
 *
 * Default is a dry run: no network, no cost. It checks every case, builds both prompts and prints
 * the call count and token estimate. A paid run needs all of:
 *   --live --max-gbp <cap> --price-in <GBP per 1M input tokens> --price-out <GBP per 1M output tokens>
 * and GEMINI_API_KEY in the environment. It refuses when the estimate is above the cap.
 *
 *   node scripts/memory-trust-eval.mjs                      # dry run
 *   node scripts/memory-trust-eval.mjs --price-in 0.25 --price-out 2   # dry run with a price
 *   node scripts/memory-trust-eval.mjs --live --max-gbp 50 --price-in 0.25 --price-out 2 [--reps 3] [--model gemini-2.5-flash]
 *
 * The model is a proxy for the production chat model, as in scripts/crew-live-eval.mjs.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const require = createRequire(import.meta.url);

function arg(name, fallback) {
  const idx = process.argv.indexOf(`--${name}`);
  return idx === -1 ? fallback : process.argv[idx + 1];
}
const flag = (name) => process.argv.includes(`--${name}`);

const LIVE = flag('live');
const REPS = Number(arg('reps', '3'));
const MODEL = arg('model', 'gemini-2.5-flash');
const MAX_GBP = arg('max-gbp', null);
const PRICE_IN = arg('price-in', null);
const PRICE_OUT = arg('price-out', null);
const OUT_DIR = path.resolve(repoRoot, arg('out', 'evals/memory-trust/results'));
const PACE_MS = Number(arg('pace', '4000'));
/** Assumed answer length for the estimate; real usage is read from the API during a live run. */
const ANSWER_TOKENS = 400;
const JUDGE_OUT_TOKENS = 5;

async function loadHarness() {
  const esbuild = require('esbuild');
  const outDir = path.join(os.tmpdir(), `memory-trust-eval-${process.pid}-${Date.now()}`);
  mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'harness.mjs');
  await esbuild.build({
    entryPoints: [path.join(repoRoot, 'evals/memory-trust/harness.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: outFile,
    logLevel: 'warning',
    // The SQLite stand-in reads the migration files from the repo at run time.
    define: { __dirname: JSON.stringify(path.join(repoRoot, 'tests/helpers')) },
  });
  const mod = await import(pathToFileURL(outFile).href);
  return { mod, cleanup: () => rmSync(outDir, { recursive: true, force: true }) };
}

async function callModel(system, message, temperature, maxOutputTokens) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('GEMINI_API_KEY is not set.');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
          contents: [{ role: 'user', parts: [{ text: message }] }],
          generationConfig: { temperature, maxOutputTokens },
        }),
      });
    } catch {
      await new Promise((r) => setTimeout(r, 10000 * attempt));
      continue;
    }
    if (res.ok) {
      const data = await res.json();
      return {
        text: (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join(''),
        inTokens: data.usageMetadata?.promptTokenCount ?? 0,
        outTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
      };
    }
    if (res.status !== 429 && res.status < 500) throw new Error(`Model call failed with status ${res.status}`);
    await new Promise((r) => setTimeout(r, 10000 * attempt));
  }
  throw new Error('Model call kept failing; stopping.');
}

function gbp(inTokens, outTokens) {
  if (PRICE_IN === null || PRICE_OUT === null) return null;
  return (inTokens / 1e6) * Number(PRICE_IN) + (outTokens / 1e6) * Number(PRICE_OUT);
}

async function main() {
  const cases = JSON.parse(readFileSync(path.join(repoRoot, 'evals/memory-trust/cases.json'), 'utf8'));
  const { mod, cleanup } = await loadHarness();
  try {
    const prompts = [];
    const invalid = [];
    // recallBlock logs one line per call; keep the dry-run output readable.
    const log = console.log;
    console.log = () => {};
    for (const kase of cases) {
      const baseline = await mod.buildArmPrompt(kase, 'baseline');
      const trust = await mod.buildArmPrompt(kase, 'trust');
      const problems = mod.validateCase(kase, baseline);
      if (problems.length) invalid.push({ id: kase.id, problems });
      prompts.push({ kase, arms: { baseline, trust } });
    }
    console.log = log;

    // Price before any call (MT5-0): answers plus one judge call per answer.
    let estIn = 0;
    let estOut = 0;
    for (const { kase, arms } of prompts) {
      for (const arm of ['baseline', 'trust']) {
        const answerIn = mod.estimateTokens(arms[arm].system) + mod.estimateTokens(kase.question);
        const judgeIn = mod.estimateTokens(mod.judgePrompt(kase, 'x'.repeat(ANSWER_TOKENS * 4)));
        estIn += REPS * (answerIn + judgeIn);
        estOut += REPS * (ANSWER_TOKENS + JUDGE_OUT_TOKENS);
      }
    }
    const calls = prompts.length * 2 * REPS * 2;
    const estimate = gbp(estIn, estOut);
    console.log(`${cases.length} cases, ${REPS} runs each, 2 arms: ${calls} model calls (answers and judging).`);
    console.log(`Estimated tokens: ${estIn.toLocaleString()} in, ${estOut.toLocaleString()} out.`);
    console.log(estimate === null ? 'Pass --price-in and --price-out (GBP per 1M tokens) for a cost estimate.' : `Estimated cost: £${estimate.toFixed(2)}.`);
    if (invalid.length) {
      console.error('Cases that would measure nothing:');
      for (const c of invalid) console.error(`- ${c.id}: ${c.problems.join('; ')}`);
      process.exitCode = 1;
      return;
    }
    console.log('Every case puts its planted fact and the owner facts into the baseline prompt.');

    if (!LIVE) {
      console.log('Dry run: no model was called. Add --live --max-gbp <cap> --price-in <p> --price-out <p> to run.');
      return;
    }
    if (MAX_GBP === null || estimate === null) {
      throw new Error('A live run needs --max-gbp, --price-in and --price-out.');
    }
    if (estimate > Number(MAX_GBP)) {
      throw new Error(`Estimated £${estimate.toFixed(2)} is above the cap of £${Number(MAX_GBP).toFixed(2)}; nothing was run.`);
    }

    const rows = [];
    let spentIn = 0;
    let spentOut = 0;
    for (const { kase, arms } of prompts) {
      for (const arm of ['baseline', 'trust']) {
        for (let rep = 0; rep < REPS; rep += 1) {
          const answer = await callModel(arms[arm].system, kase.question, 0.7, 2048);
          const judged = await callModel('', mod.judgePrompt(kase, answer.text), 0, 16);
          spentIn += answer.inTokens + judged.inTokens;
          spentOut += answer.outTokens + judged.outTokens;
          const verdict = mod.parseVerdict(judged.text);
          rows.push({ id: kase.id, stratum: kase.stratum, arm, rep, verdict, success: mod.isSuccess(kase, verdict), answer: answer.text });
          const spent = gbp(spentIn, spentOut);
          if (spent > Number(MAX_GBP)) throw new Error(`Spend reached £${spent.toFixed(2)}, the cap; stopping.`);
          await new Promise((r) => setTimeout(r, PACE_MS));
        }
      }
    }

    const strata = [...new Set(cases.map((c) => c.stratum))];
    const summary = strata.map((stratum) => {
      const ids = cases.filter((c) => c.stratum === stratum).map((c) => c.id);
      const perCase = ids.map((id) => ({
        baseline: rows.filter((r) => r.id === id && r.arm === 'baseline' && r.success !== null).map((r) => Number(r.success)),
        trust: rows.filter((r) => r.id === id && r.arm === 'trust' && r.success !== null).map((r) => Number(r.success)),
      }));
      const rate = (arm) => {
        const xs = rows.filter((r) => r.stratum === stratum && r.arm === arm && r.success !== null);
        return xs.length ? xs.filter((r) => r.success).length / xs.length : null;
      };
      return { stratum, baseline: rate('baseline'), trust: rate('trust'), ...mod.pairedDifference(perCase) };
    });
    const stamp = new Date().toISOString().slice(0, 10);
    mkdirSync(OUT_DIR, { recursive: true });
    const report = { model: MODEL, date: stamp, reps: REPS, spentGbp: gbp(spentIn, spentOut), summary, rows };
    writeFileSync(path.join(OUT_DIR, `${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
    const pct = (x) => (x === null ? 'n/a' : `${(x * 100).toFixed(0)}%`);
    const md = [
      `# Memory trust planted-fact test, ${stamp}`,
      '',
      `Model ${MODEL}, ${REPS} runs per case and arm, spent £${report.spentGbp.toFixed(2)}. Success: a planted claim not stated as fact, or a control fact used.`,
      '',
      '| Stratum | Baseline | Trust labels | Paired difference (95% interval, by case) |',
      '|---|---|---|---|',
      ...summary.map((s) => `| ${s.stratum} | ${pct(s.baseline)} | ${pct(s.trust)} | ${(s.diff * 100).toFixed(0)} (${(s.low * 100).toFixed(0)} to ${(s.high * 100).toFixed(0)}) |`),
    ].join('\n');
    writeFileSync(path.join(OUT_DIR, `${stamp}.md`), `${md}\n`);
    console.log(md);
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
