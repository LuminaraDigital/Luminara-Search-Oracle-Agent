import { configService } from '../configService';
import { isChatCapableOllamaModel } from './localModelCatalog';

const PULL_NAME_RE = /^(?:hf\.co\/)?[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

export interface OllamaPullSnapshot {
  status: string;
  completedBytes: number;
  totalBytes: number;
  percent: number | null;
}

export type OllamaPullEvent =
  | { kind: 'progress'; snapshot: OllamaPullSnapshot }
  | { kind: 'error'; message: string };

export function readableOllamaPullError(message: string): string {
  const cleaned = message
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (/no such host|lookup |dns|connection refused|network is unreachable|i\/o timeout/i.test(message)) {
    return 'Ollama could not download that model. Check the network and try again.';
  }
  if (/403|forbidden|origin/i.test(message)) {
    return 'Ollama blocked this browser origin. Allow it with OLLAMA_ORIGINS, or use the Luminara Desktop app.';
  }
  return (cleaned || 'Ollama pull failed.').slice(0, 160);
}

export function selectOllamaChatModel(name: string): void {
  const model = name.trim();
  if (!isChatCapableOllamaModel(model)) return;
  configService.setOllamaModel(model);
  configService.setChatModelPreference({ mode: 'manual', provider: 'ollama', model });
}

export function isOllamaPullName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= 200 && PULL_NAME_RE.test(trimmed);
}

export function createOllamaPullTracker() {
  const layers = new Map<string, { total: number; completed: number }>();
  let status = 'starting';

  const snapshot = (): OllamaPullSnapshot => {
    let completedBytes = 0;
    let totalBytes = 0;
    for (const layer of layers.values()) {
      completedBytes += layer.completed;
      totalBytes += layer.total;
    }
    return {
      status,
      completedBytes,
      totalBytes,
      percent: status === 'success'
        ? 100
        : totalBytes > 0
          ? Math.min(99, Math.round((completedBytes / totalBytes) * 100))
          : null,
    };
  };

  return {
    ingest(raw: unknown): OllamaPullEvent {
      if (!raw || typeof raw !== 'object') {
        return { kind: 'progress', snapshot: snapshot() };
      }
      const event = raw as Record<string, unknown>;
      if (typeof event.error === 'string' && event.error.trim()) {
        return { kind: 'error', message: readableOllamaPullError(event.error) };
      }
      if (typeof event.status === 'string' && event.status.trim()) {
        status = event.status.trim();
      }
      const digest = typeof event.digest === 'string' ? event.digest : '';
      const total = typeof event.total === 'number' && Number.isFinite(event.total) ? event.total : 0;
      const completed = typeof event.completed === 'number' && Number.isFinite(event.completed) ? event.completed : 0;
      if (digest && total > 0) {
        layers.set(digest, { total, completed: Math.max(0, completed) });
      }
      return { kind: 'progress', snapshot: snapshot() };
    },
  };
}

export function parseOllamaPullNdjsonChunk(
  buffer: string,
  tracker: ReturnType<typeof createOllamaPullTracker>,
): { rest: string; events: OllamaPullEvent[] } {
  const lines = buffer.split('\n');
  const rest = lines.pop() ?? '';
  const events: OllamaPullEvent[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      events.push(tracker.ingest(JSON.parse(trimmed) as unknown));
    } catch {
      events.push({ kind: 'error', message: 'Ollama sent a pull update that could not be read.' });
    }
  }
  return { rest, events };
}

export async function listInstalledOllamaModels(): Promise<{
  allowed: boolean;
  available: boolean;
  endpoint: string;
  models: string[];
  corsBlocked: boolean;
}> {
  const endpoint = configService.getOllamaEndpoint();
  if (!configService.isOllamaDaemonProbeAllowed()) {
    return { allowed: false, available: false, endpoint, models: [], corsBlocked: false };
  }
  try {
    const res = await fetch(`${endpoint}/api/tags`);
    if (res.status === 403) {
      return { allowed: true, available: false, endpoint, models: [], corsBlocked: true };
    }
    if (!res.ok) {
      return { allowed: true, available: false, endpoint, models: [], corsBlocked: false };
    }
    const data = await res.json() as { models?: Array<{ name?: string; model?: string }> };
    const models = (data.models || []).map((row) => row.name || row.model || '').filter(Boolean);
    return { allowed: true, available: true, endpoint, models, corsBlocked: false };
  } catch {
    const hosted = typeof window !== 'undefined' && window.location.protocol === 'https:';
    return { allowed: true, available: false, endpoint, models: [], corsBlocked: hosted };
  }
}

