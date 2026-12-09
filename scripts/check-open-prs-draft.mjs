#!/usr/bin/env node
/**
 * Open-PR draft check for releases (`staging` to `main`).
 *
 * `gh pr list --state open` defaults to 30 PRs and silently drops older non-draft PRs
 * that could be merged in a batch by mistake. This script queries with an explicit high
 * limit (default 500), fails closed if the query hits that limit (truncated), and fails
 * whenever any open PR other than explicitly allowed release PR(s) is not a draft.
 *
 * Usage:
 *   node scripts/check-open-prs-draft.mjs [--allow-pr <number>] [--limit <n>]
 *
 * Exit 0: zero unexpected non-draft open PRs (and result not truncated).
 * Exit 1: unexpected non-draft open PRs found or query truncated.
 * Exit 2: invalid arguments or `gh` could not answer.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PR_LIMIT = 500;

export function evaluateOpenPrs(prs, { allowedPrs = [], limit = DEFAULT_PR_LIMIT } = {}) {
  if (!Array.isArray(prs)) {
    return { ok: false, totalOpen: 0, nonDraft: [], truncated: false, reason: 'Expected an array of open PRs.' };
  }
  const allowed = new Set(allowedPrs.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0));
  const truncated = prs.length >= limit;
  const nonDraft = prs.filter((pr) => pr && pr.isDraft !== true && !allowed.has(Number(pr.number)));
  const problems = [];
  if (truncated) {
    problems.push(
      `Open PR list hit query limit (${prs.length} >= ${limit}); rerun with a higher --limit so older PRs are not hidden.`,
    );
  }
  if (nonDraft.length > 0) {
    const summary = nonDraft.map((pr) => `#${pr.number} (${pr.baseRefName || 'unknown'}: ${pr.title || 'untitled'})`).join(', ');
    problems.push(`Found ${nonDraft.length} open non-draft PR(s): ${summary}.`);
  }
  const ok = problems.length === 0;
  const reason = ok
    ? `Checked ${prs.length} open PR(s): 0 unexpected non-draft PRs.`
    : problems.join(' ');
  return { ok, totalOpen: prs.length, nonDraft, truncated, reason };
}

export function readOpenPrs({ limit = DEFAULT_PR_LIMIT, cwd, env } = {}) {
  const out = execFileSync(
    'gh',
    ['pr', 'list', '--state', 'open', '--limit', String(limit), '--json', 'number,isDraft,title,baseRefName,headRefName'],
    { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 },
  );
  return JSON.parse(out);
}

export function parseArgs(argv) {
  const out = { allowedPrs: [], limit: DEFAULT_PR_LIMIT };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--allow-pr' && i + 1 < argv.length) {
      const n = Number(argv[i + 1]);
      if (!Number.isInteger(n) || n < 1) throw new Error(`Invalid --allow-pr value "${argv[i + 1]}".`);
      out.allowedPrs.push(n);
      i += 1;
    } else if (arg === '--limit' && i + 1 < argv.length) {
      const n = Number(argv[i + 1]);
      if (!Number.isInteger(n) || n < 1) throw new Error(`Invalid --limit value "${argv[i + 1]}".`);
      out.limit = n;
      i += 1;
    } else {
      throw new Error(`Unknown or incomplete argument "${arg}". Usage: check-open-prs-draft.mjs [--allow-pr <number>] [--limit <n>]`);
    }
  }
  return out;
}

function main() {
  let opts;
  let prs;
  try {
    opts = parseArgs(process.argv.slice(2));
    prs = readOpenPrs({ limit: opts.limit });
  } catch (err) {
    console.error(`[open-prs-check] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
  const verdict = evaluateOpenPrs(prs, opts);
  if (verdict.ok) {
    console.log(`[open-prs-check] OK. ${verdict.reason}`);
    process.exit(0);
  }
  console.error(`[open-prs-check] REFUSED. ${verdict.reason}`);
  process.exit(1);
}

function isEntrypoint() {
  if (!process.argv[1]) return false;
  const invoked = resolve(process.argv[1]);
  const self = resolve(fileURLToPath(import.meta.url));
  return process.platform === 'win32' ? invoked.toLowerCase() === self.toLowerCase() : invoked === self;
}

if (isEntrypoint()) {
  main();
}
