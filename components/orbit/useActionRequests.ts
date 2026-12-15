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

const ROW_STATUSES = ['pending', 'approved', 'denied', 'consumed'];
const ROW_KINDS = ['tool', 'budget_override'];

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The Worker's list, checked row by row: a row that is not usable is dropped. */
export function parseRequestRows(raw: unknown): ActionRequestRow[] {
  return Array.isArray(raw) ? raw.flatMap((r) => parseRequestRow(r) ?? []) : [];
}

/** One row of the Worker's list, checked. Null when it is not usable, so the row is dropped. */
export function parseRequestRow(raw: unknown): ActionRequestRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id || typeof r.tool_name !== 'string' || !r.tool_name) return null;
  if (typeof r.status !== 'string' || !ROW_STATUSES.includes(r.status)) return null;
  if (typeof r.kind !== 'string' || !ROW_KINDS.includes(r.kind)) return null;
  if (!isTime(r.expires_at) || !isTime(r.created_at)) return null;
  return {
    id: r.id,
    project_id: typeof r.project_id === 'string' ? r.project_id : null,
    tool_name: r.tool_name,
    status: r.status as ActionRequestRow['status'],
    kind: r.kind as ActionRequestRow['kind'],
    expires_at: r.expires_at,
    created_at: r.created_at,
  };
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
      setRows(parseRequestRows(body?.requests));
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
