/**
 * Client helpers for Track MK-3 approved publish. Every call needs a signed-in web or Mini App session.
 */
import { apiBase, workerFetchWithAuthRetry } from '../apiClient';

export interface PublishAsset {
  id: string;
  title: string;
  bodyMd: string;
  scheduledFor: number | null;
  bodyHash: string;
}

export interface PublishConnection {
  id: string;
  externalId: string;
  provider: string;
}

export interface PublishPublication {
  id: string;
  asset_id: string;
  status: string;
  remote_url: string | null;
  scheduled_for: number | null;
}

export interface PublishState {
  enabled: boolean;
  projectId?: string | null;
  canApprove?: boolean;
  connections?: PublishConnection[];
  assets?: PublishAsset[];
  publications?: PublishPublication[];
}

export interface PublishPreview {
  assetId: string;
  title: string;
  bodyMd: string;
  bodyHash: string;
  site: string;
  scheduledFor: number | null;
  result: 'draft' | 'scheduled';
}

type Failure = { ok: false; error: string; reasons?: string[] };

async function call<T>(path: string, init?: RequestInit): Promise<({ ok: true } & T) | Failure> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'Not available here.' };
  try {
    const r = await workerFetchWithAuthRetry(`${base}/api${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers || {}) },
    });
    const data = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; reasons?: string[] } & T;
    if (!r.ok || data.ok === false) return { ok: false, error: data.error || `HTTP ${r.status}`, reasons: data.reasons };
    return { ...data, ok: true };
  } catch {
    return { ok: false, error: 'Network error.' };
  }
}

export async function fetchPublishState(domain: string): Promise<PublishState | null> {
  const res = await call<PublishState>(`/publish/state?domain=${encodeURIComponent(domain)}`);
  return res.ok ? res : null;
}

export const requestPublishApproval = (projectId: string, assetId: string, connectionId: string) =>
  call<{ requestId: string; expiresAt: number; preview: PublishPreview }>('/publish/requests', {
    method: 'POST',
    body: JSON.stringify({ projectId, assetId, connectionId }),
  });

export const decidePublishRequest = (projectId: string, requestId: string, decision: 'approve' | 'deny', bodyHash: string) =>
  call<{ status: string }>(`/publish/requests/${encodeURIComponent(requestId)}/${decision}`, {
    method: 'POST',
    body: JSON.stringify({ projectId, bodyHash }),
  });

export const executePublishRequest = (projectId: string, requestId: string) =>
  call<{ publication: PublishPublication }>(`/publish/requests/${encodeURIComponent(requestId)}/execute`, {
    method: 'POST',
    body: JSON.stringify({ projectId }),
  });
