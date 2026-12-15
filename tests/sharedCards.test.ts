import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
import { ANNOTATION_SCHEMA_KEYWORDS, isRealDate, SUPPORTED_SCHEMA_KEYWORDS } from '../shared/cards/validate';
import {
  buildCardsKotlin,
  buildCardsTs,
  CARD_SCHEMA,
  CARDS_KOTLIN_OUT,
  CARDS_TS_OUT,
  staleOutputs,
} from '../scripts/generate-card-types.mjs';
import { INVALID_CARDS, NOT_MEASURED_CARDS, VALID_CARDS } from '../shared/cards/fixtures';

const root = path.resolve(__dirname, '..');
const sharedDir = path.join(root, 'shared');
const defs = schema.$defs as Record<string, any>;

function scratchRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cards-'));
  for (const rel of [CARD_SCHEMA, CARDS_KOTLIN_OUT, CARDS_TS_OUT]) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    cpSync(path.join(root, rel), path.join(dir, rel));
  }
  return dir;
}

/** Every schema node (not property names), so keyword checks see exactly what the schema says. */
function* schemaNodes(node: any): Generator<any> {
  if (node === null || typeof node !== 'object') return;
  yield node;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'properties' || key === '$defs') {
      for (const child of Object.values(value as object)) yield* schemaNodes(child);
    } else if (key === 'items') {
      yield* schemaNodes(value);
    } else if (key === 'oneOf') {
      for (const child of value as object[]) yield* schemaNodes(child);
    }
  }
}

