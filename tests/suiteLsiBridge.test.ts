import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseSuiteLsiEvent, suiteLeadOpportunity, suiteSiteChecked } from '../services/suiteLsi/events';
import type { HostedIdentity } from '../worker/userTypes';
import { handleLsiInbound, sendSuiteEvent, signLsiRequest, verifyLsiRequest } from '../worker/suiteLsiBridge';
import { handleVisibilityWatchRoute } from '../worker/visibilityWatch';
import { createSqliteD1 } from './helpers/sqliteD1';

const SECRET = 'sample-suite-lsi-hmac-secret-32';
const user: HostedIdentity = { id: 'fb:u1', source: 'firebase', accountId: 'acct' };

function listingBody(id = 'listing_evt_001') {
  return JSON.stringify({
    v: 1,
    type: 'lsi.listing_created',
    id,
    at: '2026-12-13T08:00:00.000Z',
    accountId: 'acct',
    listingId: 'lst_1',
    address: '12 King Street',
  });
}

async function signedRequest(body: string, timestampSec: number, path = '/api/lsi/events') {
  const signed = await signLsiRequest({ secret: SECRET, method: 'POST', path, body, timestampSec });
  return new Request(`http://localhost${path}`, {
    method: 'POST',
    body,
    headers: {
      'content-type': 'application/json',
      'X-Luminara-Suite-Timestamp': signed.timestamp,
      'X-Luminara-Suite-Signature': signed.signature,
    },
  });
}

describe('suite lsi contract and hmac', () => {
  it('names the three v1 events in the schema', () => {
    const text = readFileSync(resolve(__dirname, '..', 'docs', 'contracts', 'suite-lsi-events.v1.json'), 'utf8');
    const schema = JSON.parse(text) as { oneOf: unknown[] };
    expect(schema.oneOf).toHaveLength(3);
    expect(text).toContain('suite.site_checked');
    expect(text).toContain('suite.lead_opportunity');
    expect(text).toContain('lsi.listing_created');
  });

  it('signs and verifies a body, and rejects a tampered body or an old timestamp', async () => {
    const body = listingBody();
    const now = 1_765_612_800;
    const signed = await signLsiRequest({ secret: SECRET, method: 'POST', path: '/api/lsi/events', body, timestampSec: now });
    const ok = await verifyLsiRequest({
      secret: SECRET,
      method: 'POST',
      path: '/api/lsi/events',
      body,
      signature: signed.signature,
      timestamp: signed.timestamp,
      nowSec: now + 10,
    });
    expect(ok).toBe(true);
    const tampered = await verifyLsiRequest({
      secret: SECRET,
      method: 'POST',
      path: '/api/lsi/events',
      body: body.replace('King', 'Queen'),
      signature: signed.signature,
      timestamp: signed.timestamp,
      nowSec: now + 10,
    });
    expect(tampered).toBe(false);
    const stale = await verifyLsiRequest({
      secret: SECRET,
      method: 'POST',
      path: '/api/lsi/events',
      body,
      signature: signed.signature,
      timestamp: signed.timestamp,
      nowSec: now + 301,
    });
    expect(stale).toBe(false);
  });

  it('round-trips the outbound events', () => {
    const checked = suiteSiteChecked({
      id: 'finding_0001',
      at: '2026-12-13T08:00:00.000Z',
      accountId: 'acct',
      domain: 'acme.io',
      outcome: 'changed',
      changedSignalIds: ['llms_txt'],
    });
    expect(parseSuiteLsiEvent(checked)?.type).toBe('suite.site_checked');
    const lead = suiteLeadOpportunity({
      id: 'lead_000001',
      at: '2026-12-13T08:00:00.000Z',
      domain: 'acme.io',
      accountId: null,
    });
    expect(lead).toMatchObject({ type: 'suite.lead_opportunity', source: 'free_check', accountId: null });
    expect(parseSuiteLsiEvent({ ...checked, extra: true })).toBeNull();
  });

  it('posts a signed event and does not send while the bridge is off', async () => {
    const event = suiteLeadOpportunity({
      id: 'lead_000001',
      at: '2026-12-13T08:00:00.000Z',
      domain: 'acme.io',
      accountId: 'acct',
    });
    expect(event).not.toBeNull();
    if (!event) return;
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
    const sent = await sendSuiteEvent(
      { SUITE_LSI_BRIDGE_ENABLED: 'true', SUITE_LSI_WEBHOOK_URL: 'https://events.acme.io/hooks/suite', SUITE_LSI_WEBHOOK_SECRET: SECRET },
      event,
      fetcher,
    );
    expect(sent).toEqual({ sent: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const call = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    const headers = new Headers(call[1].headers);
    const raw = String(call[1].body);
    const verified = await verifyLsiRequest({
      secret: SECRET,
      method: 'POST',
      path: '/hooks/suite',
      body: raw,
      signature: headers.get('X-Luminara-Suite-Signature'),
      timestamp: headers.get('X-Luminara-Suite-Timestamp'),
      nowSec: Math.floor(Date.now() / 1000),
    });
    expect(verified).toBe(true);
    const quiet = await sendSuiteEvent(
      { SUITE_LSI_BRIDGE_ENABLED: 'false', SUITE_LSI_WEBHOOK_URL: 'https://events.acme.io/hooks/suite', SUITE_LSI_WEBHOOK_SECRET: SECRET },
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
    const env = {
      DB: db,
      SUITE_LSI_BRIDGE_ENABLED: 'true',
      SUITE_LSI_WEBHOOK_SECRET: SECRET,
      VISIBILITY_WATCH_ENABLED: 'false',
    };
    const now = Math.floor(Date.now() / 1000);
    const first = await handleLsiInbound(await signedRequest(listingBody(), now), env);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ok: true, duplicate: false });
    const second = await handleLsiInbound(await signedRequest(listingBody(), now), env);
    expect(await second.json()).toMatchObject({ ok: true, duplicate: true });
    const inbox = await handleVisibilityWatchRoute(
      new Request('http://localhost/api/visibility-inbox'),
      env,
      user,
      '/visibility-inbox',
    );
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
      SUITE_LSI_WEBHOOK_SECRET: SECRET,
    });
    expect(off.status).toBe(404);
    const bad = await handleLsiInbound(await signedRequest(listingBody(), Math.floor(Date.now() / 1000) - 1000), {
      DB: db,
      SUITE_LSI_BRIDGE_ENABLED: 'true',
      SUITE_LSI_WEBHOOK_SECRET: SECRET,
    });
    expect(bad.status).toBe(401);
  });
});
