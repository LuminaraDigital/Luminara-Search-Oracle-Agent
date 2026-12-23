/**
 * HMAC-SHA256 over unix time, a period, and canonical sorted JSON without signature.
 * Same scheme as X-Luminara-Signature and approval-receipt.v1.
 */
import { canonicalJson, sha256HexOf } from '../trust/receiptCrypto';
import { own } from '../own';

const SIGNATURE_RE = /^t=([0-9]+),v1=([0-9a-fA-F]{64})$/;

export function unsignedFields(value: object, drop: readonly string[] = ['signature']): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (drop.includes(key)) continue;
    const item = own(value, key);
    if (item !== undefined) fields[key] = item;
  }
  return fields;
}

export function canonicalUnsigned(value: object, drop?: readonly string[]): string {
  return canonicalJson(unsignedFields(value, drop));
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const encoded = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoded.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, encoded.encode(message));
  return [...new Uint8Array(sig)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function macEquals(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (i < a.length ? a.charCodeAt(i) : 0) ^ (i < b.length ? b.charCodeAt(i) : 0);
  }
  return diff === 0;
}

export async function signContract(secret: string, value: object, nowSec: number): Promise<string> {
  if (!secret) throw new Error('signContract: secret is empty');
  const mac = await hmacSha256Hex(secret, `${nowSec}.${canonicalUnsigned(value)}`);
  return `t=${nowSec},v1=${mac}`;
}

export async function verifyContract(secret: string, value: unknown): Promise<boolean> {
  if (!secret || value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const signature = own(value, 'signature');
  if (typeof signature !== 'string') return false;
  const match = SIGNATURE_RE.exec(signature.trim());
  if (!match) return false;
  let body: string;
  try {
    body = canonicalUnsigned(value);
  } catch {
    return false;
  }
  const expected = await hmacSha256Hex(secret, `${match[1]}.${body}`);
  return macEquals(match[2].toLowerCase(), expected);
}

export async function sha256Of(value: unknown): Promise<string> {
  return sha256HexOf(typeof value === 'string' ? value : canonicalJson(value));
}

export function isAgentId(id: string): boolean {
  return id.startsWith('agent_') || id.startsWith('bot_');
}

export function isHumanId(id: string): boolean {
  const value = id.trim();
  return value.length > 0 && value.length <= 200 && !isAgentId(value);
}
