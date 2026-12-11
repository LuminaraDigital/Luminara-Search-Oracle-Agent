/**
 * What the app reads from GET /api/mcp-action-requests is checked row by row: a bad row is dropped
 * and never reaches the screen.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { parseRequestRow, parseRequestRows } from '../components/orbit/useActionRequests';

const good = { id: 'a', project_id: null, tool_name: 'browse_goal', status: 'pending', kind: 'tool', expires_at: Date.now() + 60_000, created_at: 1 };

// The shell reads the checked list; this test feeds it what the hook would hold after parsing.
let served: unknown = [];
vi.mock('../components/orbit/useActionRequests', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../components/orbit/useActionRequests')>();
  return { ...actual, useActionRequests: () => ({ open: actual.parseRequestRows(served), state: 'ready', refresh: async () => {} }) };
});

describe('parseRequestRow', () => {
  it('keeps a good row and drops any row that is not usable', () => {
    expect(parseRequestRow(good)).toEqual(good);
    expect(parseRequestRow({ ...good, project_id: 7 })).toEqual({ ...good, project_id: null });
    for (const bad of [null, 'x', 5, [], { ...good, tool_name: undefined }, { ...good, id: '' }, { ...good, status: 'nope' }, { ...good, kind: 'other' }, { ...good, expires_at: 'x' }, { ...good, created_at: NaN }]) {
      expect(parseRequestRow(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('parseRequestRows keeps the good rows around a bad one, and reads a non-list as empty', () => {
    expect(parseRequestRows([good, { ...good, tool_name: undefined }, { ...good, id: 'b' }]).map((r) => r.id)).toEqual(['a', 'b']);
    expect(parseRequestRows(undefined)).toEqual([]);
    expect(parseRequestRows({ requests: [] })).toEqual([]);
  });
});

describe('the shell with a bad row from the server', () => {
  it('does not throw, and shows only the good rows', async () => {
    served = [good, { ...good, id: 'bad', tool_name: undefined }, { id: 'bad2' }];
    const { OrbitShell } = await import('../components/orbit/OrbitShell');
    const html = renderToStaticMarkup(createElement(OrbitShell, {
      dna: null, accountLabel: null, onOpenClassic: () => {}, onLeaveOrbit: () => {}, onSignOut: () => {}, stage: true,
    }));
    expect(html.match(/class="ob-card ob-decision/g)).toHaveLength(1);
    expect(html).toContain('Let the hosted browser carry out a goal');
  });
});
