/**
 * Suite and LSI event envelope. The bytes live in docs/contracts/suite-lsi-events.v1.json,
 * copied from LuminaraDigital/lsi-super-intelligence.
 */
export const SUITE_EVENT_SPEC = 'suite-lsi-events.v1';

const EVENT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,79}$/;
const ORG_ID = /^org_[a-z0-9-]{3,40}$/;
const WORKSPACE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{2,80}$/;
const LISTING_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,80}$/;
const ISO_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const VERDICTS = ['measured', 'estimated', 'not_measured'] as const;
const INTENTS = ['buyer', 'seller', 'landlord', 'tenant', 'unknown'] as const;

export type SiteVerdict = (typeof VERDICTS)[number];
export type LeadIntent = (typeof INTENTS)[number];

export type SuiteOrgRef = {
  lsiOrgId?: string;
  suiteWorkspaceId?: string;
};

export type SiteCheckedEvent = {
  spec: typeof SUITE_EVENT_SPEC;
  id: string;
  type: 'suite.site_checked';
  occurredAt: string;
  org?: SuiteOrgRef;
  data: { siteUrl: string; verdict: SiteVerdict; summary: string; checkedAt: string };
};

export type LeadOpportunityEvent = {
  spec: typeof SUITE_EVENT_SPEC;
  id: string;
  type: 'suite.lead_opportunity';
  occurredAt: string;
  org?: SuiteOrgRef;
  data: {
    contactName: string;
    intent: LeadIntent;
    summary: string;
    contactEmail?: string;
    contactPhone?: string;
    siteUrl?: string;
    suburb?: string;
    source?: string;
  };
};

export type ListingCreatedEvent = {
  spec: typeof SUITE_EVENT_SPEC;
  id: string;
  type: 'lsi.listing_created';
  occurredAt: string;
  org: { lsiOrgId: string; suiteWorkspaceId?: string };
  data: { listingId: string; address: string; suburb?: string; priceGuide?: string; listingUrl?: string };
};

export type SuiteLsiEvent = SiteCheckedEvent | LeadOpportunityEvent | ListingCreatedEvent;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasControl(value: string): boolean {
  return /\p{Cc}|\p{Cf}/u.test(value);
}

function plain(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || hasControl(value)) return null;
  const text = value.trim();
  return text.length > 0 && text.length <= max ? text : null;
}

function iso(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const match = ISO_TIMESTAMP.exec(text);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6] ?? '0');
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > daysInMonth || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const offsetHours = Number(match[8] ?? 0);
  const offsetMinutes = Number(match[9] ?? 0);
  if (offsetHours > 14 || offsetMinutes > 59 || (offsetHours === 14 && offsetMinutes > 0)) return null;
  return Number.isFinite(Date.parse(text)) ? text : null;
}

function httpsUrl(value: unknown): string | null {
  const text = plain(value, 500);
  if (!text) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function unexpected(input: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(input).some((key) => !allowed.includes(key));
}

function readOrg(value: unknown): SuiteOrgRef | null | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || unexpected(value, ['lsiOrgId', 'suiteWorkspaceId'])) return null;
  const ref: SuiteOrgRef = {};
  if ('lsiOrgId' in value) {
    if (typeof value.lsiOrgId !== 'string' || !ORG_ID.test(value.lsiOrgId)) return null;
    ref.lsiOrgId = value.lsiOrgId;
  }
  if ('suiteWorkspaceId' in value) {
    if (typeof value.suiteWorkspaceId !== 'string' || !WORKSPACE_ID.test(value.suiteWorkspaceId)) return null;
    ref.suiteWorkspaceId = value.suiteWorkspaceId;
  }
  if (!ref.lsiOrgId && !ref.suiteWorkspaceId) return null;
  return ref;
}

export function parseSuiteLsiEvent(value: unknown): SuiteLsiEvent | null {
  if (!isRecord(value) || unexpected(value, ['spec', 'id', 'type', 'occurredAt', 'org', 'data'])) return null;
  if (value.spec !== SUITE_EVENT_SPEC) return null;
  if (typeof value.id !== 'string' || !EVENT_ID.test(value.id)) return null;
  const occurredAt = iso(value.occurredAt);
  if (!occurredAt) return null;
  const org = readOrg(value.org);
  if (org === null) return null;
  if (!isRecord(value.data)) return null;
  if (value.type === 'suite.site_checked') return parseSite(value.id, occurredAt, org, value.data);
  if (value.type === 'suite.lead_opportunity') return parseLead(value.id, occurredAt, org, value.data);
  if (value.type === 'lsi.listing_created') return parseListing(value.id, occurredAt, org, value.data);
  return null;
}

