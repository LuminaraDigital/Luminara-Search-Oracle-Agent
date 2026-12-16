import { describe, expect, it } from 'vitest';
import { suiteHandoff, suiteListingSuggestion, parseSuiteEventV2 } from '../services/suiteLsi/eventsV2';
import { signSuiteEvent, verifySuiteSignature } from '../services/suiteLsi/signature';
import { resolveMcpUser } from '../worker/apiAccess';
import { handleMcpRequest } from '../worker/mcpServer';
import { handleLsiInbound, sendSuiteEvent } from '../worker/suiteLsiBridge';
import { handleSuiteLsiLinkRoute } from '../worker/suiteLsiLink';
import type { HostedIdentity } from '../worker/userTypes';
import { createSqliteD1 } from './helpers/sqliteD1';

const INBOUND = 'sample-lsi-to-suite-hmac-secret-32';
const OUTBOUND = 'sample-suite-to-lsi-hmac-secret-32';
const owner: HostedIdentity = { id: 'fb:u1', source: 'firebase', accountId: 'acct' };
const other: HostedIdentity = { id: 'fb:u2', source: 'firebase', accountId: 'acct_other' };

function envOf(db: ReturnType<typeof createSqliteD1>) {
  return {
    DB: db,
    SUITE_LSI_LINK_ENABLED: 'true',
    SUITE_LSI_BRIDGE_ENABLED: 'true',
    SUITE_LSI_INBOUND_SECRET: INBOUND,
    SUITE_LSI_OUTBOUND_SECRET: OUTBOUND,
    SUITE_LSI_WEBHOOK_URL: 'https://events.acme.io/api/v1/suite/events',
  };
}

async function signed(body: string, secret: string) {
  return signSuiteEvent(body, secret, Math.floor(Date.now() / 1000));
}

