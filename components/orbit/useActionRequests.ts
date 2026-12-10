import { useCallback, useEffect, useState } from 'react';
import { apiBase, workerFetchWithAuthRetry } from '../../services/apiClient';

/**
 * The account's agent action requests for Orbit's Inbox (from PR #398's Review inbox).
 * Read only: approving and declining go through the existing McpApprovalDialog, which shows
 * the Worker's own wording of what approving does.
 */

/** One row of GET /api/mcp-action-requests (worker/mcpGovernance.ts ActionRequestRow, minus the user id). */
export interface ActionRequestRow {
  id: string;
  project_id: string | null;
  tool_name: string;
  status: 'pending' | 'approved' | 'denied' | 'consumed';
  kind: 'tool' | 'budget_override';
  expires_at: number;
  created_at: number;
}

const POLL_MS = 60_000;

const ACTION_QUESTIONS: Record<string, string> = {
  prepare_cms_mcp_call: 'Prepare a change to your website?',
  browse_goal: 'Let the hosted browser carry out a goal on your site?',
  browse_close: 'Close a hosted browser session?',
  decide_booking_signoff: 'Decide on a proposed appointment?',
};

/** The action as a question to the owner. Unknown tools fall back to their name. */
export function actionQuestion(row: Pick<ActionRequestRow, 'tool_name'>): string {
  return ACTION_QUESTIONS[row.tool_name] ?? `Run “${row.tool_name.replace(/_/g, ' ').trim()}” once?`;
}

export function isOpen(row: Pick<ActionRequestRow, 'status' | 'expires_at'>, now = Date.now()): boolean {
  return row.status === 'pending' && row.expires_at > now;
}

/** Open requests, refreshed every minute, on focus, and when `refresh` is called. */
export function useActionRequests(signedIn: boolean) {
  const [rows, setRows] = useState<ActionRequestRow[]>([]);
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');

  const refresh = useCallback(async () => {
    if (!signedIn) return;
    setState((s) => (s === 'ready' ? s : 'loading'));
    try {
      const res = await workerFetchWithAuthRetry(`${apiBase()}/api/mcp-action-requests?limit=50`);
      const body = res.ok ? await res.json() : null;
      setRows(Array.isArray(body?.requests) ? body.requests : []);
      setState(res.ok ? 'ready' : 'error');
    } catch {
      setState('error');
    }
  }, [signedIn]);

  useEffect(() => {
    if (!signedIn) {
      setRows([]);
      setState('idle');
      return;
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [signedIn, refresh]);

  // Budget overrides are decided where the run asked for them, as in PR #398's Review inbox.
  return { open: rows.filter((r) => r.kind === 'tool' && isOpen(r)), state, refresh };
}
