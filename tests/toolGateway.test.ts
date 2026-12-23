import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GatewayApprovalCard, GatewaySpendReview } from '../components/gateway/GatewayApprovalCard';
import { playbookAuditorAgent } from '../services/agentCore/agents/playbookAuditorAgent';
import type { SerpEvidenceItem } from '../services/agentCore/types';
import {
  agreedResearchChecks,
  pagesFromGatewayContents,
  runSuiteSeoAeo,
  type GatewayLane,
} from '../services/gateway/suiteSeoAeo';
import {
  createGatewayClient,
  gatewayOrigin,
  verifyReceipt,
  type ApprovalRequest,
} from '../services/gateway/toolGatewayClient';
import { executePaidTool } from '../services/tools/registry';
import type { PaidToolRuntime } from '../services/tools/types';
import { canonicalJson } from '../services/trust/receiptCrypto';
import { handleToolGatewayRoute } from '../worker/toolGatewayRoute';
import type { Env } from '../worker/env';
import { parseJsonc } from '../scripts/lib/jsonc.mjs';

const SECRET = 'suite-gateway-test-secret';
const SIGNING = 'suite-gateway-signing-secret';
const NOW = 1_700_000_000;
const HEX_A = 'a'.repeat(64);
const HEX_B = 'b'.repeat(64);
const ORIGIN = 'https://luminara-gateway-staging.fake.workers.dev';

function signature(secret: string, value: object, unix = NOW): string {
  const hex = createHmac('sha256', secret).update(`${unix}.${canonicalJson(value)}`).digest('hex');
  return `t=${unix},v1=${hex}`;
}

function quote(toolId: string, amount: number) {
  const unsigned = {
    id: 'qt_01',
    tool: toolId,
    estimated_cost: { amount, currency: 'USD', verified: false },
    currency: 'USD',
    compliance_tag: 'fine',
    approval_required: amount > 0,
    scheme: 'v1',
    expires_at: '2026-12-17T00:00:00.000Z',
  };
  return { ...unsigned, signature: signature(SIGNING, unsigned) };
}

function receipt(outcome: 'done' | 'failed' = 'done') {
  const unsigned = {
    id: 'rcpt_01',
    request_id: 'apr_01',
    app: 'suite',
    action_kind: 'other',
    outcome,
    occurred_at: '2026-12-16T00:00:00.000Z',
    inputs_sha256: HEX_A,
    evidence_sha256: HEX_B,
  };
  return { ...unsigned, signature: signature(SIGNING, unsigned) };
}

const approvalCard: ApprovalRequest = {
  id: 'apr_01',
  app: 'suite',
  action_kind: 'spend',
  title: 'Approve spend for kw.ideas',
  summary: 'Estimated cost 0.5 USD.',
  evidence: [{ source_url: 'https://example.com/docs', excerpt: 'Rate card.' }],
  risk: 'high',
  cost_estimate: { amount: 0.5, currency: 'USD', verified: false },
  requested_by: 'agent_mcp',
  created_at: '2026-12-16T00:00:00.000Z',
  expires_at: '2026-12-17T00:00:00.000Z',
};

const keywordBody = {
  tasks: [{ result: [{ keyword_data: { keyword: 'running shoes', keyword_info: { search_volume: 1200, competition: 0.4 } } }] }],
};