export type OllamaPullResult =
  | { ok: true }
  | { ok: false; cancelled: boolean; message: string };

export async function pullOllamaModel(opts: {
  name: string;
  signal?: AbortSignal;
  onProgress?: (snapshot: OllamaPullSnapshot) => void;
  fetchImpl?: typeof fetch;
}): Promise<OllamaPullResult> {
  const name = opts.name.trim();
  if (!isOllamaPullName(name)) {
    return { ok: false, cancelled: false, message: 'That model name is not valid for Ollama pull.' };
  }
  if (!configService.isOllamaDaemonProbeAllowed()) {
    return {
      ok: false,
      cancelled: false,
      message: 'One-click install needs the desktop app, a localhost page, or a saved Ollama endpoint.',
    };
  }

  const endpoint = configService.getOllamaEndpoint();
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(`${endpoint}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: name, stream: true }),
      signal: opts.signal,
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 160);
      return {
        ok: false,
        cancelled: false,
        message: readableOllamaPullError(detail ? `Ollama pull failed (HTTP ${res.status}): ${detail}` : `Ollama pull failed (HTTP ${res.status}).`),
      };
    }
    if (!res.body) {
      return { ok: false, cancelled: false, message: 'Ollama pull returned an empty stream.' };
    }

    const tracker = createOllamaPullTracker();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let sawSuccess = false;

    const applyEvents = (events: OllamaPullEvent[]): OllamaPullResult | null => {
      for (const event of events) {
        if (event.kind === 'error') {
          return { ok: false, cancelled: false, message: event.message };
        }
        opts.onProgress?.(event.snapshot);
        if (event.snapshot.status === 'success') sawSuccess = true;
      }
      return null;
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseOllamaPullNdjsonChunk(buffer, tracker);
      buffer = parsed.rest;
      const failed = applyEvents(parsed.events);
      if (failed) {
        await reader.cancel().catch(() => undefined);
        return failed;
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const parsed = parseOllamaPullNdjsonChunk(`${buffer}\n`, tracker);
      const failed = applyEvents(parsed.events);
      if (failed) return failed;
    }
    if (!sawSuccess) {
      return { ok: false, cancelled: false, message: 'Ollama pull ended before success.' };
    }
    return { ok: true };
  } catch (err) {
    if (opts.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      return { ok: false, cancelled: true, message: 'Download cancelled.' };
    }
    return { ok: false, cancelled: false, message: 'Could not reach the local Ollama daemon.' };
  }
}

type OllamaPullView = {
  name: string;
  snap: OllamaPullSnapshot | null;
  error: string;
};

let activePullName = '';
let activePullAbort: AbortController | null = null;
let activePullSnap: OllamaPullSnapshot | null = null;
let activePullError = '';
const pullListeners = new Set<() => void>();

function notifyPullListeners(): void {
  for (const listener of pullListeners) listener();
}

export function getOllamaPullView(): OllamaPullView {
  return { name: activePullName, snap: activePullSnap, error: activePullError };
}

export function subscribeOllamaPull(listener: () => void): () => void {
  pullListeners.add(listener);
  return () => {
    pullListeners.delete(listener);
  };
}

export function cancelOllamaPull(): void {
  activePullAbort?.abort();
}

export async function startOllamaPull(name: string): Promise<void> {
  if (activePullName) return;
  const controller = new AbortController();
  activePullAbort = controller;
  activePullName = name;
  activePullError = '';
  activePullSnap = { status: 'starting', completedBytes: 0, totalBytes: 0, percent: null };
  notifyPullListeners();
  const result = await pullOllamaModel({
    name,
    signal: controller.signal,
    onProgress: (snap) => {
      activePullSnap = snap;
      notifyPullListeners();
    },
  });
  activePullName = '';
  activePullAbort = null;
  if (!result.ok) {
    activePullError = result.message;
    if (activePullSnap && activePullSnap.percent === 100) {
      activePullSnap = { ...activePullSnap, percent: 99 };
    }
    notifyPullListeners();
    return;
  }
  activePullSnap = { status: 'success', completedBytes: 1, totalBytes: 1, percent: 100 };
  activePullError = '';
  notifyPullListeners();
}
