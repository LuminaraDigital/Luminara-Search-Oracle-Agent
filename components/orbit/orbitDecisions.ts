/**
 * Orbit decision cards (Track TM1.5): the rules and calls behind "Ship it", "Show me first" and
 * "Not this one" on Home. They use the same routes as the approval dialog
 * (GET /api/mcp-action-requests/:id, POST .../approve and .../deny); nothing new on the Worker.
 */
import { apiBase, workerFetchWithAuthRetry } from '../../services/apiClient';

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** Read-only or draft-only tools. Everything else (publish, spend, send, delete, act on a site) needs the confirm step. */
const ONE_TAP_TOOL = /^(get|list|ask|draft|classify|memory_recall|memory_timeline)(_|$)/;
const ALWAYS_CONFIRM = /publish|spend|send|delete|remove|purchase|pay|post|push|charge|refund|transfer/;

/** True when approving needs a button naming the target and then a confirm step. Unknown tools do. */
export function needsConfirm(toolName: string): boolean {
  const name = toolName.toLowerCase();
  if (ALWAYS_CONFIRM.test(name)) return true;
  return !ONE_TAP_TOOL.test(name);
}

/** What the request acts on, in the owner's words: the site, or the action's plain name. */
export function decisionTarget(detail: { domain: string | null; toolName: string } | null, toolName: string): string {
  return detail?.domain || toolName.replace(/_/g, ' ').trim() || 'this';
}

/** GET /api/mcp-action-requests/:id, as the worker returns it. */
export interface RequestDetail {
  id: string;
  toolName: string;
  domain: string | null;
  consequence: string;
  /** Too long to read in full: it can only be denied. */
  argsTruncated: boolean;
  status: 'pending' | 'approved' | 'denied' | 'consumed';
  expiresAt: number;
}

export type DetailLoad =
  | { kind: 'ready'; detail: RequestDetail }
  | { kind: 'notFound' }
  | { kind: 'signedOut' }
  | { kind: 'error' };

function path(id: string): string {
  return `${apiBase()}/api/mcp-action-requests/${encodeURIComponent(id)}`;
}

export async function loadDetail(id: string, fetcher: Fetcher = workerFetchWithAuthRetry): Promise<DetailLoad> {
  try {
    const res = await fetcher(path(id));
    if (res.status === 404) return { kind: 'notFound' };
    if (res.status === 401) return { kind: 'signedOut' };
    const body = res.ok ? await res.json() : null;
    return body?.request ? { kind: 'ready', detail: body.request as RequestDetail } : { kind: 'error' };
  } catch {
    return { kind: 'error' };
  }
}

export type DecisionResult = 'approved' | 'denied' | 'conflict' | 'tooLong' | 'signedOut' | 'error';

export async function sendDecision(id: string, decision: 'approve' | 'deny', fetcher: Fetcher = workerFetchWithAuthRetry): Promise<DecisionResult> {
  try {
    const res = await fetcher(`${path(id)}/${decision}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) return decision === 'approve' ? 'approved' : 'denied';
    if (res.status === 401) return 'signedOut';
    if (res.status === 409) {
      const body = await res.json().catch(() => null);
      return body?.code === 'TOO_LONG_TO_REVIEW' ? 'tooLong' : 'conflict';
    }
    return res.status === 404 ? 'conflict' : 'error';
  } catch {
    return 'error';
  }
}

export const DECISION_MESSAGES: Record<DecisionResult, string> = {
  approved: 'Approved. Your agent can carry on.',
  denied: 'Done. Nothing was run.',
  conflict: 'This was already decided or has expired. Ask your agent to try again.',
  tooLong: 'This one is too long to read in full here. Use Show me first, or say Not this one.',
  signedOut: 'Your sign-in has ended. Sign in again and come back to this.',
  error: 'That did not go through. Nothing changed. Try again.',
};