function parseSite(id: string, occurredAt: string, org: SuiteOrgRef | undefined, data: Record<string, unknown>): SiteCheckedEvent | null {
  if (unexpected(data, ['siteUrl', 'verdict', 'summary', 'checkedAt'])) return null;
  const siteUrl = httpsUrl(data.siteUrl);
  const summary = plain(data.summary, 2000);
  const checkedAt = iso(data.checkedAt);
  if (!siteUrl || !summary || !checkedAt || typeof data.verdict !== 'string' || !(VERDICTS as readonly string[]).includes(data.verdict)) return null;
  const event: SiteCheckedEvent = {
    spec: SUITE_EVENT_SPEC,
    id,
    type: 'suite.site_checked',
    occurredAt,
    data: { siteUrl, verdict: data.verdict as SiteVerdict, summary, checkedAt },
  };
  if (org) event.org = org;
  return event;
}

function parseLead(id: string, occurredAt: string, org: SuiteOrgRef | undefined, data: Record<string, unknown>): LeadOpportunityEvent | null {
  if (unexpected(data, ['contactName', 'intent', 'summary', 'contactEmail', 'contactPhone', 'siteUrl', 'suburb', 'source'])) return null;
  const contactName = plain(data.contactName, 120);
  const summary = plain(data.summary, 2000);
  if (!contactName || !summary || typeof data.intent !== 'string' || !(INTENTS as readonly string[]).includes(data.intent)) return null;
  const event: LeadOpportunityEvent = {
    spec: SUITE_EVENT_SPEC,
    id,
    type: 'suite.lead_opportunity',
    occurredAt,
    data: { contactName, intent: data.intent as LeadIntent, summary },
  };
  if ('contactEmail' in data) {
    const email = plain(data.contactEmail, 254);
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
    event.data.contactEmail = email.toLowerCase();
  }
  if ('contactPhone' in data) {
    const phone = plain(data.contactPhone, 40);
    if (!phone || !/^[0-9+(). -]{6,40}$/.test(phone)) return null;
    event.data.contactPhone = phone;
  }
  if ('siteUrl' in data) {
    const siteUrl = httpsUrl(data.siteUrl);
    if (!siteUrl) return null;
    event.data.siteUrl = siteUrl;
  }
  if ('suburb' in data) {
    const suburb = plain(data.suburb, 80);
    if (!suburb) return null;
    event.data.suburb = suburb;
  }
  if ('source' in data) {
    const source = plain(data.source, 80);
    if (!source) return null;
    event.data.source = source;
  }
  if (org) event.org = org;
  return event;
}

function parseListing(id: string, occurredAt: string, org: SuiteOrgRef | undefined, data: Record<string, unknown>): ListingCreatedEvent | null {
  if (!org?.lsiOrgId) return null;
  if (unexpected(data, ['listingId', 'address', 'suburb', 'priceGuide', 'listingUrl'])) return null;
  const listingId = plain(data.listingId, 81);
  const address = plain(data.address, 200);
  if (!listingId || !LISTING_ID.test(listingId) || !address) return null;
  const event: ListingCreatedEvent = {
    spec: SUITE_EVENT_SPEC,
    id,
    type: 'lsi.listing_created',
    occurredAt,
    org: { lsiOrgId: org.lsiOrgId, ...(org.suiteWorkspaceId ? { suiteWorkspaceId: org.suiteWorkspaceId } : {}) },
    data: { listingId, address },
  };
  if ('suburb' in data) {
    const suburb = plain(data.suburb, 80);
    if (!suburb) return null;
    event.data.suburb = suburb;
  }
  if ('priceGuide' in data) {
    const priceGuide = plain(data.priceGuide, 80);
    if (!priceGuide) return null;
    event.data.priceGuide = priceGuide;
  }
  if ('listingUrl' in data) {
    const listingUrl = httpsUrl(data.listingUrl);
    if (!listingUrl) return null;
    event.data.listingUrl = listingUrl;
  }
  return event;
}

export function suiteSiteChecked(input: {
  id: string;
  occurredAt: string;
  suiteWorkspaceId: string;
  siteUrl: string;
  summary: string;
  checkedAt: string;
  verdict?: SiteVerdict;
  lsiOrgId?: string;
}): SiteCheckedEvent | null {
  const org = readOrg({
    suiteWorkspaceId: input.suiteWorkspaceId,
    ...(input.lsiOrgId ? { lsiOrgId: input.lsiOrgId } : {}),
  });
  if (!org) return null;
  return parseSite(input.id, input.occurredAt, org, {
    siteUrl: input.siteUrl,
    verdict: input.verdict ?? 'measured',
    summary: input.summary,
    checkedAt: input.checkedAt,
  });
}

export function suiteLeadOpportunity(input: {
  id: string;
  occurredAt: string;
  contactName: string;
  summary: string;
  intent?: LeadIntent;
  suiteWorkspaceId?: string;
  siteUrl?: string;
  source?: string;
}): LeadOpportunityEvent | null {
  const org = input.suiteWorkspaceId ? readOrg({ suiteWorkspaceId: input.suiteWorkspaceId }) : undefined;
  if (org === null) return null;
  return parseLead(input.id, input.occurredAt, org, {
    contactName: input.contactName,
    intent: input.intent ?? 'unknown',
    summary: input.summary,
    ...(input.siteUrl ? { siteUrl: input.siteUrl } : {}),
    ...(input.source ? { source: input.source } : {}),
  });
}

export function eventTime(ms: number): string {
  return new Date(ms).toISOString();
}
