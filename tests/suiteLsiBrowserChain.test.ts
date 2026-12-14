import { describe, expect, it, vi } from 'vitest';
import { readHostedPage } from '../services/browserAction/hostedBrowser';
import { signSuiteEvent, verifySuiteSignature } from '../services/suiteLsi/signature';
import { handleLsiInbound } from '../worker/suiteLsiBridge';
import { handleSuiteLsiLinkRoute } from '../worker/suiteLsiLink';
import { resolveMcpUser } from '../worker/apiAccess';
import type { HostedIdentity } from '../worker/userTypes';
import { createSqliteD1 } from './helpers/sqliteD1';

const INBOUND = 'sample-lsi-to-suite-hmac-secret-32';
const OUTBOUND = 'sample-suite-to-lsi-hmac-secret-32';
const owner: HostedIdentity = { id: 'fb:u1', source: 'firebase', accountId: 'acct' };

describe('suite, lsi and hosted browser chain', () => {
  it('links, accepts a signed handoff, verifies the receipt, refuses the call after unlink, and reads the hosted API', async () => {
    const db = createSqliteD1();
    const env = {
      DB: db,
      SUITE_LSI_LINK_ENABLED: 'true',
      SUITE_LSI_BRIDGE_ENABLED: 'true',
      SUITE_LSI_INBOUND_SECRET: INBOUND,
      SUITE_LSI_OUTBOUND_SECRET: OUTBOUND,
      LUMINARA_BROWSER_RUNS_ENABLED: 'true',
      LUMINARA_BROWSER_API_KEY: 'hosted-browser-api-key',
      LUMINARA_BROWSER_API_URL: 'https://browser.luminarasuite.com',
    };
    const created = await handleSuiteLsiLinkRoute(
      new Request('http://localhost/api/lsi/links', { method: 'POST', body: JSON.stringify({ lsiOrgId: 'org_harbour' }) }),
      env,
      owner,
      '/lsi/links',
    );
    const createdBody = (await created.json()) as { id: string; code: string };
    await handleSuiteLsiLinkRoute(
      new Request(`http://localhost/api/lsi/links/${createdBody.id}/consent`, { method: 'POST' }),
      env,
      owner,
      `/lsi/links/${createdBody.id}/consent`,
    );
    const redeemBody = JSON.stringify({ code: createdBody.code, lsiOrgId: 'org_harbour' });
    const redeemed = await handleSuiteLsiLinkRoute(
      new Request('http://localhost/api/lsi/links/redeem', {
        method: 'POST',
        body: redeemBody,
        headers: { 'X-Luminara-Signature': await signSuiteEvent(redeemBody, INBOUND, Math.floor(Date.now() / 1000)) },
      }),
      env,
      null,
      '/lsi/links/redeem',
    );
    const token = ((await redeemed.json()) as { token: string }).token;
    const handoff = JSON.stringify({
      spec: 'suite-lsi-events.v2',
      id: 'evt_chain_handoff',
      idempotencyKey: 'evt_chain_handoff',
      type: 'lsi.handoff',
      occurredAt: '2026-12-14T00:00:00Z',
      org: { lsiOrgId: 'org_harbour', suiteWorkspaceId: 'acct' },
      consent: { granted: true, at: '2026-12-14T00:00:00Z' },
      data: { subject: 'Chain', summary: 'Handoff from LSI to Suite.' },
    });
    const inbound = await handleLsiInbound(
      new Request('http://localhost/api/lsi/events', {
        method: 'POST',
        body: handoff,
        headers: { 'X-Luminara-Signature': await signSuiteEvent(handoff, INBOUND, Math.floor(Date.now() / 1000)) },
      }),
      env,
    );
    const receiptText = await inbound.text();
    expect(await verifySuiteSignature(inbound.headers.get('X-Luminara-Signature'), receiptText, [OUTBOUND], new Date())).toBe(true);

    const back = JSON.stringify({
      spec: 'suite-lsi-events.v2',
      id: 'evt_chain_decision',
      idempotencyKey: 'evt_chain_decision',
      type: 'lsi.decision',
      occurredAt: '2026-12-14T00:00:00Z',
      org: { lsiOrgId: 'org_harbour', suiteWorkspaceId: 'acct' },
      approval: { id: 'approval_01', status: 'approved' },
      data: { summary: 'The Suite draft can stay in the inbox.' },
    });
    const decision = await handleLsiInbound(
      new Request('http://localhost/api/lsi/events', {
        method: 'POST',
        body: back,
        headers: { 'X-Luminara-Signature': await signSuiteEvent(back, INBOUND, Math.floor(Date.now() / 1000)) },
      }),
      env,
    );
    expect(decision.status).toBe(200);

    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/robots.txt')) return new Response('missing', { status: 404 });
      if (url.endsWith('/v1/contents')) {
        return new Response(JSON.stringify({
          results: [{
            title: 'Acme',
            text: 'Hosted chain text',
            citation_envelope: {
              signature_scheme: 'LUM-SIG-V2',
              signature: 'lum-hmac256:key:abcd',
              url: 'https://acme.io/',
              content_sha256: 'chain-hash',
              retrieved_at: '2026-12-14T00:00:00.000Z',
            },
          }],
        }), { status: 200 });
      }
      return new Response('no', { status: 404 });
    });
    const page = await readHostedPage(env, 'https://acme.io/', fetcher);
    expect(page).toMatchObject({
      source: 'hosted_api',
      verdict: 'measured',
      text: 'Hosted chain text',
      citation: { contentSha256: 'chain-hash' },
    });

    await handleSuiteLsiLinkRoute(
      new Request(`http://localhost/api/lsi/links/${createdBody.id}/unlink`, { method: 'POST' }),
      env,
      owner,
      `/lsi/links/${createdBody.id}/unlink`,
    );
    const refused = await resolveMcpUser(
      new Request('http://localhost/mcp', { headers: { authorization: `Bearer ${token}` } }),
      env as never,
    );
    expect('response' in refused && refused.response.status).toBe(401);
    const blocked = await handleLsiInbound(
      new Request('http://localhost/api/lsi/events', {
        method: 'POST',
        body: handoff,
        headers: { 'X-Luminara-Signature': await signSuiteEvent(handoff, INBOUND, Math.floor(Date.now() / 1000)) },
      }),
      env,
    );
    expect(blocked.status).toBe(403);
  });
});
