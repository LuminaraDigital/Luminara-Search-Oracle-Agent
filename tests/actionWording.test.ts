/**
 * One wording for every action: each tool that can ask for approval has its own words, and the
 * feed, Telegram and the desktop tray name the same teammate for the same tool.
 */
import { describe, expect, it } from 'vitest';
import { listMcpToolCatalogue } from '../worker/mcpServer';
import { governanceFor } from '../worker/mcpGovernance';
import { actionTypeFor } from '../worker/mcpActionMap';
import { actionWording, hasActionWording, teammateForTool } from '../services/orbit/actionWording';
import { buildActivityCards } from '../worker/orbitActivityFeed';
import { buildApprovalCard } from '../worker/mcpApprovalCard';
import { needsYouState } from '../services/orbit/desktopBridge';
import type { ActionRequestRow } from '../components/orbit/useActionRequests';

const REQ = '3f1c9a52-8d4e-4b7a-9c1e-0a1b2c3d4e5f';
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const catalogue = listMcpToolCatalogue({ includeCrmBridge: true });

/** A tool asks when it is destructive, or when its type is publish, spend, send or delete (they ask by default). Read and draft tools may use the fallback. */
const canAsk = (name: string) => governanceFor(name).risk === 'destructive' || ['publish', 'spend', 'send', 'delete'].includes(actionTypeFor(name) ?? 'publish');

describe('action wording', () => {
  it('has its own words for every catalogue tool that can ask for approval', () => {
    const asking = catalogue.map((t) => t.name).filter(canAsk);
    expect(asking.length).toBeGreaterThan(8);
    expect(asking.filter((name) => !hasActionWording(name))).toEqual([]);
  });

  it('gives each tool a label, a question and a teammate', () => {
    for (const name of catalogue.map((t) => t.name).filter(canAsk)) {
      const w = actionWording(name);
      expect(w.label, name).toMatch(/^[a-z]/);
      expect(w.label, name).not.toMatch(/[._]|\.$/);
      expect(w.question, name).toMatch(/^[A-Z].*\?$/);
      expect(w.teammate, name).toBeTruthy();
    }
  });

  it('uses one fallback for an unknown tool', () => {
    expect(actionWording('some_new_tool')).toEqual({ label: 'run some new tool', question: 'Run “some new tool” once?', teammate: 'Luminara' });
    expect(actionWording('').label).toBe('run a tool');
    expect(actionWording('constructor').label).toBe('run constructor');
  });

  it('names the same teammate in the feed, the MCP card and the desktop tray', () => {
    for (const name of [...catalogue.map((t) => t.name), 'unknown_tool']) {
      const feed = buildActivityCards({
        now: NOW,
        limit: 5,
        approvals: [{ id: REQ, tool_name: name, status: 'pending', expires_at: NOW + 60_000, created_at: NOW - 1000, domain: 'acme.io' }],
        runningRuns: [],
        finishedRuns: [],
        decisions: [],
        assets: [],
        toolInfo: () => ({ risk: 'destructive' }),
      }).cards[0];
      const card = buildApprovalCard({ requestId: REQ, toolName: name, actionType: 'publish', domain: 'acme.io', destructive: true, paid: false, expiresAt: NOW + 60_000, now: NOW });
      const row = { id: REQ, project_id: null, tool_name: name, status: 'pending', kind: 'tool', expires_at: NOW + 60_000, created_at: NOW - 1000 } as ActionRequestRow;
      const tray = needsYouState([row]).items[0];
      const expected = teammateForTool(name);
      expect(feed.kind === 'approval' && feed.teammate, name).toBe(expected);
      expect(card?.teammate, name).toBe(expected);
      expect(tray.teammate, name).toBe(expected);
    }
  });
});
