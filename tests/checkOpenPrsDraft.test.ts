import { describe, expect, it } from 'vitest';
import { evaluateOpenPrs, parseArgs } from '../scripts/check-open-prs-draft.mjs';

function makePrs(count: number, nonDraftNumbers: number[] = []) {
  const nonDraft = new Set(nonDraftNumbers);
  return Array.from({ length: count }, (_, idx) => {
    const number = 500 - idx;
    return {
      number,
      isDraft: !nonDraft.has(number),
      title: `PR #${number}`,
      baseRefName: 'staging',
      headRefName: `branch-${number}`,
    };
  });
}

describe('check-open-prs-draft', () => {
  it('passes when all 74 open PRs are drafts', () => {
    const verdict = evaluateOpenPrs(makePrs(74), { limit: 500 });
    expect(verdict.ok).toBe(true);
    expect(verdict.totalOpen).toBe(74);
    expect(verdict.nonDraft).toEqual([]);
    expect(verdict.truncated).toBe(false);
  });

  it('catches non-draft PRs sitting past index 30 (where default gh pr list stops)', () => {
    // 500 - 40..69 includes older PRs beyond the default 30-PR page.
    const prs = makePrs(74, [450, 440, 435, 428]);
    const verdict = evaluateOpenPrs(prs, { limit: 500 });
    expect(verdict.ok).toBe(false);
    expect(verdict.nonDraft.map((p: { number: number }) => p.number)).toEqual([450, 440, 435, 428]);
  });

  it('allows only the explicitly permitted release PR(s)', () => {
    const prs = makePrs(10, [496, 495]);
    const stillBad = evaluateOpenPrs(prs, { allowedPrs: [496], limit: 500 });
    expect(stillBad.ok).toBe(false);
    expect(stillBad.nonDraft.map((p: { number: number }) => p.number)).toEqual([495]);

    const ok = evaluateOpenPrs(makePrs(10, [496]), { allowedPrs: [496], limit: 500 });
    expect(ok.ok).toBe(true);
    expect(ok.nonDraft).toEqual([]);
  });

  it('fails closed when the PR list hits the query limit (truncated)', () => {
    const verdict = evaluateOpenPrs(makePrs(30), { limit: 30 });
    expect(verdict.ok).toBe(false);
    expect(verdict.truncated).toBe(true);
    expect(verdict.reason).toContain('limit');
  });

  it('parses repeatable --allow-pr and --limit flags and rejects invalid args', () => {
    expect(parseArgs(['--allow-pr', '486', '--allow-pr', '495', '--limit', '1000'])).toEqual({
      allowedPrs: [486, 495],
      limit: 1000,
    });
    expect(() => parseArgs(['--allow-pr', 'abc'])).toThrow(/Invalid --allow-pr/);
    expect(() => parseArgs(['--limit', '0'])).toThrow(/Invalid --limit/);
    expect(() => parseArgs(['--unknown'])).toThrow(/Unknown or incomplete/);
  });
});
