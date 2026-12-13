/**
 * Suite <-> LSI event contract, version 1.
 * The JSON Schema is docs/contracts/suite-lsi-events.v1.json. Parse at the boundary and pass the typed event inward.
 */
import { safePublicHostname } from '../security/publicHostname';

export type SuiteSiteChecked = {
  v: 1;
  type: 'suite.site_checked';
  id: string;
  at: string;
  accountId: string;
  domain: string;
  outcome: 'baseline' | 'no_change' | 'changed' | 'changed_llm_blocked';
  changedSignalIds: string[];
};

export type SuiteLeadOpportunity = {
  v: 1;
  type: 'suite.lead_opportunity';
  id: string;
  at: string;
  domain: string;
  source: 'free_check';
  accountId: string | null;
};

export type LsiListingCreated = {
  v: 1;
  type: 'lsi.listing_created';
  id: string;
  at: string;
  accountId: string;
  listingId: string;
  address: string;
};

export type SuiteLsiEvent = SuiteSiteChecked | SuiteLeadOpportunity | LsiListingCreated;

const ID_RE = /^[A-Za-z0-9_-]{8,80}$/;
const ACCOUNT_RE = /^[A-Za-z0-9:_-]{1,128}$/;
const AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const SIGNAL_RE = /^[a-z0-9_]{1,64}$/;
const LISTING_RE = /^[A-Za-z0-9_-]{1,80}$/;
const OUTCOMES = ['baseline', 'no_change', 'changed', 'changed_llm_blocked'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const seen = Object.keys(value);
  return seen.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function readId(value: unknown): string | null {
  return typeof value === 'string' && ID_RE.test(value) ? value : null;
}

function readAt(value: unknown): string | null {
  if (typeof value !== 'string' || !AT_RE.test(value) || Number.isNaN(Date.parse(value))) return null;
  return value;
}

function readAccount(value: unknown): string | null {
  return typeof value === 'string' && ACCOUNT_RE.test(value) ? value : null;
}

function readDomain(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return safePublicHostname(value);
}

function isOutcome(value: string): value is SuiteSiteChecked['outcome'] {
  return (OUTCOMES as readonly string[]).includes(value);
}

export function eventTime(ms: number): string {
  return new Date(ms).toISOString();
}

export function parseSuiteLsiEvent(value: unknown): SuiteLsiEvent | null {
  if (!isRecord(value) || value.v !== 1 || typeof value.type !== 'string') return null;
  if (value.type === 'suite.site_checked') return parseSiteChecked(value);
  if (value.type === 'suite.lead_opportunity') return parseLead(value);
  if (value.type === 'lsi.listing_created') return parseListing(value);
  return null;
}

function parseSiteChecked(value: Record<string, unknown>): SuiteSiteChecked | null {
  if (!exactKeys(value, ['v', 'type', 'id', 'at', 'accountId', 'domain', 'outcome', 'changedSignalIds'])) return null;
  const id = readId(value.id);
  const at = readAt(value.at);
  const accountId = readAccount(value.accountId);
  const domain = readDomain(value.domain);
  if (!id || !at || !accountId || !domain || typeof value.outcome !== 'string' || !isOutcome(value.outcome)) return null;
  if (!Array.isArray(value.changedSignalIds) || value.changedSignalIds.length > 32) return null;
  const changedSignalIds: string[] = [];
  for (const item of value.changedSignalIds) {
    if (typeof item !== 'string' || !SIGNAL_RE.test(item)) return null;
    changedSignalIds.push(item);
  }
  return { v: 1, type: 'suite.site_checked', id, at, accountId, domain, outcome: value.outcome, changedSignalIds };
}

function parseLead(value: Record<string, unknown>): SuiteLeadOpportunity | null {
  if (!exactKeys(value, ['v', 'type', 'id', 'at', 'domain', 'source', 'accountId'])) return null;
  const id = readId(value.id);
  const at = readAt(value.at);
  const domain = readDomain(value.domain);
  if (!id || !at || !domain || value.source !== 'free_check') return null;
  if (value.accountId !== null && readAccount(value.accountId) === null) return null;
  const accountId = value.accountId === null ? null : readAccount(value.accountId);
  if (accountId === null && value.accountId !== null) return null;
  return { v: 1, type: 'suite.lead_opportunity', id, at, domain, source: 'free_check', accountId };
}

function parseListing(value: Record<string, unknown>): LsiListingCreated | null {
  if (!exactKeys(value, ['v', 'type', 'id', 'at', 'accountId', 'listingId', 'address'])) return null;
  const id = readId(value.id);
  const at = readAt(value.at);
  const accountId = readAccount(value.accountId);
  if (!id || !at || !accountId) return null;
  if (typeof value.listingId !== 'string' || !LISTING_RE.test(value.listingId)) return null;
  if (typeof value.address !== 'string') return null;
  let address = '';
  for (const char of value.address) {
    const code = char.charCodeAt(0);
    address += code < 32 || code === 127 ? ' ' : char;
  }
  address = address.replace(/\s+/g, ' ').trim();
  if (!address || address.length > 200) return null;
  return { v: 1, type: 'lsi.listing_created', id, at, accountId, listingId: value.listingId, address };
}

export function suiteSiteChecked(input: {
  id: string;
  at: string;
  accountId: string;
  domain: string;
  outcome: SuiteSiteChecked['outcome'];
  changedSignalIds: readonly string[];
}): SuiteSiteChecked | null {
  return parseSiteChecked({
    v: 1,
    type: 'suite.site_checked',
    id: input.id,
    at: input.at,
    accountId: input.accountId,
    domain: input.domain,
    outcome: input.outcome,
    changedSignalIds: [...input.changedSignalIds],
  });
}

export function suiteLeadOpportunity(input: {
  id: string;
  at: string;
  domain: string;
  accountId: string | null;
}): SuiteLeadOpportunity | null {
  return parseLead({
    v: 1,
    type: 'suite.lead_opportunity',
    id: input.id,
    at: input.at,
    domain: input.domain,
    source: 'free_check',
    accountId: input.accountId,
  });
}
