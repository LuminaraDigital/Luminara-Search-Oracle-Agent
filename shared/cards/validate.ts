// validateCard: checks unknown input against card.schema.json. A small interpreter for exactly the
// schema keywords listed below (no new dependency). tests/sharedCards.test.ts walks the schema and
// fails when it uses a keyword that is in neither list, so the interpreter cannot silently skip one.

import schema from './card.schema.json';
import { isLuminaraUrl } from './link';
import { CARD_KINDS, CARD_SCHEMA_VERSION, type CardKind, type OrbitCard } from './types';

/** Keywords this interpreter enforces. */
export const SUPPORTED_SCHEMA_KEYWORDS = [
  '$ref',
  'type',
  'const',
  'enum',
  'pattern',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'minItems',
  'maxItems',
  'items',
  'required',
  'properties',
  'additionalProperties',
] as const;

/** Keywords that are documentation or structure only. `oneOf` is the top-level list of cards; validateCard dispatches on `kind` instead. */
export const ANNOTATION_SCHEMA_KEYWORDS = ['$schema', '$id', '$defs', 'title', 'description', '$comment', 'oneOf', 'x-buttons'] as const;

export type CardValidation =
  | { ok: true; card: OrbitCard }
  | { ok: false; code: 'not_object' | 'unknown_version' | 'unknown_kind' | 'invalid'; reason: string };

type Schema = {
  $ref?: string;
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  items?: Schema;
  required?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean;
};

const DEFS = schema.$defs as unknown as Record<string, Schema>;
const own = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : Number.isFinite(v) ? 'number' : 'nan';
  return typeof v;
}

function typeMatches(want: string, got: string): boolean {
  return want === got || (want === 'number' && got === 'integer');
}

function check(value: unknown, node: Schema, path: string): string | null {
  if (node.$ref) {
    const def = DEFS[node.$ref.replace('#/$defs/', '')];
    if (!def) return `${path}: unresolved schema reference ${node.$ref}`;
    const refError = check(value, def, path);
    if (refError) return refError;
  }
  const got = typeOf(value);
  if (node.type) {
    const wants = Array.isArray(node.type) ? node.type : [node.type];
    if (!wants.some((w) => typeMatches(w, got))) return `${path}: expected ${wants.join(' or ')}, got ${got}`;
  }
  if (node.const !== undefined && value !== node.const) return `${path}: must be ${JSON.stringify(node.const)}`;
  if (node.enum && !node.enum.includes(value)) return `${path}: must be one of ${node.enum.join(', ')}`;
  if (typeof value === 'string') {
    if (node.minLength !== undefined && value.trim().length < node.minLength) return `${path}: must not be empty`;
    if (node.maxLength !== undefined && [...value].length > node.maxLength) return `${path}: longer than ${node.maxLength} characters`;
    if (node.pattern && !new RegExp(node.pattern, 'u').test(value)) return `${path}: wrong format or not allowed characters`;
  }
  if (typeof value === 'number') {
    if (node.minimum !== undefined && value < node.minimum) return `${path}: must be at least ${node.minimum}`;
    if (node.maximum !== undefined && value > node.maximum) return `${path}: must be at most ${node.maximum}`;
  }
  if (Array.isArray(value)) {
    if (node.minItems !== undefined && value.length < node.minItems) return `${path}: needs at least ${node.minItems} items`;
    if (node.maxItems !== undefined && value.length > node.maxItems) return `${path}: more than ${node.maxItems} items`;
    if (node.items) {
      for (let i = 0; i < value.length; i++) {
        const err = check(value[i], node.items, `${path}[${i}]`);
        if (err) return err;
      }
    }
  }
  if (got === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of node.required ?? []) {
      if (!own(obj, key)) return `${path}.${key}: missing`;
    }
    for (const key of Object.keys(obj)) {
      const child = node.properties && own(node.properties, key) ? node.properties[key] : undefined;
      if (!child) {
        if (node.additionalProperties === false) return `${path}.${key}: not a field of this card`;
        continue;
      }
      const err = check(obj[key], child, `${path}.${key}`);
      if (err) return err;
    }
  }
  return null;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):(\d{2})))?$/;

/** True only for a real calendar date and time: 2026-02-31 and 24:00 are rejected by round trip. */
export function isRealDate(s: string): boolean {
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const [y, mo, d, h = 0, mi = 0, se = 0] = m.slice(1, 7).map((x) => (x === undefined ? 0 : Number(x)));
  if (y < 1000) return false;
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi, se));
  const back = t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d && t.getUTCHours() === h && t.getUTCMinutes() === mi && t.getUTCSeconds() === se;
  const offsetOk = m[7] === undefined || (Number(m[7]) <= 23 && Number(m[8]) <= 59);
  return back && offsetOk;
}

/** Cross-field rules JSON Schema cannot express. */
function semanticError(card: OrbitCard): string | null {
  for (const field of ['started', 'expires', 'checked', 'createdAt'] as const) {
    const v = (card as unknown as Record<string, unknown>)[field];
    if (typeof v === 'string' && !isRealDate(v)) return `${field}: not a real date`;
  }
  switch (card.kind) {
    case 'progress':
      if (card.done !== null && card.total === null) return 'total: required when done is set';
      if (card.done !== null && card.total !== null && card.done > card.total) return 'done: cannot be more than total';
      break;
    case 'result':
      for (const [i, e] of card.evidence.entries()) {
        if (!isLuminaraUrl(e.url)) return `evidence[${i}].url: only https luminarasuite.com links are allowed`;
      }
      break;
    case 'question':
      if (new Set(card.options.map((o) => o.id)).size !== card.options.length) return 'options: ids must be different from each other';
      if (new Set(card.options.map((o) => o.label.trim().toLowerCase())).size !== card.options.length) {
        return 'options: labels must be different from each other';
      }
      break;
    default:
      break;
  }
  return null;
}

export function validateCard(input: unknown): CardValidation {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'not_object', reason: 'A card must be a JSON object.' };
  }
  const obj = input as Record<string, unknown>;
  if (obj.version !== CARD_SCHEMA_VERSION) {
    return {
      ok: false,
      code: 'unknown_version',
      reason: `Unsupported card version ${JSON.stringify(obj.version)}; this build reads version ${CARD_SCHEMA_VERSION}.`,
    };
  }
  const kind = obj.kind;
  if (typeof kind !== 'string' || !(CARD_KINDS as readonly string[]).includes(kind)) {
    return { ok: false, code: 'unknown_kind', reason: `Unknown card kind ${JSON.stringify(kind)}.` };
  }
  const error = check(obj, DEFS[kind as CardKind], 'card');
  if (error) return { ok: false, code: 'invalid', reason: error };
  const card = obj as unknown as OrbitCard;
  const semantic = semanticError(card);
  if (semantic) return { ok: false, code: 'invalid', reason: `card.${semantic}` };
  return { ok: true, card };
}
