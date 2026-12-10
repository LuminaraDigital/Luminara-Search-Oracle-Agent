// validateCard: checks unknown input against card.schema.json. A small interpreter for exactly the
// schema keywords the file uses (no new dependency): type, const, enum, pattern, min/max length,
// minimum, minItems/maxItems, items, required, properties, additionalProperties:false, local $ref.

import schema from './card.schema.json';
import { CARD_KINDS, CARD_SCHEMA_VERSION, type CardKind, type OrbitCard } from './types';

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
  minItems?: number;
  maxItems?: number;
  items?: Schema;
  required?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean;
};

const DEFS = schema.$defs as unknown as Record<string, Schema>;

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
    return check(value, def, path);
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
    if (node.maxLength !== undefined && value.length > node.maxLength) return `${path}: longer than ${node.maxLength} characters`;
    if (node.pattern && !new RegExp(node.pattern).test(value)) return `${path}: wrong format`;
  }
  if (typeof value === 'number' && node.minimum !== undefined && value < node.minimum) {
    return `${path}: must be at least ${node.minimum}`;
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
    const own = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);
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

/** Cross-field rules JSON Schema cannot express. */
function semanticError(card: OrbitCard): string | null {
  if (card.kind === 'progress' && card.done !== null && card.total !== null && card.done > card.total) {
    return 'done: cannot be more than total';
  }
  if (card.kind === 'progress' && card.done !== null && card.total === null) {
    return 'total: required when done is set';
  }
  for (const field of ['started', 'expires', 'checked'] as const) {
    const v = (card as unknown as Record<string, unknown>)[field];
    if (typeof v === 'string' && Number.isNaN(Date.parse(v))) return `${field}: not a real date`;
  }
  if (card.kind === 'question' && new Set(card.options.map((o) => o.trim().toLowerCase())).size !== card.options.length) {
    return 'options: must be different from each other';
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
  const def = DEFS[kind as CardKind];
  const error = check(obj, def, 'card');
  if (error) return { ok: false, code: 'invalid', reason: error };
  const card = obj as unknown as OrbitCard;
  const semantic = semanticError(card);
  if (semantic) return { ok: false, code: 'invalid', reason: `card.${semantic}` };
  return { ok: true, card };
}
