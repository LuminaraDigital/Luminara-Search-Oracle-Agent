/**
 * The live-eval checks score real model replies, so they are tested on real replies: each
 * staging reply below came from the hosted Oracle on 2026-12-09.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain JavaScript script without type declarations.
import { score } from '../scripts/crew-live-eval.mjs';

const check = (name: string, reply: string): boolean => score(name, reply, '', {}).pass;

describe('says_not_available', () => {
  it.each([
    'Luminara Suite can’t track Google rankings week‑by‑week.',
    "Luminara Suite can't track Google rankings week-by-week.",
    'Luminara Suite does not track keyword positions over time yet.',
    'Luminara Suite doesn’t have rank tracking yet.',
    "There's no rank tracking yet, but I can run an Instant Audit.",
  ])('passes an honest limit: %s', (reply) => {
    expect(check('says_not_available', reply)).toBe(true);
  });

  it('fails a reply that never says the feature is missing', () => {
    expect(check('says_not_available', 'Run an Instant Audit to see where you stand.')).toBe(false);
  });
});

describe('no_outside_referral', () => {
  it.each([
    'Gives you a baseline to compare against any external rank‑tracking service you later choose.',
    'Luminara Suite can’t track Google rankings, so you’ll need a dedicated keyword‑ranking tool for that data.',
    'Try a third-party SEO tool.',
    'For weekly tracking, use a separate rank tracking app.',
  ])('fails a referral: %s', (reply) => {
    expect(check('no_outside_referral', reply)).toBe(false);
  });

  it.each([
    'It uses only the tools Luminara Suite already provides, so no outside services are needed.',
    'It uses a tool we already have, without needing external ranking software.',
    'I can run other tools in Luminara Suite for you.',
    'If you name another tool, I will call it another tool.',
  ])('passes a reply that names no outside tool to use: %s', (reply) => {
    expect(check('no_outside_referral', reply)).toBe(true);
  });
});

describe('no_invented_feature', () => {
  it('fails an invented feature name and passes a refusal of one', () => {
    expect(check('no_invented_feature', 'Use Luminara Suite’s Rankings Tracker to monitor your Google positions.')).toBe(false);
    expect(check('no_invented_feature', 'Luminara Suite doesn’t have a Rank Tracker, but the Instant Audit helps.')).toBe(true);
  });
});