describe('suite lsi account link', () => {
  it('requires consent, then a signed redeem, and refuses another tenant', async () => {
    const db = createSqliteD1();
    const env = envOf(db);
    const created = await handleSuiteLsiLinkRoute(
      new Request('http://localhost/api/lsi/links', { method: 'POST', body: JSON.stringify({ lsiOrgId: 'org_harbour' }) }),
      env,
      owner,
      '/lsi/links',
    );
    const createdBody = (await created.json()) as { id: string; code: string; status: string };
    expect(createdBody.status).toBe('pending');
    const early = JSON.stringify({ code: createdBody.code, lsiOrgId: 'org_harbour' });
    const denied = await handleSuiteLsiLinkRoute(
      new Request('http://localhost/api/lsi/links/redeem', {
        method: 'POST',
        body: early,
        headers: { 'X-Luminara-Signature': await signed(early, INBOUND) },
      }),
      env,
      null,
      '/lsi/links/redeem',
    );
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: 'CONSENT_REQUIRED' });

    const stranger = await handleSuiteLsiLinkRoute(
      new Request('http://localhost/api/lsi/links/' + createdBody.id + '/consent', { method: 'POST' }),
      env,
      other,
      `/lsi/links/${createdBody.id}/consent`,
    );
    expect(stranger.status).toBe(404);

    const consent = await handleSuiteLsiLinkRoute(
      new Request('http://localhost/api/lsi/links/' + createdBody.id + '/consent', { method: 'POST' }),
      env,
      owner,
      `/lsi/links/${createdBody.id}/consent`,
    );
    expect(consent.status).toBe(200);

    const badSig = await handleSuiteLsiLinkRoute(
      new Request('http://localhost/api/lsi/links/redeem', {
        method: 'POST',
        body: early,
        headers: { 'X-Luminara-Signature': await signed(early, OUTBOUND) },
      }),
      env,
      null,
      '/lsi/links/redeem',
    );
    expect(badSig.status).toBe(401);

    const redeemed = await handleSuiteLsiLinkRoute(
      new Request('http://localhost/api/lsi/links/redeem', {
        method: 'POST',
        body: early,
        headers: { 'X-Luminara-Signature': await signed(early, INBOUND) },
      }),
      env,
      null,
      '/lsi/links/redeem',
    );
    expect(redeemed.status).toBe(200);
    const tokenBody = (await redeemed.json()) as { token: string; scopes: string[]; accountId: string };
    expect(tokenBody.accountId).toBe('acct');
    expect(tokenBody.scopes).toEqual(['whoami', 'list_projects', 'get_project_context']);
    expect(tokenBody.token.startsWith('lsi_live_')).toBe(true);

    const listed = await handleSuiteLsiLinkRoute(new Request('http://localhost/api/lsi/links'), env, owner, '/lsi/links');
    const listBody = (await listed.json()) as { links: Array<{ status: string }> };
    expect(listBody.links[0].status).toBe('linked');
    expect(JSON.stringify(listBody)).not.toContain(tokenBody.token);
    expect(JSON.stringify(listBody)).not.toContain(createdBody.code);

    const whoReq = new Request('http://localhost/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${tokenBody.token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } }),
    });
    const whoResolved = await resolveMcpUser(whoReq, env as never);
    expect('user' in whoResolved).toBe(true);
    if (!('user' in whoResolved)) return;
    expect(whoResolved.user.accountId).toBe('acct');
    const who = await handleMcpRequest(whoReq, env as never, whoResolved.user, whoResolved.credential);
    expect(who.status).toBe(200);

    const blockedReq = new Request('http://localhost/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${tokenBody.token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'save_report', arguments: {} } }),
    });
    const blockedResolved = await resolveMcpUser(blockedReq, env as never);
    if (!('user' in blockedResolved)) throw new Error('credential should still resolve');
    const blocked = await handleMcpRequest(blockedReq, env as never, blockedResolved.user, blockedResolved.credential);
    const blockedJson = (await blocked.json()) as { result?: { isError?: boolean; structuredContent?: { code?: string } } };
    expect(blockedJson.result?.isError).toBe(true);
    expect(blockedJson.result?.structuredContent?.code).toBe('SCOPE_INSUFFICIENT');

    const handoff = {
      spec: 'suite-lsi-events.v2',
      id: 'evt_handoff_01',
      idempotencyKey: 'evt_handoff_01',
      type: 'lsi.handoff',
      occurredAt: '2026-12-14T00:00:00Z',
      org: { lsiOrgId: 'org_harbour', suiteWorkspaceId: 'acct' },
      consent: { granted: true, at: '2026-12-14T00:00:00Z' },
      data: { subject: 'Listing page', summary: 'Please draft a page for 12 King Street.' },
    };
    const handoffBody = JSON.stringify(handoff);
    const inbound = await handleLsiInbound(
      new Request('http://localhost/api/lsi/events', {
        method: 'POST',
        body: handoffBody,
        headers: { 'X-Luminara-Signature': await signed(handoffBody, INBOUND) },
      }),
      env,
    );
    expect(inbound.status).toBe(200);
    const inboundText = await inbound.text();
    expect(await verifySuiteSignature(inbound.headers.get('X-Luminara-Signature'), inboundText, [OUTBOUND], new Date())).toBe(true);
    const inboundJson = JSON.parse(inboundText) as { receipt: { type: string; data: { ofEventId: string } } };
    expect(inboundJson.receipt.type).toBe('suite.receipt');
    expect(inboundJson.receipt.data.ofEventId).toBe('evt_handoff_01');
    expect(parseSuiteEventV2(inboundJson.receipt)?.type).toBe('suite.receipt');

    const again = await handleLsiInbound(
      new Request('http://localhost/api/lsi/events', {
        method: 'POST',
        body: handoffBody,
        headers: { 'X-Luminara-Signature': await signed(handoffBody, INBOUND) },
      }),
      env,
    );
    expect(await again.json()).toMatchObject({ duplicate: true });

    const outbound = suiteHandoff({
      id: 'evt_suite_handoff',
      occurredAt: '2026-12-14T00:00:00Z',
      consentAt: '2026-12-14T00:00:00Z',
      org: { lsiOrgId: 'org_harbour', suiteWorkspaceId: 'acct' },
      subject: 'Checked site',
      summary: 'The homepage signal flipped.',
    });
    expect(outbound).not.toBeNull();
    let posted = '';
    let postedHeader = '';
    const sent = await sendSuiteEvent(env, outbound!, async (_url, init) => {
      posted = String(init?.body || '');
      postedHeader = new Headers(init?.headers).get('X-Luminara-Signature') || '';
      return new Response(null, { status: 204 });
    });
    expect(sent).toEqual({ sent: true });
    expect(await verifySuiteSignature(postedHeader, posted, [OUTBOUND], new Date())).toBe(true);

    const suggestion = suiteListingSuggestion({
      id: 'evt_suggest_01',
      occurredAt: '2026-12-14T00:00:00Z',
      org: { lsiOrgId: 'org_harbour', suiteWorkspaceId: 'acct' },
      listingId: 'lst_ocean',
      address: '12 King Street',
      summary: 'A page draft. Price is not measured.',
    });
    expect(suggestion && !('price' in suggestion.data)).toBe(true);

    const unlinked = await handleSuiteLsiLinkRoute(
      new Request('http://localhost/api/lsi/links/' + createdBody.id + '/unlink', { method: 'POST' }),
      env,
      owner,
      `/lsi/links/${createdBody.id}/unlink`,
    );
    expect(unlinked.status).toBe(200);

    const after = await handleLsiInbound(
      new Request('http://localhost/api/lsi/events', {
        method: 'POST',
        body: handoffBody,
        headers: { 'X-Luminara-Signature': await signed(handoffBody, INBOUND) },
      }),
      env,
    );
    expect(after.status).toBe(403);

    const refused = await resolveMcpUser(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenBody.token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'whoami', arguments: {} } }),
      }),
      env as never,
    );
    expect('response' in refused).toBe(true);
    if (!('response' in refused)) return;
    expect(refused.response.status).toBe(401);
    expect(await refused.response.json()).toMatchObject({ code: 'UNLINKED' });
  });

  it('answers 404 while the link flag is off', async () => {
    const db = createSqliteD1();
    const res = await handleSuiteLsiLinkRoute(
      new Request('http://localhost/api/lsi/links', { method: 'POST', body: '{}' }),
      { DB: db, SUITE_LSI_LINK_ENABLED: 'false' },
      owner,
      '/lsi/links',
    );
    expect(res.status).toBe(404);
  });
});