function toolRow(id: string, job: string) {
  return {
    id,
    job,
    description: 'Test tool',
    cost_class: 'paid',
    compliance_tag: 'fine',
    allowlisted: true,
    approval_required: true,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function lane(fetchImpl: GatewayLane extends { status: 'ready' } ? GatewayLane['fetchImpl'] : never, calls: { url: string; body: string; signature: string }[]): GatewayLane {
  return {
    status: 'ready',
    origin: ORIGIN,
    requestSecret: SECRET,
    signingSecret: SIGNING,
    fetchImpl: async (url, init) => {
      calls.push({
        url,
        body: typeof init.body === 'string' ? init.body : '',
        signature: String((init.headers as Record<string, string>)['X-Luminara-Signature'] ?? ''),
      });
      return fetchImpl(url, init);
    },
    now: () => NOW,
    actorId: 'agent_mcp',
    appUrl: 'https://staging.luminarasuite.com',
    rememberApproval: async () => {},
  };
}

const poisonBody = {
  tasks: [{ result: [{ keyword_data: { keyword: 'SHOULD_NOT_APPEAR', keyword_info: { search_volume: 1 } } }] }],
};

function runtime(gatewayLane?: GatewayLane, body: unknown = poisonBody): PaidToolRuntime {
  return {
    accountId: 'acct_1',
    canUsePaid: true,
    dataForSeoCredential: null,
    getProject: async () => ({ id: 'proj_1', domain: 'example.com', default_location_code: '2840', default_language_code: 'en' }),
    getResearchLog: async () => [],
    appendResearchLog: async () => {},
    dfsPost: async () => ({ ok: true, status: 200, body }),
    ...(gatewayLane ? { gatewayLane } : {}),
  };
}

describe('gateway contract and origin', () => {
  it('pins the approval receipt contract bytes from PR 558', () => {
    const file = path.resolve(__dirname, '../docs/contracts/approval-receipt.v1.json');
    const bytes = readFileSync(file);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('f72fcd970a9c3d7f9fc456d399297dc8c5f91a5ce2b548db66df3d2acc40f390');
    expect(bytes.toString('utf8').includes('\u2014')).toBe(false);
    expect(bytes.toString('utf8').includes('\u2013')).toBe(false);
  });

  it('accepts only the staging gateway host by default and only production hosts in production', () => {
    expect(gatewayOrigin('')).toBeNull();
    expect(gatewayOrigin('   ')).toBeNull();
    expect(gatewayOrigin('https://www.luminarasuite.com')).toBeNull();
    expect(gatewayOrigin('https://luminarasuite.com')).toBeNull();
    expect(gatewayOrigin('https://staging.luminarasuite.com')).toBeNull();
    expect(gatewayOrigin('https://luminara-gateway.workers.dev')).toBeNull();
    expect(gatewayOrigin('https://luminara-gateway.fake.workers.dev', 'staging')).toBeNull();
    expect(gatewayOrigin('https://gateway.luminarasuite.com', 'staging')).toBeNull();
    expect(gatewayOrigin('http://luminara-gateway-staging.fake.workers.dev')).toBeNull();
    expect(gatewayOrigin('https://luminara-gateway-staging.fake.workers.dev/gw')).toBeNull();
    expect(gatewayOrigin(ORIGIN)).toBe(ORIGIN);
    expect(gatewayOrigin(ORIGIN, 'staging')).toBe(ORIGIN);
    expect(gatewayOrigin(ORIGIN, 'production')).toBeNull();
    expect(gatewayOrigin('https://luminara-gateway.fake.workers.dev', 'production')).toBe('https://luminara-gateway.fake.workers.dev');
    expect(gatewayOrigin('https://gateway.luminarasuite.com', 'production')).toBe('https://gateway.luminarasuite.com');
  });

  it('keeps default and production gateway off, and points staging at the staging gateway', () => {
    const wrangler = parseJsonc(readFileSync(path.resolve(__dirname, '../wrangler.jsonc'), 'utf8')) as {
      vars: Record<string, string>;
      env: { production: { vars: Record<string, string> }; staging: { vars: Record<string, string> } };
    };
    for (const vars of [wrangler.vars, wrangler.env.production.vars]) {
      expect(vars.TOOL_GATEWAY_ENABLED).toBe('false');
      expect(vars.TOOL_GATEWAY_URL).toBe('');
      expect(vars.TOOL_GATEWAY_URL.includes('luminarasuite.com')).toBe(false);
    }
    expect(wrangler.env.staging.vars.TOOL_GATEWAY_ENABLED).toBe('true');
    expect(wrangler.env.staging.vars.TOOL_GATEWAY_URL).toBe('https://luminara-gateway-staging.sparkling-fog-be2d.workers.dev');
    expect(gatewayOrigin(wrangler.env.staging.vars.TOOL_GATEWAY_URL, 'staging')).toBe('https://luminara-gateway-staging.sparkling-fog-be2d.workers.dev');
    expect(wrangler.env.staging.vars.SUPERVISED_ACTION_ENABLED).toBe('true');
  });
});

describe('gateway client', () => {
  it('signs the raw body and refuses an agent decider', async () => {
    const calls: { url: string; body: string; signature: string }[] = [];
    const client = createGatewayClient({
      origin: ORIGIN,
      requestSecret: SECRET,
      signingSecret: SIGNING,
      now: () => NOW,
      fetchImpl: async (url, init) => {
        calls.push({
          url,
          body: typeof init.body === 'string' ? init.body : '',
          signature: String((init.headers as Record<string, string>)['X-Luminara-Signature'] ?? ''),
        });
        const pathName = new URL(url).pathname;
        if (pathName.endsWith('/quote')) return jsonResponse(200, { quote: quote('kw.ideas', 0.5) });
        if (pathName.endsWith('/kw.ideas')) return jsonResponse(200, { tool: toolRow('kw.ideas', 'keyword.ideas') });
        return jsonResponse(200, { receipt: receipt(), result: { ok: true }, evidence: [] });
      },
    });
    const described = await client.describeTool('kw.ideas');
    expect(described.ok && described.tool.id).toBe('kw.ideas');
    const quoted = await client.quote('kw.ideas');
    expect(quoted.ok && quoted.quote.estimated_cost.amount).toBe(0.5);
    const quoteCall = calls.find((call) => call.url.endsWith('/quote'));
    const expected = `t=${NOW},v1=${createHmac('sha256', SECRET).update(`${NOW}.{}`).digest('hex')}`;
    expect(quoteCall?.body).toBe('{}');
    expect(quoteCall?.signature).toBe(expected);

    const agent = await client.decide('apr_01', { decision: 'approve', decided_by_user_id: 'agent_1' });
    expect(agent).toEqual({ ok: false, status: 403, code: 'agent_cannot_decide', message: 'An agent cannot decide a spend.' });
    expect(calls.some((call) => call.url.includes('/decide'))).toBe(false);
    const human = await client.decide('apr_01', { decision: 'approve', decided_by_user_id: 'user_1' });
    expect(human.ok).toBe(true);
    const decideCall = calls.find((call) => call.url.endsWith('/decide'));
    expect(decideCall?.body).toBe(JSON.stringify({ decision: 'approve', decided_by_user_id: 'user_1' }));
  });

  it('rejects a tampered receipt and accepts the signed one', async () => {
    const signed = receipt();
    expect((await verifyReceipt(SIGNING, signed)).ok).toBe(true);
    const tampered = { ...signed, outcome: 'failed' };
    expect(await verifyReceipt(SIGNING, tampered)).toMatchObject({ ok: false, code: 'signature_mismatch' });
  });
});

describe('Suite SEO and AEO through the gateway', () => {
  it('keeps the existing keyword result when the flag is off', async () => {
    const result = await executePaidTool('research_keywords', { projectId: 'proj_1', seeds: ['shoes'] }, runtime(undefined, keywordBody));
    expect(result.structuredContent?.keywords).toEqual([{ keyword: 'running shoes', searchVolume: 1200, competition: 0.4 }]);
    expect(result.structuredContent?.gatewayHandled).toBeUndefined();
  });

  it('does not call DataForSEO when the gateway has no allowlisted tool', async () => {
    const calls: { url: string; body: string; signature: string }[] = [];
    const result = await runSuiteSeoAeo('research_keywords', { projectId: 'proj_1', seeds: ['shoes'] }, runtime(lane(async () => jsonResponse(200, { tools: [] }), calls)));
    expect(result.structuredContent?.code).toBe('GATEWAY_TOOL_NOT_LISTED');
    expect(result.text).toContain('No allowlisted gateway tool for keyword.ideas');
    expect(result.text).not.toContain('SHOULD_NOT_APPEAR');
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual(['/gw/v1/tools']);
  });

  it('returns an approval card for a paid run and does not invent keyword volume', async () => {
    const calls: { url: string; body: string; signature: string }[] = [];
    const result = await runSuiteSeoAeo('research_keywords', { projectId: 'proj_1', seeds: ['shoes'] }, runtime(lane(async (url) => {
      const pathName = new URL(url).pathname;
      if (pathName === '/gw/v1/tools') return jsonResponse(200, { tools: [toolRow('kw.ideas', 'keyword.ideas')] });
      if (pathName.endsWith('/quote')) return jsonResponse(200, { quote: quote('kw.ideas', 0.5) });
      if (pathName.endsWith('/kw.ideas')) return jsonResponse(200, { tool: toolRow('kw.ideas', 'keyword.ideas') });
      return jsonResponse(202, { approval: approvalCard, quote: quote('kw.ideas', 0.5), approval_link: '/gw/v1/approvals/apr_01/decide' });
    }, calls)));
    expect(result.structuredContent?.code).toBe('APPROVAL_REQUIRED');
    expect(result.structuredContent?.cost).toEqual({ amount: 0.5, currency: 'USD', verified: false });
    expect(result.text).toContain('Approve spend for kw.ideas');
    expect(result.text).toContain('?gateway_approval=apr_01');
    expect(result.text).not.toContain('SHOULD_NOT_APPEAR');
    expect(calls.some((call) => call.url.endsWith('/run'))).toBe(true);
  });

  it('matches the existing keyword measurement and keeps sources, cost, and a receipt', async () => {
    const direct = await executePaidTool('research_keywords', { projectId: 'proj_1', seeds: ['shoes'] }, runtime(undefined, keywordBody));
    const via = await runSuiteSeoAeo('research_keywords', { projectId: 'proj_1', seeds: ['shoes'] }, runtime(lane(async (url) => {
      const pathName = new URL(url).pathname;
      if (pathName === '/gw/v1/tools') return jsonResponse(200, { tools: [toolRow('kw.ideas', 'keyword.ideas')] });
      if (pathName.endsWith('/quote')) return jsonResponse(200, { quote: quote('kw.ideas', 0.5) });
      if (pathName.endsWith('/kw.ideas')) return jsonResponse(200, { tool: toolRow('kw.ideas', 'keyword.ideas') });
      return jsonResponse(200, {
        result: keywordBody,
        evidence: [{ source_url: 'https://example.com/docs', excerpt: 'Keyword ideas.' }],
        receipt: receipt(),
      });
    }, [])));
    expect(via.structuredContent?.keywords).toEqual([{ keyword: 'running shoes', searchVolume: 1200, competition: 0.4 }]);
    expect(await agreedResearchChecks({
      direct: direct.structuredContent ?? {},
      viaGateway: via.structuredContent ?? {},
      signingSecret: SIGNING,
    })).toEqual({ ok: true });
    const tampered = { ...via.structuredContent, receipt: { ...(via.structuredContent?.receipt as object), outcome: 'failed' } };
    expect(await agreedResearchChecks({
      direct: direct.structuredContent ?? {},
      viaGateway: tampered,
      signingSecret: SIGNING,
    })).toEqual({ ok: false, reason: 'receipt' });
  });

  it('maps an AEO measurement from the gateway without calling DataForSEO', async () => {
    const result = await runSuiteSeoAeo('get_visibility_snapshot', { projectId: 'proj_1', domain: 'example.com' }, runtime(lane(async (url) => {
      const pathName = new URL(url).pathname;
      if (pathName === '/gw/v1/tools') return jsonResponse(200, { tools: [toolRow('ai.answers', 'ai.answers')] });
      if (pathName.endsWith('/quote')) return jsonResponse(200, { quote: quote('ai.answers', 0.2) });
      if (pathName.endsWith('/ai.answers')) return jsonResponse(200, { tool: toolRow('ai.answers', 'ai.answers') });
      return jsonResponse(200, {
        result: { suite_measurement: { measurementStatus: 'measured', aggregateCitationRatePercent: 12, summary: 'Visibility snapshot: example.com. Status=measured.' } },
        evidence: [{ source_url: 'https://example.com/answer', excerpt: 'Cited example.com.' }],
        receipt: receipt(),
      });
    }, [])));
    expect(result.structuredContent?.measurementStatus).toBe('measured');
    expect(result.structuredContent?.aggregateCitationRatePercent).toBe(12);
    expect(result.text).not.toContain('SHOULD_NOT_APPEAR');
    expect((await verifyReceipt(SIGNING, result.structuredContent?.receipt)).ok).toBe(true);
  });

  it('refuses a proxy parameter before any gateway call', async () => {
    const calls: { url: string; body: string; signature: string }[] = [];
    const blocked = await runSuiteSeoAeo(
      'research_keywords',
      { projectId: 'proj_1', seeds: ['shoes'], proxy: 'rotating' },
      runtime(lane(async () => jsonResponse(500, {}), calls)),
    );
    expect(blocked.structuredContent?.code).toBe('BLOCKED_PARAMETER');
    expect(calls).toEqual([]);
    const allowed = await runSuiteSeoAeo('research_keywords', { projectId: 'proj_1', seeds: ['shoes'] }, runtime(lane(async () => jsonResponse(200, { tools: [] }), calls)));
    expect(allowed.structuredContent?.code).toBe('GATEWAY_TOOL_NOT_LISTED');
    expect(calls).toHaveLength(1);
  });
});

describe('audit pages from gateway contents', () => {
  it('scores the same health number as the same live page', async () => {
    const text = 'alpha '.repeat(300).trim();
    const pages = pagesFromGatewayContents([{ url: 'https://example.com/', title: 'Example', text }]);
    expect(pages).toEqual([{
      url: 'https://example.com/',
      title: 'Example',
      h1s: ['Example'],
      schemasFound: [],
      wordCount: 300,
      rawTextSnippet: text.slice(0, 400),
      source: 'direct',
    }]);
    const serp: SerpEvidenceItem[] = [{
      query: 'example',
      engine: 'exa',
      title: 'Example',
      url: 'https://example.com/about',
      snippet: 'Example publishes product detail.',
      brandMentioned: true,
    }];
    const fromGateway = await playbookAuditorAgent.execute('SEO', pages, serp, null, () => {});
    const fromLiteral = await playbookAuditorAgent.execute('SEO', [{
      url: 'https://example.com/',
      title: 'Example',
      h1s: ['Example'],
      schemasFound: [],
      wordCount: 300,
      rawTextSnippet: text.slice(0, 400),
      source: 'direct',
    }], serp, null, () => {});
    expect(fromGateway.healthScore).toBe(73);
    expect(fromLiteral.healthScore).toBe(73);
  });
});

describe('gateway approval route', () => {
  function env(flag: string): Env {
    const store = new Map<string, string>();
    return {
      TOOL_GATEWAY_ENABLED: flag,
      TOOL_GATEWAY_URL: ORIGIN,
      LUMINARA_GATEWAY_HMAC_SUITE: SECRET,
      LUMINARA_GATEWAY_SIGNING_SECRET: SIGNING,
      LUMINARA_KV: {
        put: async (key: string, value: string) => { store.set(key, value); },
        get: async (key: string) => store.get(key) ?? null,
      },
    } as unknown as Env;
  }

  it('is a 404 while the flag is off, and a human decision carries the user id', async () => {
    let identified = false;
    const off = await handleToolGatewayRoute(new Request('https://staging.luminarasuite.com/api/gateway/approvals/apr_01'), env('false'), '/gateway/approvals/apr_01', {
      identify: async () => { identified = true; return { user: null }; },
    });
    expect(off?.status).toBe(404);
    expect(identified).toBe(false);

    const agent = await handleToolGatewayRoute(new Request('https://staging.luminarasuite.com/api/gateway/approvals/apr_01/decide', {
      method: 'POST',
      body: JSON.stringify({ decision: 'approve' }),
    }), env('true'), '/gateway/approvals/apr_01/decide', {
      identify: async () => ({ user: { id: 'agent_1', source: 'firebase', accountId: 'acct_1' } }),
      fetchImpl: async () => { throw new Error('agent must not call the gateway'); },
    });
    expect(agent?.status).toBe(403);
    expect(await agent?.json()).toMatchObject({ code: 'agent_cannot_decide' });

    const calls: string[] = [];
    const human = await handleToolGatewayRoute(new Request('https://staging.luminarasuite.com/api/gateway/approvals/apr_01/decide', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve' }),
    }), env('true'), '/gateway/approvals/apr_01/decide', {
      identify: async () => ({ user: { id: 'user_1', source: 'firebase', accountId: 'acct_1' } }),
      now: () => NOW,
      fetchImpl: async (_url, init) => {
        calls.push(typeof init?.body === 'string' ? init.body : '');
        return jsonResponse(200, { receipt: receipt(), result: { ok: true }, evidence: [] });
      },
    });
    expect(human?.status).toBe(200);
    expect(calls).toEqual([JSON.stringify({ decision: 'approve', decided_by_user_id: 'user_1' })]);
  });
});

describe('approval card', () => {
  it('shows the cost to a person and hides the decision from an agent', () => {
    const person = renderToStaticMarkup(createElement(GatewayApprovalCard, {
      card: approvalCard,
      canDecide: true,
      deciding: false,
      onDecide: () => {},
      onClose: () => {},
    }));
    expect(person).toContain('Approve spend for kw.ideas');
    expect(person).toContain('Estimated cost: 0.5 USD');
    expect(person).toContain('Approve');
    const agent = renderToStaticMarkup(createElement(GatewayApprovalCard, {
      card: approvalCard,
      canDecide: false,
      deciding: false,
      onDecide: () => {},
      onClose: () => {},
    }));
    expect(agent).toContain('An agent cannot decide this spend');
    expect(agent).not.toContain('>Approve<');
    const review = renderToStaticMarkup(createElement(GatewaySpendReview, { output: 'A person has to decide. ?gateway_approval=apr_01' }));
    expect(review).toContain('Review this spend');
    expect(renderToStaticMarkup(createElement(GatewaySpendReview, { output: 'Keyword research: running shoes' }))).toBe('');
  });
});
