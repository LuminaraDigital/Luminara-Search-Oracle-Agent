/**
 * Directory review gate for ChatGPT, Codex, and Cursor Marketplace.
 * Every listed MCP tool needs a description, boolean hints, and a described input schema.
 */
import { describe, expect, it } from 'vitest';
import { handleMcpRequest, listMcpToolCatalogue } from '../worker/mcpServer';
import { MCP_INSTRUCTIONS } from '../worker/mcpProtocol';
import type { Env } from '../worker/env';
import type { HostedIdentity, McpCredential } from '../worker/userTypes';
import { createSqliteD1 } from './helpers/sqliteD1';

const BANNED_JARGON = [
  'ClaimLedger',
  'W5',
  'Engineering Brief',
  'Agent Habitat',
  'Luminara Dreaming',
  'bi-temporal',
] as const;

const DASHES = ['\u2014', '\u2013'] as const;

type SchemaNode = {
  description?: unknown;
  properties?: Record<string, SchemaNode>;
  items?: SchemaNode | SchemaNode[];
  anyOf?: SchemaNode[];
  oneOf?: SchemaNode[];
  allOf?: SchemaNode[];
  additionalProperties?: unknown;
};

function missingDescriptions(schema: unknown, path: string, missing: string[]): void {
  if (!schema || typeof schema !== 'object') return;
  const node = schema as SchemaNode;
  if (node.properties && typeof node.properties === 'object') {
    for (const [key, value] of Object.entries(node.properties)) {
      const next = `${path}.${key}`;
      const description = value && typeof value === 'object' ? value.description : undefined;
      if (typeof description !== 'string' || !description.trim()) missing.push(next);
      missingDescriptions(value, next, missing);
    }
  }
  if (node.items) {
    if (Array.isArray(node.items)) {
      node.items.forEach((item, index) => missingDescriptions(item, `${path}[${index}]`, missing));
    } else {
      missingDescriptions(node.items, `${path}[]`, missing);
    }
  }
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    const group = node[key];
    if (Array.isArray(group)) {
      group.forEach((entry, index) => missingDescriptions(entry, `${path}.${key}[${index}]`, missing));
    }
  }
  if (node.additionalProperties && typeof node.additionalProperties === 'object') {
    missingDescriptions(node.additionalProperties, `${path}.*`, missing);
  }
}

function collectCopy(schema: unknown, into: string[]): void {
  if (!schema || typeof schema !== 'object') return;
  const node = schema as SchemaNode;
  if (typeof node.description === 'string') into.push(node.description);
  if (node.properties) {
    for (const value of Object.values(node.properties)) collectCopy(value, into);
  }
  if (node.items) {
    if (Array.isArray(node.items)) node.items.forEach((item) => collectCopy(item, into));
    else collectCopy(node.items, into);
  }
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    node[key]?.forEach((entry) => collectCopy(entry, into));
  }
  if (node.additionalProperties && typeof node.additionalProperties === 'object') {
    collectCopy(node.additionalProperties, into);
  }
}

describe('MCP directory readiness', () => {
  const tools = listMcpToolCatalogue({ includeCrmBridge: true });

  it('gives every tool a description and boolean readOnlyHint, destructiveHint, and openWorldHint', () => {
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(tool.description.trim(), tool.name).not.toBe('');
      expect(typeof tool.annotations.readOnlyHint, tool.name).toBe('boolean');
      expect(typeof tool.annotations.destructiveHint, tool.name).toBe('boolean');
      expect(typeof tool.annotations.openWorldHint, tool.name).toBe('boolean');
    }
  });

  it('describes every input schema property on every tool', () => {
    const missing: string[] = [];
    for (const tool of tools) missingDescriptions(tool.inputSchema, tool.name, missing);
    expect(missing).toEqual([]);
  });

  it('keeps internal jargon and em or en dashes out of tool copy and MCP_INSTRUCTIONS', () => {
    const blobs = [MCP_INSTRUCTIONS, ...tools.map((tool) => tool.description)];
    for (const tool of tools) collectCopy(tool.inputSchema, blobs);
    for (const blob of blobs) {
      for (const phrase of BANNED_JARGON) {
        expect(blob.includes(phrase), `${phrase} in: ${blob}`).toBe(false);
      }
      for (const dash of DASHES) {
        expect(blob.includes(dash), `dash in: ${blob}`).toBe(false);
      }
    }
  });

  it('marks additive writes as non-destructive and keeps deletes, overwrites, and paid mutations destructive', () => {
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool.annotations.destructiveHint]));
    for (const name of [
      'create_project',
      'save_report',
      'ingest_enquiry',
      'propose_booking_slots',
      'mark_project_action_done',
      'ack_project_alert',
      'create_dev_ticket_from_finding',
      'mint_habitat_token',
      'memory_vault_snapshot',
      'connect_connector',
      'browse_close',
      'dream_consolidate',
    ]) {
      expect(byName[name], name).toBe(false);
    }
    for (const name of [
      'memory_forget',
      'disconnect_connector',
      'decide_booking_signoff',
      'prepare_cms_mcp_call',
      'browse_act',
      'browse_goal',
      'update_project_context',
      'set_project_monitor',
      'memory_remember',
      'review_dream_proposal',
      'research_keywords',
    ]) {
      expect(byName[name], name).toBe(true);
    }
  });
});

describe('call_connector_tool directory opt-out', () => {
  const user: HostedIdentity = {
    id: 'dir-user',
    source: 'firebase',
    accountId: 'acct_dir',
  } as HostedIdentity;
  const oauth: McpCredential = { kind: 'oauth', id: null, scopes: ['mcp:free'], clientId: 'client-1' };

  function makeEnv(hide?: string): Env {
    return {
      ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
      LUMINARA_KV: {
        get: async () => null,
        put: async () => undefined,
        delete: async () => undefined,
      } as unknown as KVNamespace,
      DB: createSqliteD1(),
      WEBAPP_URL: 'https://luminarasuite.com/',
      ALLOWED_ORIGINS: 'https://luminarasuite.com',
      MCP_HIDE_CONNECTOR_EXECUTOR: hide,
    } as Env;
  }

  async function listNames(env: Env): Promise<string[]> {
    const res = await handleMcpRequest(
      new Request('https://luminarasuite.com/api/mcp', {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      env,
      user,
      oauth,
    );
    const body = (await res.json()) as { result: { tools: Array<{ name: string }> } };
    return body.result.tools.map((tool) => tool.name);
  }

  it('lists call_connector_tool for OAuth by default, and hides it when MCP_HIDE_CONNECTOR_EXECUTOR is true', async () => {
    expect(await listNames(makeEnv())).toContain('call_connector_tool');
    expect(await listNames(makeEnv('true'))).not.toContain('call_connector_tool');
  });

  it('refuses call_connector_tool when the directory hide flag is on', async () => {
    const res = await handleMcpRequest(
      new Request('https://luminarasuite.com/api/mcp', {
        method: 'POST',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'call_connector_tool', arguments: { connectorId: 'c1', toolName: 'ping' } },
        }),
      }),
      makeEnv('true'),
      user,
      oauth,
    );
    const body = (await res.json()) as { result?: { isError?: boolean; structuredContent?: { code?: string } } };
    expect(body.result?.isError).toBe(true);
    expect(body.result?.structuredContent?.code).toBe('TOOL_NOT_FOUND');
  });
});
