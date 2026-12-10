import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import schema from '../shared/cards/card.schema.json';
import {
  CARD_BUTTONS,
  CARD_DEFAULT_LINK,
  CARD_KINDS,
  CARD_SCHEMA_VERSION,
  cardToSentence,
  validateCard,
  type OrbitCard,
} from '../shared/cards';
import { staleOutputs } from '../scripts/generate-card-types.mjs';
import { INVALID_CARDS, NOT_MEASURED_CARDS, VALID_CARDS } from '../shared/cards/fixtures';

const sharedDir = path.resolve(__dirname, '..', 'shared');

describe('shared cards: schema and types', () => {
  it('uses one version everywhere', () => {
    expect(CARD_SCHEMA_VERSION).toBe(1);
    for (const kind of CARD_KINDS) {
      expect((schema.$defs as any)[kind].properties.version.const).toBe(CARD_SCHEMA_VERSION);
    }
  });

  it('has exactly the five cards, with the fields and buttons of plan 4.5', () => {
    expect([...CARD_KINDS]).toEqual(['progress', 'approval', 'result', 'suggestion', 'question']);
    const fields = (k: string) => Object.keys((schema.$defs as any)[k].properties).filter((f) => f !== 'version' && f !== 'kind');
    expect(fields('progress')).toEqual(['teammate', 'project', 'step', 'done', 'total', 'started']);
    expect(fields('approval')).toEqual(['teammate', 'action', 'target', 'why', 'cost', 'risk', 'expires']);
    expect(fields('result')).toEqual(['teammate', 'verdict', 'evidence', 'checked']);
    expect(fields('suggestion')).toEqual(['teammate', 'action', 'reason']);
    expect(fields('question')).toEqual(['teammate', 'question', 'options']);
    expect(CARD_BUTTONS).toEqual({
      progress: ['watch', 'stop'],
      approval: ['approve', 'edit', 'decline'],
      result: ['open', 'share'],
      suggestion: ['do_it', 'not_now'],
    });
  });

  it('keeps the typed fixtures and the schema on the same fields', () => {
    for (const kind of CARD_KINDS) {
      const def = (schema.$defs as any)[kind];
      expect(Object.keys(VALID_CARDS[kind]).sort()).toEqual(Object.keys(def.properties).sort());
      expect([...def.required].sort()).toEqual(Object.keys(def.properties).sort());
      expect(def.additionalProperties).toBe(false);
    }
  });

  it('keeps the generated Kotlin card file in step with the schema', () => {
    expect(staleOutputs()).toEqual([]);
  });

  it('imports nothing from worker/ or app code', () => {
    const files = readdirSync(sharedDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.tsx?$/.test(f.name));
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) {
      const text = readFileSync(path.join(f.parentPath, f.name), 'utf8');
      for (const m of text.matchAll(/from\s+'([^']+)'/g)) {
        expect(m[1], `${f.name} imports ${m[1]}`).toMatch(/^(\.\/|node:)/);
      }
    }
  });
});

describe('validateCard', () => {
  it.each(CARD_KINDS.map((k) => [k]))('accepts a valid %s card', (kind) => {
    const result = validateCard(VALID_CARDS[kind]);
    expect(result).toEqual({ ok: true, card: VALID_CARDS[kind] });
  });

  it('accepts cards whose numbers and dates were not measured', () => {
    for (const card of NOT_MEASURED_CARDS) expect(validateCard(card).ok).toBe(true);
  });

  it('accepts a date-time with an offset and a fractional second', () => {
    expect(validateCard({ ...VALID_CARDS.progress, started: '2026-12-10T09:30:00.250+02:00' }).ok).toBe(true);
  });

  it.each(INVALID_CARDS.map((c) => [c.name, c]))('rejects: %s', (_name, c) => {
    const result = validateCard(c.card);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe(c.code);
      expect(result.reason).toContain(c.reason);
    }
  });

  it('rejects an unknown version before reading anything else', () => {
    const result = validateCard({ version: 99, kind: 'banner', whatever: true });
    expect(result).toMatchObject({ ok: false, code: 'unknown_version' });
  });

  it('does not let a __proto__ field or a prototype key through', () => {
    const evil = JSON.parse('{"__proto__": {"x": 1}, "version": 1, "kind": "suggestion", "teammate": "a", "action": "b", "reason": "c"}');
    expect(validateCard(evil)).toMatchObject({ ok: false, code: 'invalid' });
    expect(validateCard({ ...VALID_CARDS.suggestion, kind: 'constructor' })).toMatchObject({ ok: false, code: 'unknown_kind' });
  });
});

describe('cardToSentence', () => {
  const endsWithOneLink = (s: string) => {
    expect(s.endsWith(` ${CARD_DEFAULT_LINK}`)).toBe(true);
    expect(s.match(/https?:\/\//g)).toHaveLength(1);
    expect(s).not.toContain('\n');
  };

  it.each(CARD_KINDS.map((k) => [k]))('turns a %s card into one sentence and one luminarasuite.com link', (kind) => {
    const s = cardToSentence(VALID_CARDS[kind] as OrbitCard);
    endsWithOneLink(s);
    const sentence = s.slice(0, -CARD_DEFAULT_LINK.length - 1);
    expect(sentence.endsWith('.')).toBe(true);
    expect(sentence.slice(0, -1)).not.toMatch(/\.\s/);
  });

  it('reads a missing number as "not measured", never 0', () => {
    const [progress, approval, result] = NOT_MEASURED_CARDS.map((c) => cardToSentence(c));
    expect(progress).toContain('progress not measured');
    expect(progress).not.toMatch(/\b0\b/);
    expect(approval).toContain('cost not measured');
    expect(approval).not.toContain('$0');
    expect(result).toContain('date checked not measured');
    expect(result).toContain('0 evidence links');
  });

  it('keeps real zeros as zeros', () => {
    expect(cardToSentence({ ...VALID_CARDS.progress, done: 0, total: 4 })).toContain('0 of 4 steps done');
    expect(cardToSentence({ ...VALID_CARDS.approval, cost: 0 })).toContain('cost $0.00');
  });

  it('shows the details a person needs to decide', () => {
    expect(cardToSentence(VALID_CARDS.approval)).toContain('Fixer asks to publish a title change example.com/services');
    expect(cardToSentence(VALID_CARDS.approval)).toContain('cost $0.12, medium risk, expires 2026-12-12');
    expect(cardToSentence(VALID_CARDS.question)).toContain('Options: Implants, Whitening, Check-ups.');
  });

  it('flattens line breaks and double punctuation into one sentence', () => {
    const s = cardToSentence({ ...VALID_CARDS.suggestion, action: 'fix the title.\nThen the meta.', reason: 'it helps!' });
    endsWithOneLink(s);
    expect(s).toContain('suggests you fix the title. Then the meta because it helps.');
  });

  it('only links to luminarasuite.com over https', () => {
    expect(cardToSentence(VALID_CARDS.result, 'https://luminarasuite.com/report/abc')).toMatch(/ https:\/\/luminarasuite\.com\/report\/abc$/);
    expect(cardToSentence(VALID_CARDS.result, 'https://app.luminarasuite.com/x')).toMatch(/ https:\/\/app\.luminarasuite\.com\/x$/);
    for (const bad of ['http://luminarasuite.com/x', 'https://luminarasuite.com.evil.test/x', 'https://evil.test/luminarasuite.com', 'https://a:b@luminarasuite.com/', 'javascript:alert(1)', 'not a url']) {
      expect(cardToSentence(VALID_CARDS.result, bad)).toMatch(new RegExp(` ${CARD_DEFAULT_LINK}$`));
    }
  });
});
