import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseSuiteLsiEvent, suiteLeadOpportunity, suiteSiteChecked } from '../services/suiteLsi/events';
import { signSuiteEvent, verifySuiteSignature } from '../services/suiteLsi/signature';
import type { HostedIdentity } from '../worker/userTypes';
import { handleLsiInbound, sendSuiteEvent, signLsiRequest, verifyLsiRequest } from '../worker/suiteLsiBridge';
import { handleVisibilityWatchRoute } from '../worker/visibilityWatch';
import { createSqliteD1 } from './helpers/sqliteD1';

const SECRET = 'sample-suite-lsi-hmac-secret-32chars';
const INBOUND = 'sample-lsi-to-suite-hmac-secret-32';
const user: HostedIdentity = { id: 'fb:u1', source: 'firebase', accountId: 'acct' };

function listingBody(id = 'listing_evt_001') {
  return JSON.stringify({
    spec: 'suite-lsi-events.v1',
    id,
    type: 'lsi.listing_created',
    occurredAt: '2026-12-13T08:00:00Z',
    org: { lsiOrgId: 'org_harbour', suiteWorkspaceId: 'acct' },
    data: { listingId: 'lst_1', address: '12 King Street' },
  });
}

/** The signer LSI ships in packages/shared/src/suite-bridge.ts, copied here so the bytes can be compared. */
async function lsiSignSuiteEvent(payload: string, secret: string, unixSeconds: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const macBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${unixSeconds}.${payload}`));
  const mac = [...new Uint8Array(macBuf)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `t=${unixSeconds},v1=${mac}`;
}

async function signedRequest(body: string, timestampSec: number) {
  const signature = await lsiSignSuiteEvent(body, INBOUND, timestampSec);
  return new Request('http://localhost/api/lsi/events', {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', 'X-Luminara-Signature': signature },
  });
}

describe('suite lsi contract and hmac', () => {
  it('uses the same contract bytes LSI publishes', () => {
    const text = readFileSync(resolve(__dirname, '..', 'docs', 'contracts', 'suite-lsi-events.v1.json'), 'utf8');
    const schema = JSON.parse(text) as { required: string[]; 'x-signature': { header: string; signedString: string } };
    expect(schema.required).toEqual(['spec', 'id', 'type', 'occurredAt', 'data']);
    expect(schema['x-signature'].header).toBe('X-Luminara-Signature');
    expect(schema['x-signature'].signedString).toBe('<t>.<raw request body>');
    const examples = (JSON.parse(text) as { examples: unknown[] }).examples;
    for (const example of examples) expect(parseSuiteLsiEvent(example)?.spec).toBe('suite-lsi-events.v1');
  });

  it('signs a body the way LSI verifies it, and verifies a body the way LSI signs it', async () => {
    const body = listingBody();
    const now = 1_765_612_800;
    const ours = await signLsiRequest({ secret: SECRET, body, timestampSec: now });
    const theirs = await lsiSignSuiteEvent(body, SECRET, now);
    expect(ours).toBe(theirs);
    expect(await verifySuiteSignature(theirs, body, [SECRET], new Date((now + 10) * 1000))).toBe(true);
    expect(await verifyLsiRequest({
      secrets: [SECRET],
      body,
      signature: await lsiSignSuiteEvent(body, SECRET, now),
      now: new Date((now + 10) * 1000),
    })).toBe(true);
    expect(await verifySuiteSignature(theirs, body.replace('King', 'Queen'), [SECRET], new Date((now + 10) * 1000))).toBe(false);
    expect(await verifySuiteSignature(theirs, body, [SECRET], new Date((now + 301) * 1000))).toBe(false);
    expect(await signSuiteEvent(body, SECRET, now)).toBe(ours);
  });

  it('round-trips the outbound events', () => {
    const checked = suiteSiteChecked({
      id: 'finding_0001',
      occurredAt: '2026-12-13T08:00:00.000Z',
      checkedAt: '2026-12-13T08:00:00.000Z',
      suiteWorkspaceId: 'acct',
      siteUrl: 'https://acme.io/',
      summary: 'llms_txt flipped from pass to fail.',
    });
    expect(checked?.type).toBe('suite.site_checked');
    expect(parseSuiteLsiEvent(checked)?.type).toBe('suite.site_checked');
    const lead = suiteLeadOpportunity({
      id: 'lead_000001',
      occurredAt: '2026-12-13T08:00:00.000Z',
      contactName: 'Website visitor',
      summary: 'Ran the free check on acme.io.',
      siteUrl: 'https://acme.io/',
      source: 'free_check',
      suiteWorkspaceId: 'acct',
    });
    expect(lead).toMatchObject({ type: 'suite.lead_opportunity', data: { intent: 'unknown', source: 'free_check' } });
    expect(parseSuiteLsiEvent({ ...checked, extra: true })).toBeNull();
  });

  it('posts a signed event and does not send while the bridge is off', async () => {
    const event = suiteLeadOpportunity({
      id: 'lead_000001',
      occurredAt: '2026-12-13T08:00:00.000Z',
      contactName: 'Website visitor',
      summary: 'Ran the free check on acme.io.',
      siteUrl: 'https://acme.io/',
      source: 'free_check',
    });
    expect(event).not.toBeNull();
    if (!event) return;
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
    const sent = await sendSuiteEvent(
      {
        SUITE_LSI_BRIDGE_ENABLED: 'true',
        SUITE_LSI_WEBHOOK_URL: 'https://events.acme.io/api/v1/suite/events',
        SUITE_LSI_OUTBOUND_SECRET: SECRET,
      },
      event,
      fetcher,
    );
    expect(sent).toEqual({ sent: true });
    const call = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    const headers = new Headers(call[1].headers);
    const raw = String(call[1].body);
    const header = headers.get('X-Luminara-Signature');
    expect(await verifySuiteSignature(header, raw, [SECRET], new Date())).toBe(true);
    const quiet = await sendSuiteEvent(
      { SUITE_LSI_BRIDGE_ENABLED: 'false', SUITE_LSI_WEBHOOK_URL: 'https://events.acme.io/api/v1/suite/events', SUITE_LSI_OUTBOUND_SECRET: SECRET },
      event,
      fetcher,
    );
    expect(quiet).toEqual({ sent: false, reason: 'disabled' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('lsi inbound listing', () => {
  it('stores one inbox item and ignores a repeat of the same event id', async () => {
    const db = createSqliteD1();
    db.sqlite.prepare(`INSERT INTO users (id, source, account_id, created_at, last_seen_at) VALUES ('fb:u1', 'firebase', 'acct', 1, 1)`).run();
    const env = { DB: db, SUITE_LSI_BRIDGE_ENABLED: 'true', SUITE_LSI_INBOUND_SECRET: INBOUND, VISIBILITY_WATCH_ENABLED: 'false' };
    const now = Math.floor(Date.now() / 1000);
    const first = await handleLsiInbound(await signedRequest(listingBody(), now), env);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ok: true, duplicate: false });
    const second = await handleLsiInbound(await signedRequest(listingBody(), now), env);
    expect(await second.json()).toMatchObject({ ok: true, duplicate: true });
    const inbox = await handleVisibilityWatchRoute(new Request('http://localhost/api/visibility-inbox'), env, user, '/visibility-inbox');
    const listed = (await inbox.json()) as { items: Array<{ kind: string; status: string; summary: string }> };
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({ kind: 'listing_review', status: 'pending' });
    expect(listed.items[0].summary).toContain('12 King Street');
    const rows = db.sqlite.prepare(`SELECT COUNT(*) AS n FROM lsi_inbound_events`).get() as { n: number };
    expect(rows.n).toBe(1);
  });

  it('answers 404 while the bridge is off and 401 when the signature is wrong', async () => {
    const db = createSqliteD1();
    const off = await handleLsiInbound(await signedRequest(listingBody(), Math.floor(Date.now() / 1000)), {
      DB: db,
      SUITE_LSI_BRIDGE_ENABLED: 'false',
      SUITE_LSI_INBOUND_SECRET: INBOUND,
    });
    expect(off.status).toBe(404);
    const bad = await handleLsiInbound(await signedRequest(listingBody(), Math.floor(Date.now() / 1000) - 1000), {
      DB: db,
      SUITE_LSI_BRIDGE_ENABLED: 'true',
      SUITE_LSI_INBOUND_SECRET: INBOUND,
    });
    expect(bad.status).toBe(401);
  });
});