describe('shared cards: schema and types', () => {
  it('uses one version everywhere', () => {
    expect(CARD_SCHEMA_VERSION).toBe(1);
    for (const kind of CARD_KINDS) expect(defs[kind].properties.version.const).toBe(CARD_SCHEMA_VERSION);
  });

  it('has exactly the five cards, with the fields and buttons of plan 4.5', () => {
    expect([...CARD_KINDS]).toEqual(['progress', 'approval', 'result', 'suggestion', 'question']);
    const fields = (k: string) =>
      Object.keys(defs[k].properties).filter((f) => !['version', 'kind', 'id', 'createdAt'].includes(f));
    expect(fields('progress')).toEqual(['teammate', 'project', 'step', 'done', 'total', 'started']);
    expect(fields('approval')).toEqual(['requestId', 'teammate', 'action', 'target', 'why', 'cost', 'risk', 'expires']);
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

  it('gives every card an id and a createdAt', () => {
    for (const kind of CARD_KINDS) {
      expect(defs[kind].required).toEqual(expect.arrayContaining(['id', 'createdAt']));
    }
  });

  it('keeps the typed fixtures and the schema on the same fields, all required', () => {
    for (const kind of CARD_KINDS) {
      const def = defs[kind];
      expect(Object.keys(VALID_CARDS[kind]).sort()).toEqual(Object.keys(def.properties).sort());
      expect([...def.required].sort()).toEqual(Object.keys(def.properties).sort());
      expect(def.additionalProperties).toBe(false);
    }
  });

  it('uses only schema keywords the validator enforces', () => {
    const known = new Set<string>([...SUPPORTED_SCHEMA_KEYWORDS, ...ANNOTATION_SCHEMA_KEYWORDS]);
    const unknown = new Set<string>();
    for (const node of schemaNodes(schema)) for (const key of Object.keys(node)) if (!known.has(key)) unknown.add(key);
    expect([...unknown]).toEqual([]);
    // The top-level oneOf lists the same five cards the validator dispatches on.
    expect((schema as any).oneOf.map((r: any) => r.$ref.replace('#/$defs/', ''))).toEqual([...CARD_KINDS]);
  });

  it('bounds every integer and number so nothing overflows a Kotlin Int', () => {
    let checked = 0;
    for (const node of schemaNodes(schema)) {
      const types = [node.type].flat();
      if (types.includes('integer') || types.includes('number')) {
        checked++;
        expect(node.maximum, JSON.stringify(node)).toBeLessThanOrEqual(2_147_483_647);
        expect(node.minimum).toBeDefined();
      }
    }
    expect(checked).toBeGreaterThanOrEqual(5);
  });

  it('applies one text rule to every free-text field, option label and evidence label', () => {
    const textRef = new Set(['#/$defs/text', '#/$defs/label']);
    for (const kind of CARD_KINDS) {
      for (const [field, p] of Object.entries<any>(defs[kind].properties)) {
        if (p.type === 'string' && !p.const && !p.enum && !p.pattern && !p.$ref) throw new Error(`${kind}.${field} is free text without the text rule`);
        if (p.$ref && !['#/$defs/id', '#/$defs/createdAt', '#/$defs/when', '#/$defs/cardCost'].includes(p.$ref)) {
          expect(textRef.has(p.$ref), `${kind}.${field}`).toBe(true);
        }
      }
    }
    expect(defs.text.$ref).toBe('#/$defs/safeText');
    expect(defs.label.$ref).toBe('#/$defs/safeText');
    expect(defs.evidenceLink.properties.label.$ref).toBe('#/$defs/label');
    expect(defs.questionOption.properties.label.$ref).toBe('#/$defs/safeText');
  });

  it('keeps the generated TypeScript and Kotlin card files in step with the schema', () => {
    expect(staleOutputs()).toEqual([]);
  });

  it('detects a schema change that was not regenerated, in both languages', () => {
    const dir = scratchRoot();
    try {
      const p = path.join(dir, CARD_SCHEMA);
      writeFileSync(
        p,
        readFileSync(p, 'utf8').replace(
          '"reason": { "$ref": "#/$defs/text" }\n',
          '"reason": { "$ref": "#/$defs/text" },\n        "extra": { "$ref": "#/$defs/text" }\n',
        ).replace('"required": ["version", "kind", "id", "createdAt", "teammate", "action", "reason"]', '"required": ["version", "kind", "id", "createdAt", "teammate", "action", "reason", "extra"]'),
      );
      expect(staleOutputs(dir).sort()).toEqual([CARDS_KOTLIN_OUT, CARDS_TS_OUT].sort());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('makes the generators refuse a property that is not required', () => {
    const broken = JSON.parse(JSON.stringify(schema));
    broken.$defs.suggestion.properties.maybe = { $ref: '#/$defs/text' };
    expect(() => buildCardsKotlin(broken)).toThrow(/suggestion\.maybe is not in required/);
    expect(() => buildCardsTs(broken)).toThrow(/suggestion\.maybe is not in required/);
  });

  it('states the direction rule and the strict Kotlin reader in the generated Kotlin', () => {
    const kt = readFileSync(path.join(root, CARDS_KOTLIN_OUT), 'utf8');
    expect(kt).toContain('A client never sends a card');
    expect(kt).toContain('explicitNulls = true');
    expect(kt).toContain('ignoreUnknownKeys = true');
    expect(kt).toContain('fun decodeOrbitCard(json: String): OrbitCard?');
    expect(kt).not.toMatch(/^\s+val \w+: [\w<>?]+ = /m);
    for (const kind of CARD_KINDS) expect(kt).toContain(`OrbitCardKinds.${kind.toUpperCase()} -> OrbitCardJson.decodeFromJsonElement`);
  });

  it('imports nothing from worker/ or app code', () => {
    const files = readdirSync(sharedDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.tsx?$/.test(f.name));
    expect(files.length).toBeGreaterThan(5);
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
    expect(validateCard(VALID_CARDS[kind])).toEqual({ ok: true, card: VALID_CARDS[kind] });
  });

  it('accepts cards whose numbers and dates were not measured', () => {
    for (const card of NOT_MEASURED_CARDS) expect(validateCard(card).ok).toBe(true);
  });

  it('accepts a card whose action has no cost concept, a free one and a leap day', () => {
    expect(validateCard({ ...VALID_CARDS.approval, cost: null }).ok).toBe(true);
    expect(validateCard({ ...VALID_CARDS.approval, cost: { amount: 0, unit: 'stars' } }).ok).toBe(true);
    expect(validateCard({ ...VALID_CARDS.approval, expires: '2028-02-29' }).ok).toBe(true);
  });

  it('accepts a date-time with an offset and a fractional second, and counts code points', () => {
    expect(validateCard({ ...VALID_CARDS.progress, started: '2026-12-10T09:30:00.250+02:00' }).ok).toBe(true);
    expect(validateCard({ ...VALID_CARDS.suggestion, action: '\u{1F600}'.repeat(400) }).ok).toBe(true);
    expect(validateCard({ ...VALID_CARDS.suggestion, action: '\u{1F600}'.repeat(401) }).ok).toBe(false);
  });

  it.each(INVALID_CARDS.map((c) => [c.name, c]))('rejects: %s', (_name, c) => {
    const result = validateCard(c.card);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe(c.code);
      expect(result.reason).toContain(c.reason);
    }
  });

  it('rejects a card that omits a nullable key: null must be written out', () => {
    for (const [kind, key] of [['progress', 'done'], ['progress', 'total'], ['approval', 'cost'], ['approval', 'expires'], ['result', 'checked']] as const) {
      const card: Record<string, unknown> = { ...VALID_CARDS[kind] };
      delete card[key];
      expect(validateCard(card)).toMatchObject({ ok: false, code: 'invalid', reason: `card.${key}: missing` });
    }
  });

  it('rejects an unknown version before reading anything else', () => {
    expect(validateCard({ version: 99, kind: 'banner', whatever: true })).toMatchObject({ ok: false, code: 'unknown_version' });
  });

  it('does not let a __proto__ field or a prototype key through', () => {
    const evil = JSON.parse(`{"__proto__": {"x": 1}, ${JSON.stringify(VALID_CARDS.suggestion).slice(1)}`);
    expect(validateCard(evil)).toMatchObject({ ok: false, code: 'invalid' });
    expect(validateCard({ ...VALID_CARDS.suggestion, kind: 'constructor' })).toMatchObject({ ok: false, code: 'unknown_kind' });
  });

  it('checks dates by round trip', () => {
    for (const ok of ['2028-02-29', '2026-12-31T23:59:59Z', '2026-01-01T00:00+05:30']) expect(isRealDate(ok), ok).toBe(true);
    for (const bad of ['2026-02-31', '2026-04-31', '2027-02-29', '2026-00-10', '2026-12-10T25:00:00Z', '2026-12-10T10:60:00Z', '2026-12-10T10:00:00+24:00', '0001-01-01', 'x']) {
      expect(isRealDate(bad), bad).toBe(false);
    }
  });
});

describe('cardToSentence', () => {
  const endsWithOneLink = (s: string) => {
    expect(s.endsWith(` ${CARD_DEFAULT_LINK}`)).toBe(true);
    expect(s.match(/https?:\/\//g)).toHaveLength(1);
    expect(s).not.toContain('\n');
  };
  const approval = (cost: any) => cardToSentence({ ...VALID_CARDS.approval, cost });

  it.each(CARD_KINDS.map((k) => [k]))('turns a %s card into one sentence and one luminarasuite.com link', (kind) => {
    const s = cardToSentence(VALID_CARDS[kind] as OrbitCard);
    endsWithOneLink(s);
    const sentence = s.slice(0, -CARD_DEFAULT_LINK.length - 1);
    expect(sentence.endsWith('.')).toBe(true);
    expect(sentence.slice(0, -1)).not.toMatch(/\.\s/);
  });

  it('reads a missing number as "not measured", never 0', () => {
    const [progress, approvalNm, result] = NOT_MEASURED_CARDS.map((c) => cardToSentence(c));
    expect(progress).toContain('progress not measured');
    expect(progress).not.toMatch(/\b0\b/);
    expect(approvalNm).toContain('cost not measured');
    expect(approvalNm).not.toMatch(/\$0|free/);
    expect(result).toContain('date checked not measured');
    expect(result).toContain('0 evidence links');
  });

  it('says the total when only the progress is unknown', () => {
    const s = cardToSentence({ ...VALID_CARDS.progress, done: null, total: 38 });
    expect(s).toContain('38 steps, progress not measured');
    expect(s).not.toMatch(/0 of 38/);
  });

  it('prints each cost unit plainly, and free as free', () => {
    expect(approval({ amount: 1.5, unit: 'usd' })).toContain('($1.50, medium risk');
    expect(approval({ amount: 12, unit: 'credits' })).toContain('(12 credits,');
    expect(approval({ amount: 1, unit: 'credits' })).toContain('(1 credit,');
    expect(approval({ amount: 25, unit: 'stars' })).toContain('(25 Stars,');
    expect(approval({ amount: 0, unit: 'usd' })).toContain('(free,');
    expect(approval({ amount: null, unit: 'stars' })).toContain('(cost not measured,');
    expect(approval(null)).toContain('(no cost,');
  });

  it('never prints exponent notation, even for numbers an unchecked caller could pass', () => {
    for (const amount of [1e21, 1e-7, Number.NaN, Number.POSITIVE_INFINITY, -5]) {
      for (const unit of ['usd', 'credits', 'stars']) {
        expect(approval({ amount, unit }), `${amount} ${unit}`).not.toMatch(/\d[eE][+-]?\d/);
      }
    }
    expect(approval({ amount: 1e-7, unit: 'usd' })).toContain('(less than $0.01,');
    expect(approval({ amount: 1e-7, unit: 'credits' })).not.toContain('(free');
    expect(approval({ amount: 1e21, unit: 'credits' })).toContain('cost not measured');
    expect(approval({ amount: 0.0000001, unit: 'credits' })).not.toMatch(/e-/);
  });

  it('keeps real zeros as zeros in progress counts', () => {
    expect(cardToSentence({ ...VALID_CARDS.progress, done: 0, total: 4 })).toContain('0 of 4 steps done');
  });

  it('shows the details a person needs to decide', () => {
    expect(cardToSentence(VALID_CARDS.approval)).toContain('Fixer asks to publish a title change example.com/services');
    expect(cardToSentence(VALID_CARDS.approval)).toContain('$1.50, medium risk, expires 2026-12-12');
    expect(cardToSentence(VALID_CARDS.question)).toContain('Options: Implants, Whitening, Check-ups.');
  });

  it('flattens line breaks and double punctuation into one sentence', () => {
    const s = cardToSentence({ ...VALID_CARDS.suggestion, action: 'fix the title.\nThen the meta.', reason: 'it helps!' });
    endsWithOneLink(s);
    expect(s).toContain('suggests you fix the title. Then the meta because it helps.');
  });

  it('strips control, format and invisible characters if an unchecked card reaches it', () => {
    const s = cardToSentence({ ...VALID_CARDS.suggestion, action: 'fix‮ the\u0000 title​', reason: 'it‏ helps' });
    expect(s).not.toMatch(/\p{C}/u);
    expect(s).toContain('suggests you fix the title because it helps.');
  });

  it('counts only evidence links that pass the luminarasuite.com check', () => {
    const s = cardToSentence({
      ...VALID_CARDS.result,
      evidence: [
        { label: 'ok', url: 'https://luminarasuite.com/a' },
        { label: 'no', url: 'https://evil.example/a' },
        { label: 'no', url: 'http://luminarasuite.com/a' },
      ],
    });
    expect(s).toContain('1 evidence link,');
    endsWithOneLink(s);
  });

  it('only links to luminarasuite.com over https', () => {
    expect(cardToSentence(VALID_CARDS.result, 'https://luminarasuite.com/report/abc')).toMatch(/ https:\/\/luminarasuite\.com\/report\/abc$/);
    expect(cardToSentence(VALID_CARDS.result, 'https://app.luminarasuite.com/x')).toMatch(/ https:\/\/app\.luminarasuite\.com\/x$/);
    // trustedLink: a link the caller built is used as given; without a link, or without the option, the check still applies.
    const own = 'https://staging.example.workers.dev/?mcp_approval=abc';
    expect(cardToSentence(VALID_CARDS.result, own, { trustedLink: true })).toMatch(new RegExp(` ${own.replace(/[.?]/g, '\\$&')}$`));
    expect(cardToSentence(VALID_CARDS.result, own)).toMatch(new RegExp(` ${CARD_DEFAULT_LINK}$`));
    expect(cardToSentence(VALID_CARDS.result, undefined, { trustedLink: true })).toMatch(new RegExp(` ${CARD_DEFAULT_LINK}$`));
    for (const bad of ['http://luminarasuite.com/x', 'https://luminarasuite.com.evil.test/x', 'https://evil.test/luminarasuite.com', 'https://a:b@luminarasuite.com/', 'javascript:alert(1)', 'not a url']) {
      expect(cardToSentence(VALID_CARDS.result, bad)).toMatch(new RegExp(` ${CARD_DEFAULT_LINK}$`));
    }
  });
});
