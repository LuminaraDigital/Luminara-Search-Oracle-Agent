/**
 * Client helpers for Track MK-4 agency approvals. Every call needs a signed-in web or Mini App session.
 */
import { apiBase, workerFetchWithAuthRetry } from '../apiClient';

export type ApprovalMode = 'staff' | 'client' | 'both';

export interface PortfolioClient {
  clientId: string;
  name: string;
  domain: string;
  projectId: string;
  projects: number;
  approvalMode: ApprovalMode;
  decision: { title: string; weekKey: string; prepareStatus: string } | null;
  assetsReady: number;
  waitingApproval: number;
  scheduled: number;
  handedOff: number;
  published: number;
  proof:
    | { measurement: 'not_measured' }
    | { measurement: 'measured'; readings: Array<{ label: string; value: string; measuredAt: number }> };
}

export interface PendingApproval {
  requestId: string;
  title: string;
  bodyMd: string;
  bodyHash: string;
  scheduledFor: number | null;
  expiresAt: number;
  mode: ApprovalMode;
  steps: Array<{ step: 'staff' | 'client'; state: 'approved' | 'waiting' }>;
  canDecide: boolean;
}

type Failure = { ok: false; error: string };

async function call<T>(path: string, init?: RequestInit): Promise<({ ok: true } & T) | Failure> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'Not available here.' };
  try {
    const r = await workerFetchWithAuthRetry(`${base}/api${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers || {}) },
    });
    const data = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string } & T;
    if (!r.ok || data.ok === false) return { ok: false, error: data.error || `HTTP ${r.status}` };
    return { ...data, ok: true };
  } catch {
    return { ok: false, error: 'Network error.' };
  }
}

export async function fetchPortfolio(): Promise<{ enabled: boolean; clients: PortfolioClient[] } | null> {
  const res = await call<{ enabled: boolean; clients: PortfolioClient[] }>('/agency/portfolio');
  return res.ok ? res : null;
}

export async function fetchPendingApprovals(projectId: string) {
  return call<{ enabled: boolean; yourStep: 'staff' | 'client' | null; mode: ApprovalMode; pending: PendingApproval[] }>(
    `/agency/approvals?projectId=${encodeURIComponent(projectId)}`,
  );
}

export const decideApproval = (projectId: string, requestId: string, decision: 'approve' | 'reject', bodyHash: string, note?: string) =>
  call<{ status: 'approved' | 'denied' | 'waiting'; waitingFor?: 'staff' | 'client' }>(
    `/agency/approvals/${encodeURIComponent(requestId)}/decide`,
    { method: 'POST', body: JSON.stringify({ projectId, decision, bodyHash, note }) },
  );
