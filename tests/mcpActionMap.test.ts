/**
 * Every MCP tool has exactly one action type (Track TM3). A tool added to the catalogue without a
 * mapping fails here, so there is no silent default.
 */
import { describe, expect, it } from 'vitest';
import { listMcpToolCatalogue } from '../worker/mcpServer';
import { governanceFor } from '../worker/mcpGovernance';
import { TOOL_ACTION_TYPES, actionTypeFor } from '../worker/mcpActionMap';
import { ACTION_TYPES, NEVER_ALLOW } from '../services/orbit/actionRules';

const catalogue = listMcpToolCatalogue({ includeCrmBridge: true });

describe('tool to action type map', () => {
  it('maps every tool in the catalogue, CRM bridge tools included', () => {
    expect(catalogue.length).toBeGreaterThan(55);
    const missing = catalogue.map((t) => t.name).filter((name) => actionTypeFor(name) === null);
    expect(missing).toEqual([]);
  });

  it('has no entry for a tool that does not exist (a renamed tool must not keep a stale entry)', () => {
    const names = new Set(catalogue.map((t) => t.name));
    expect(Object.keys(TOOL_ACTION_TYPES).filter((name) => !names.has(name))).toEqual([]);
  });

  it('gives every tool one of the six types', () => {
    for (const tool of catalogue) {
      expect(ACTION_TYPES, tool.name).toContain(actionTypeFor(tool.name));
    }
  });

  it('does not answer for a tool it does not know, and ignores inherited object keys', () => {
    expect(actionTypeFor('not_a_real_tool')).toBeNull();
    expect(actionTypeFor('constructor')).toBeNull();
    expect(actionTypeFor('__proto__')).toBeNull();
  });

  it('never maps a destructive tool to read or draft', () => {
    for (const tool of catalogue) {
      if (governanceFor(tool.name).risk !== 'destructive') continue;
      expect(NEVER_ALLOW, tool.name).toContain(actionTypeFor(tool.name));
    }
  });

  it('puts every tool that spends paid credits under spend, or send when it acts on another site', () => {
    for (const tool of catalogue.filter((t) => t.creditClass === 'paid')) {
      expect(['spend', 'send'], tool.name).toContain(actionTypeFor(tool.name));
    }
  });

  it('uses all six types', () => {
    const used = new Set(Object.values(TOOL_ACTION_TYPES));
    expect([...used].sort()).toEqual([...ACTION_TYPES].sort());
  });
});
