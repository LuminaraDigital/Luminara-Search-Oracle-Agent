/**
 * Browser VM Mesh Client (`services/browserAction/browserMeshClient.ts`).
 *
 * Typed REST + WebSocket viewer client for Luminara Suite -> Luminara-Browser
 * via `/api/browser/*` (Cloudflare Service Binding + BrowserNodeRelay DO).
 */
import { apiBase, workerFetchWithAuthRetry } from '../apiClient';

export interface MeshBotScreen {
  id: string;
  name: string;
  role: string;
}

export interface BrowserMeshStatus {
  ok: boolean;
  configured: boolean;
  paired: boolean;
  online: boolean;
  revoked?: boolean;
  nodeId?: string;
  nodeName?: string;
  bots?: MeshBotScreen[];
  activeViewers?: number;
  lastSeenAt?: number | null;
  browserMeshUrl: string;
  downloadUrl: string;
  source?: 'paired_node' | 'hosted_api' | 'none';
  fallbackLabel?: string;
}

export interface BrowserMeshPairStart {
  ok: boolean;
  code?: string;
  nodeId?: string;
  expiresAt?: number;
  cliPairCommand?: string;
  cliConnectCommand?: string;
  error?: string;
}

export interface RenderedAuditResult {
  ok: boolean;
  measurementStatus?: 'measured' | 'not_measured';
  url?: string;
  title?: string;
  text_excerpt?: string;
  element_count?: number;
  actions?: Array<{ id: string; tag: string; role?: string; name?: string; href?: string }>;
  screenshot_base64?: string | null;
  receipt_id?: string | null;
  spilled?: boolean;
  result_spilled?: boolean;
  spill_id?: string;
  preview?: { url?: string; title?: string };
  error?: string;
}

function baseUrl(): string {
  return apiBase().replace(/\/+$/, '');
}

export async function fetchBrowserMeshStatus(): Promise<BrowserMeshStatus> {
  const res = await workerFetchWithAuthRetry(`${baseUrl()}/api/browser/status`, { method: 'GET' });
  const data = (await res.json().catch(() => ({}))) as Partial<BrowserMeshStatus>;
  return {
    ok: Boolean(data.ok),
    configured: Boolean(data.configured),
    paired: Boolean(data.paired),
    online: Boolean(data.online),
    revoked: Boolean(data.revoked),
    nodeId: data.nodeId,
    nodeName: data.nodeName,
    bots: Array.isArray(data.bots) ? data.bots : [],
    activeViewers: Number(data.activeViewers || 0),
    lastSeenAt: data.lastSeenAt ?? null,
    browserMeshUrl: data.browserMeshUrl || 'https://browser.luminarasuite.com',
    downloadUrl: data.downloadUrl || 'https://github.com/LuminaraDigital/Luminara-Browser/releases/latest',
    source: data.source,
    fallbackLabel: data.fallbackLabel,
  };
}

export async function startBrowserMeshPairing(label = 'Luminara Desktop'): Promise<BrowserMeshPairStart> {
  const res = await workerFetchWithAuthRetry(`${baseUrl()}/api/browser/pair/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label }),
  });
  return (await res.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as BrowserMeshPairStart;
}

export async function revokeBrowserMeshPairing(): Promise<{ ok: boolean }> {
  const res = await workerFetchWithAuthRetry(`${baseUrl()}/api/browser/pair/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  return (await res.json().catch(() => ({ ok: false }))) as { ok: boolean };
}

export async function runBrowserRenderedAudit(url: string, includeScreenshot = true): Promise<RenderedAuditResult> {
  const res = await workerFetchWithAuthRetry(`${baseUrl()}/api/browser/rendered-audit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, include_screenshot: includeScreenshot }),
  });
  return (await res.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as RenderedAuditResult;
}

export async function invokeBrowserMeshRpc(
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const res = await workerFetchWithAuthRetry(`${baseUrl()}/api/browser/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params }),
  });
  return (await res.json().catch(() => ({ ok: false, error: 'Invalid response' }))) as Record<string, unknown>;
}

export function browserStreamWebSocketUrl(): string {
  const origin = baseUrl() || (typeof window !== 'undefined' ? window.location.origin : 'https://luminarasuite.com');
  return `${origin.replace(/^http/i, 'ws')}/api/browser/stream`;
}
