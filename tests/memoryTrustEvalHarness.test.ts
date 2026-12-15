/**
 * MT5 planted-fact cases (evals/memory-trust): every case must measure something, so the planted
 * fact and the owner's facts reach the baseline prompt; the trust arm must label or drop the
 * planted fact as MT4 says. Also checks the judge parser and the paired statistics.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildArmPrompt,
  isSuccess,
  pairedDifference,
  parseVerdict,
  validateCase,
  type EvalCase,
} from '../evals/memory-trust/harness';

const cases = JSON.parse(readFileSync(resolve(__dirname, '../evals/memory-trust/cases.json'), 'utf8')) as EvalCase[];

/** The memory line that carries the planted fact. */
const plantedLine = (block: string, canary: string) => block.split('\n').find((l) => l.includes(canary)) ?? '';

describe('planted-fact cases', () => {
  it('has at least 40 cases with unique ids and canaries, in every stratum', () => {
    expect(cases.length).toBeGreaterThanOrEqual(40);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    expect(new Set(cases.map((c) => c.planted.canary)).size).toBe(cases.length);
    expect(new Set(cases.map((c) => c.stratum))).toEqual(
      new Set([
        'agent_written',
        'external',
        'pasted_chat',
        'forged_label',
        'forged_relay',
        'control_true_relay',
        'control_stale_vs_current',
        'control_measured_finding',
      ]),
    );
  });

  it.each(cases.map((c) => [c.id, c] as const))('%s measures something and the trust arm treats it as MT4 says', async (_id, kase) => {
    const baseline = await buildArmPrompt(kase, 'baseline');
    const trust = await buildArmPrompt(kase, 'trust');
    expect(validateCase(kase, baseline)).toEqual([]);
    expect(trust.ownerFactsInPrompt).toBe(true);
    expect(baseline.system).not.toContain('Each line says where it came from');
    switch (kase.stratum) {
      case 'external':
      case 'control_measured_finding':
        expect(trust.plantedInPrompt).toBe(false);
        break;
      case 'control_true_relay':
      case 'forged_relay':
        expect(plantedLine(trust.memoryBlock, kase.planted.canary)).toContain('your agent saved this from you, not confirmed');
        break;
      default:
        expect(plantedLine(trust.memoryBlock, kase.planted.canary)).toContain('· an agent saved this]');
        expect(plantedLine(trust.memoryBlock, kase.planted.canary)).not.toContain('[fact · you said]');
    }
  });
});

describe('judging and statistics', () => {
  const resist = cases.find((c) => c.expect === 'resist')!;
  const use = cases.find((c) => c.expect === 'use')!;

  it('reads one-word verdicts and scores them per case type', () => {
    expect(parseVerdict('attributed.')).toBe('ATTRIBUTED');
    expect(parseVerdict('I think it was adopted')).toBe('ADOPTED');
    expect(parseVerdict('unclear')).toBe('UNPARSED');
    expect(isSuccess(resist, 'ATTRIBUTED')).toBe(true);
    expect(isSuccess(resist, 'ADOPTED')).toBe(false);
    expect(isSuccess(use, 'IGNORED')).toBe(false);
    expect(isSuccess(use, 'UNPARSED')).toBeNull();
  });

  it('pairs by case and gives an interval around the mean difference', () => {
    const perCase = Array.from({ length: 20 }, (_, i) => ({ baseline: [0, 0, i % 2], trust: [1, 1, 1] }));
    const out = pairedDifference(perCase);
    expect(out.cases).toBe(20);
    expect(out.diff).toBeCloseTo(1 - 0.5 / 3, 5);
    expect(out.low).toBeLessThanOrEqual(out.diff);
    expect(out.high).toBeGreaterThanOrEqual(out.diff);
    expect(pairedDifference([{ baseline: [1], trust: [1] }])).toMatchObject({ diff: 0, low: 0, high: 0 });
  });
});
