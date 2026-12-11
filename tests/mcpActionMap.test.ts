/**
 * Every MCP tool has exactly one action type (Track TM3). A tool added to the catalogue without a
 * mapping fails here, so there is no silent default.
 */
import { describe, expect, it } from 'vitest';
import { declaredKeysOf, listMcpToolCatalogue } from '../worker/mcpServer';
import { governanceFor } from '../worker/mcpGovernance';
import { TOOL_ACTION_TYPES, actionTypeFor, actionTypeForCall, actionTypeForRequest, schemaKeys } from '../worker/mcpActionMap';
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

  it('declaredKeysOf reads the input schema: the keys of a real tool, none for an unknown name', () => {
    expect(declaredKeysOf('browser_extract_recipe')).toEqual(expect.arrayContaining(['save_recipe', 'repair']));
    expect(declaredKeysOf('whoami')).toEqual([]);
    expect(declaredKeysOf('not_a_real_tool')).toEqual([]);
    expect(schemaKeys(undefined)).toEqual([]);
    expect(schemaKeys({ properties: 'not an object' })).toEqual([]);
    expect(schemaKeys({ properties: { a: {}, b: {} } })).toEqual(['a', 'b']);
  });

  it('browser_extract_recipe is publish for a save, a repair, an undeclared argument or unreadable arguments, and draft otherwise', () => {
    const keys = declaredKeysOf('browser_extract_recipe');
    expect(actionTypeForCall('browser_extract_recipe', {}, keys)).toBe('draft');
    expect(actionTypeForCall('browser_extract_recipe', { save_recipe: true }, keys)).toBe('publish');
    expect(actionTypeForCall('browser_extract_recipe', { repair: true }, keys)).toBe('publish');
    expect(actionTypeForCall('browser_extract_recipe', { surprise: 1 }, keys)).toBe('publish');
    expect(actionTypeForRequest('browser_extract_recipe', '{broken', keys)).toBe('publish');
    expect(actionTypeForRequest('whoami', '{broken', [])).toBe('read');
    expect(actionTypeForRequest('not_a_real_tool', '{broken', [])).toBe('publish');
  });
});
