/**
 * The confirm step follows the action type the server sends (actionTypeForRequest), tool by tool.
 */
import { describe, expect, it } from 'vitest';
import { TOOL_ACTION_TYPES, actionTypeForRequest } from '../worker/mcpActionMap';
import { needsConfirm } from '../components/orbit/orbitDecisions';

const confirmFor = (tool: string, argsJson = '{}') => needsConfirm(actionTypeForRequest(tool, argsJson));

describe('confirm step per real tool', () => {
  it('every mapped tool confirms unless its type is read or draft', () => {
    const tools = Object.entries(TOOL_ACTION_TYPES);
    expect(tools.length).toBeGreaterThan(55);
    for (const [tool, type] of tools) {
      expect(confirmFor(tool), `${tool} (${type})`).toBe(type !== 'read' && type !== 'draft');
    }
  });

  it('the tools that act on a site or decide something confirm', () => {
    for (const tool of ['prepare_cms_mcp_call', 'browse_goal', 'browse_close', 'decide_booking_signoff']) {
      expect(confirmFor(tool), tool).toBe(true);
    }
  });

  it('the paid lookups confirm', () => {
    for (const tool of ['get_domain_overview', 'get_serp_results', 'get_backlinks_overview', 'get_visibility_snapshot', 'get_pagespeed_summary']) {
      expect(confirmFor(tool), tool).toBe(true);
    }
  });

  it('a plain read takes one tap', () => {
    expect(confirmFor('get_project_context')).toBe(false);
  });

  it('browser_extract_recipe confirms when its arguments save a recipe, and when they do not parse', () => {
    expect(confirmFor('browser_extract_recipe')).toBe(false);
    expect(confirmFor('browser_extract_recipe', JSON.stringify({ save_recipe: true }))).toBe(true);
    expect(confirmFor('browser_extract_recipe', JSON.stringify({ repair: true }))).toBe(true);
    expect(confirmFor('browser_extract_recipe', '{not json')).toBe(true);
  });

  it('a tool the map does not know confirms', () => {
    expect(confirmFor('brand_new_tool')).toBe(true);
  });
});
