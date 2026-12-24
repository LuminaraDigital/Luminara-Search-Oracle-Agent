/**
 * JSON Schema checker for the supervised action contracts.
 * Supports the keywords those files use, including $ref, const, and minimum.
 */
import { own } from '../own';

type SchemaNode = {
  $ref?: string;
  type?: string;
  const?: unknown;
  enum?: readonly unknown[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  format?: string;
  required?: readonly string[];
  properties?: Record<string, SchemaNode>;
  additionalProperties?: boolean;
  items?: SchemaNode;
};

const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function jsonType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function isDateTime(value: string): boolean {
  const match = DATE_TIME_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (match[8] !== 'Z') {
    const offsetHour = Number(match[9]);
    const offsetMinute = Number(match[10]);
    if (offsetHour > 23 || offsetMinute > 59) return false;
  }
  const utc = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day &&
    utc.getUTCHours() === hour &&
    utc.getUTCMinutes() === minute &&
    utc.getUTCSeconds() === second
  );
}

function resolve(node: SchemaNode, defs: Record<string, SchemaNode>): SchemaNode {
  if (!node.$ref) return node;
  const name = node.$ref.replace('#/$defs/', '');
  return defs[name] ?? node;
}

function check(value: unknown, raw: SchemaNode, defs: Record<string, SchemaNode>, path: string): string | null {
  const node = resolve(raw, defs);
  if (node.const !== undefined && value !== node.const) return `${path}: must be ${String(node.const)}`;
  if (node.type) {
    const got = jsonType(value);
    const typeOk = got === node.type || (node.type === 'number' && got === 'integer');
    if (!typeOk) return `${path}: expected ${node.type}, got ${got}`;
  }
  if (node.enum && !node.enum.some((item) => item === value)) {
    return `${path}: must be one of ${node.enum.join(', ')}`;
  }
  if (typeof value === 'number' && node.minimum !== undefined && value < node.minimum) {
    return `${path}: below ${node.minimum}`;
  }
  if (typeof value === 'string') {
    const chars = [...value].length;
    if (node.minLength !== undefined && chars < node.minLength) return `${path}: shorter than ${node.minLength} characters`;
    if (node.maxLength !== undefined && chars > node.maxLength) return `${path}: longer than ${node.maxLength} characters`;
    if (node.pattern && !new RegExp(node.pattern, 'u').test(value)) return `${path}: wrong format`;
    if (node.format === 'date-time' && !isDateTime(value)) return `${path}: wrong format`;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return `${path}: not a finite number`;
  if (Array.isArray(value) && node.items) {
    for (let i = 0; i < value.length; i++) {
      const itemError = check(value[i], node.items, defs, `${path}[${i}]`);
      if (itemError) return itemError;
    }
  }
  if (isPlainObject(value)) {
    for (const key of node.required ?? []) {
      if (!Object.hasOwn(value, key)) return `${path}.${key}: missing`;
    }
    const properties = node.properties ?? {};
    for (const key of Object.keys(value)) {
      const child = Object.hasOwn(properties, key) ? properties[key] : undefined;
      if (!child) {
        if (node.additionalProperties === false) return `${path}.${key}: not in the contract`;
        continue;
      }
      const childError = check(own(value, key), child, defs, `${path}.${key}`);
      if (childError) return childError;
    }
  }
  return null;
}

export function validateAgainst(schema: { $defs: Record<string, SchemaNode> }, defName: string, input: unknown): string | null {
  const node = schema.$defs[defName];
  if (!node) return `${defName}: missing`;
  return check(input, node, schema.$defs, defName);
}
