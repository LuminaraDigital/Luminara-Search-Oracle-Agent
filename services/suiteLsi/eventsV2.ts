/** Version 2 events. Version 1 parsing is unchanged. id and idempotencyKey must be the same string. */
import { SUITE_EVENT_SPEC } from './events';

export const SUITE_EVENT_SPEC_V2 = 'suite-lsi-events.v2';

const EVENT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,79}$/;
const ORG_ID = /^org_[a-z0-9-]{3,40}$/;
const WORKSPACE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{2,80}$/;
const ISO_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;

const INBOUND = ['lsi.handoff', 'lsi.decision', 'lsi.receipt'] as const;

export type V2Org = { lsiOrgId: string; suiteWorkspaceId: string };

export type SuiteHandoffEvent = {
  spec: typeof SUITE_EVENT_SPEC_V2;
  id: string;
  idempotencyKey: string;
  type: 'suite.handoff' | 'lsi.handoff';
  occurredAt: string;
  org: V2Org;
  consent: { granted: true; at: string };
  data: { subject: string; summary: string };
};

export type SuiteDecisionEvent = {
  spec: typeof SUITE_EVENT_SPEC_V2;
  id: string;
  idempotencyKey: string;
  type: 'suite.decision' | 'lsi.decision';
  occurredAt: string;
  org: V2Org;
  approval: { id: string; status: 'approved' | 'rejected' };
  data: { summary: string };
};

export type SuiteReceiptEvent = {
  spec: typeof SUITE_EVENT_SPEC_V2;
  id: string;
  idempotencyKey: string;
  type: 'suite.receipt' | 'lsi.receipt';
  occurredAt: string;
  org: V2Org;
  data: { ofEventId: string; status: 'accepted' };
};

export type SuiteListingSuggestion = {
  spec: typeof SUITE_EVENT_SPEC_V2;
  id: string;
  idempotencyKey: string;
  type: 'suite.listing_suggestion';
  occurredAt: string;
  org: V2Org;
  data: { listingId: string; address: string; summary: string };
};

export type SuiteEventV2 = SuiteHandoffEvent | SuiteDecisionEvent | SuiteReceiptEvent | SuiteListingSuggestion;

export function lsiMonthlyCap(plan: string): number {
  if (plan === 'agency' || plan === 'enterprise') return 1000;
  if (plan === 'growth') return 200;
  if (plan === 'starter') return 50;
  return 20;
}

export const LSI_MCP_SCOPES = ['whoami', 'list_projects', 'get_project_context'] as const;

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
  if (typeof value !== 'string' || !ISO_TIMESTAMP.test(value.trim())) return null;
  const text = value.trim();
  return Number.isFinite(Date.parse(text)) ? text : null;
}

function eventId(value: unknown): string | null {
  return typeof value === 'string' && EVENT_ID.test(value) ? value : null;
}

function readOrg(value: unknown): V2Org | null {
  if (!isRecord(value)) return null;
  if (typeof value.lsiOrgId !== 'string' || !ORG_ID.test(value.lsiOrgId)) return null;
  if (typeof value.suiteWorkspaceId !== 'string' || !WORKSPACE_ID.test(value.suiteWorkspaceId)) return null;
  if (Object.keys(value).some((key) => key !== 'lsiOrgId' && key !== 'suiteWorkspaceId')) return null;
  return { lsiOrgId: value.lsiOrgId, suiteWorkspaceId: value.suiteWorkspaceId };
}

export function parseSuiteEventV2(value: unknown): SuiteEventV2 | null {
  if (!isRecord(value) || value.spec !== SUITE_EVENT_SPEC_V2) return null;
  const id = eventId(value.id);
  if (!id || value.idempotencyKey !== id) return null;
  const occurredAt = iso(value.occurredAt);
  const org = readOrg(value.org);
  if (!occurredAt || !org || !isRecord(value.data)) return null;
  if (value.type === 'lsi.handoff' || value.type === 'suite.handoff') {
    return parseHandoff(value.type, id, occurredAt, org, value);
  }
  if (value.type === 'lsi.decision' || value.type === 'suite.decision') {
    return parseDecision(value.type, id, occurredAt, org, value);
  }
  if (value.type === 'lsi.receipt' || value.type === 'suite.receipt') {
    return parseReceipt(value.type, id, occurredAt, org, value.data);
  }
  if (value.type === 'suite.listing_suggestion') return parseSuggestion(id, occurredAt, org, value.data);
  return null;
}

