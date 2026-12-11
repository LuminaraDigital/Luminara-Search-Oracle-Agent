/**
 * Orbit decision cards (Track TM1.5): the rules and calls behind "Ship it", "Show me first" and
 * "Not this one" on Home. They use the same routes as the approval dialog
 * (GET /api/mcp-action-requests/:id, POST .../approve and .../deny); nothing new on the Worker.
 */
import { apiBase, workerFetchWithAuthRetry } from '../../services/apiClient';
import { actionWording } from '../../services/orbit/actionWording';
import { isActionType, type ActionType } from '../../services/orbit/actionRules';

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * True when approving needs a button naming the target and then a confirm step. Only the server's
 * action type "read" or "draft" is one tap; any other type, a missing one or an unrecognised one confirms.
 */
export function needsConfirm(actionType: ActionType | undefined): boolean {
  return actionType !== 'read' && actionType !== 'draft';
}

/**
 * What the request acts on, in the owner's words: the site when one is tied, otherwise the
 * action's plain wording from the Inbox question. Never a bare tool name where a question exists.
 */
export function describeTarget(domain: string | null | undefined, toolName: string): { text: string; isSite: boolean } {
  if (domain) return { text: domain, isSite: true };
  const wording = actionWording(toolName).question.replace(/\?$/, '');
  return { text: wording.charAt(0).toLowerCase() + wording.slice(1), isSite: false };
}

/** The approve button's words once the details are on screen. */
export function shipLabel(target: { text: string; isSite: boolean }, confirm: boolean): string {
  if (!confirm) return 'Ship it';
  return target.isSite ? `Ship it to ${target.text}` : `Ship it: ${target.text}`;
}

/* ---- The card's steps, as a pure reducer so a double tap is testable ---- */

export type DecisionStep = 'ask' | 'confirm' | 'sending' | 'done';
export type DecisionResult = 'approved' | 'denied' | 'conflict' | 'tooLong' | 'signedOut' | 'error';
export interface DecisionState { step: DecisionStep; result: DecisionResult | null; openedAt: number }
export type DecisionEvent =
  | { type: 'ship'; now: number; canShip: boolean; confirm: boolean }
  | { type: 'confirm'; now: number }
  | { type: 'back' }
  | { type: 'deny' }
  | { type: 'sent'; result: DecisionResult };

/** A tap on the confirm button counts only this long after the confirm step opens: a double tap cannot skip it. */
export const CONFIRM_ARM_MS = 600;

export const INITIAL_DECISION: DecisionState = { step: 'ask', result: null, openedAt: 0 };

/** One step of the card. `send` is the single request to make, if any. */
export function decisionStep(state: DecisionState, event: DecisionEvent): { state: DecisionState; send: 'approve' | 'deny' | null } {
  const keep = { state, send: null };
  switch (event.type) {
    case 'ship':
      if (state.step !== 'ask' || !event.canShip) return keep;
      return event.confirm
        ? { state: { step: 'confirm', result: null, openedAt: event.now }, send: null }
        : { state: { ...state, step: 'sending', result: null }, send: 'approve' };
    case 'confirm':
      if (state.step !== 'confirm' || event.now - state.openedAt < CONFIRM_ARM_MS) return keep;
      return { state: { ...state, step: 'sending', result: null }, send: 'approve' };
    case 'back':
      return state.step === 'confirm' ? { state: { ...state, step: 'ask' }, send: null } : keep;
    case 'deny':
      return state.step === 'ask' || state.step === 'confirm'
        ? { state: { ...state, step: 'sending', result: null }, send: 'deny' }
        : keep;
    case 'sent':
      // A failed send leaves the request open: the buttons come back with the error above them.
      return state.step === 'sending'
        ? { state: { ...state, step: event.result === 'error' ? 'ask' : 'done', result: event.result }, send: null }
        : keep;
  }
}

/** GET /api/mcp-action-requests/:id, as the worker returns it. */
export interface RequestDetail {
  id: string;
  toolName: string;
  domain: string | null;
  consequence: string;
  /** Left out by an older Worker, or when the Worker sent a type this app does not know. */
  actionType?: ActionType;
  /** The details the agent sent, already redacted by the worker. */
  args: string;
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

const DETAIL_STATUSES = ['pending', 'approved', 'denied', 'consumed'];

/** What the Worker sent, checked. Null when it is not a usable detail; an unknown action type becomes undefined (so it confirms). */
export function parseDetail(raw: unknown): RequestDetail | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id || typeof r.toolName !== 'string' || !r.toolName) return null;
  if (typeof r.consequence !== 'string' || typeof r.args !== 'string' || typeof r.argsTruncated !== 'boolean') return null;
  if (typeof r.status !== 'string' || !DETAIL_STATUSES.includes(r.status)) return null;
  if (typeof r.expiresAt !== 'number' || !Number.isFinite(r.expiresAt)) return null;
  if (r.domain !== null && typeof r.domain !== 'string') return null;
  return {
    id: r.id,
    toolName: r.toolName,
    domain: r.domain,
    consequence: r.consequence,
    args: r.args,
    argsTruncated: r.argsTruncated,
    status: r.status as RequestDetail['status'],
    expiresAt: r.expiresAt,
    actionType: isActionType(r.actionType) ? r.actionType : undefined,
  };
}

export async function loadDetail(id: string, fetcher: Fetcher = workerFetchWithAuthRetry): Promise<DetailLoad> {
  try {
    const res = await fetcher(path(id));
    if (res.status === 404) return { kind: 'notFound' };
    if (res.status === 401) return { kind: 'signedOut' };
    const body = res.ok ? await res.json() : null;
    const detail = parseDetail(body?.request);
    return detail ? { kind: 'ready', detail } : { kind: 'error' };
  } catch {
    return { kind: 'error' };
  }
}

export async function sendDecision(id: string, decision: 'approve' | 'deny', fetcher: Fetcher = workerFetchWithAuthRetry): Promise<DecisionResult> {
  // A hung request must end by itself; a plain controller works in every browser.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetcher(`${path(id)}/${decision}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: controller.signal,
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
  } finally {
    clearTimeout(timer);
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