export function isInboundV2(value: unknown): boolean {
  return isRecord(value) && value.spec === SUITE_EVENT_SPEC_V2 && (INBOUND as readonly string[]).includes(String(value.type));
}

function parseHandoff(
  type: SuiteHandoffEvent['type'],
  id: string,
  occurredAt: string,
  org: V2Org,
  raw: Record<string, unknown>,
): SuiteHandoffEvent | null {
  const consent = raw.consent;
  if (!isRecord(consent) || consent.granted !== true) return null;
  const at = iso(consent.at);
  const data = raw.data as Record<string, unknown>;
  const subject = plain(data.subject, 120);
  const summary = plain(data.summary, 2000);
  if (!at || !subject || !summary) return null;
  if (Object.keys(data).some((key) => key !== 'subject' && key !== 'summary')) return null;
  return {
    spec: SUITE_EVENT_SPEC_V2,
    id,
    idempotencyKey: id,
    type,
    occurredAt,
    org,
    consent: { granted: true, at },
    data: { subject, summary },
  };
}

function parseDecision(
  type: SuiteDecisionEvent['type'],
  id: string,
  occurredAt: string,
  org: V2Org,
  raw: Record<string, unknown>,
): SuiteDecisionEvent | null {
  const approval = raw.approval;
  if (!isRecord(approval)) return null;
  const approvalId = eventId(approval.id);
  if (!approvalId || (approval.status !== 'approved' && approval.status !== 'rejected')) return null;
  const data = raw.data as Record<string, unknown>;
  const summary = plain(data.summary, 2000);
  if (!summary || Object.keys(data).some((key) => key !== 'summary')) return null;
  return {
    spec: SUITE_EVENT_SPEC_V2,
    id,
    idempotencyKey: id,
    type,
    occurredAt,
    org,
    approval: { id: approvalId, status: approval.status },
    data: { summary },
  };
}

function parseReceipt(
  type: SuiteReceiptEvent['type'],
  id: string,
  occurredAt: string,
  org: V2Org,
  data: Record<string, unknown>,
): SuiteReceiptEvent | null {
  const ofEventId = eventId(data.ofEventId);
  if (!ofEventId || data.status !== 'accepted') return null;
  if (Object.keys(data).some((key) => key !== 'ofEventId' && key !== 'status')) return null;
  return {
    spec: SUITE_EVENT_SPEC_V2,
    id,
    idempotencyKey: id,
    type,
    occurredAt,
    org,
    data: { ofEventId, status: 'accepted' },
  };
}

function parseSuggestion(id: string, occurredAt: string, org: V2Org, data: Record<string, unknown>): SuiteListingSuggestion | null {
  const listingId = eventId(data.listingId) || (typeof data.listingId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,80}$/.test(data.listingId) ? data.listingId : null);
  const address = plain(data.address, 200);
  const summary = plain(data.summary, 2000);
  if (!listingId || !address || !summary) return null;
  if (Object.keys(data).some((key) => !['listingId', 'address', 'summary'].includes(key))) return null;
  return {
    spec: SUITE_EVENT_SPEC_V2,
    id,
    idempotencyKey: id,
    type: 'suite.listing_suggestion',
    occurredAt,
    org,
    data: { listingId, address, summary },
  };
}

export function suiteHandoff(input: {
  id: string;
  occurredAt: string;
  org: V2Org;
  consentAt: string;
  subject: string;
  summary: string;
}): SuiteHandoffEvent | null {
  return parseHandoff('suite.handoff', input.id, input.occurredAt, input.org, {
    consent: { granted: true, at: input.consentAt },
    data: { subject: input.subject, summary: input.summary },
  });
}

export function suiteListingSuggestion(input: {
  id: string;
  occurredAt: string;
  org: V2Org;
  listingId: string;
  address: string;
  summary: string;
}): SuiteListingSuggestion | null {
  return parseSuggestion(input.id, input.occurredAt, input.org, {
    listingId: input.listingId,
    address: input.address,
    summary: input.summary,
  });
}

export function suiteReceiptFor(event: SuiteEventV2, occurredAt: string): SuiteReceiptEvent | null {
  const id = `rcpt_${event.id}`.slice(0, 80);
  if (!EVENT_ID.test(id)) return null;
  return parseReceipt('suite.receipt', id, occurredAt, event.org, { ofEventId: event.id, status: 'accepted' });
}

export const V1_SPEC_UNCHANGED = SUITE_EVENT_SPEC;
