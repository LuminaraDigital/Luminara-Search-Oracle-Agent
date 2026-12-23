import { STORAGE_KEYS } from '../../constants/storageKeys';
import { configService } from '../configService';
import { parseOpenAiModelList } from './liveModelCatalog';

export const DEFAULT_LOCAL_OPENAI_BASE_URL = 'http://127.0.0.1:1234/v1';

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

function cleanedUrl(url: string): string {
  return (url || '').trim().replace(/\/+$/, '');
}

/** Implicit LM Studio style base: loopback port 1234 path /v1. */
export function isDefaultLocalOpenAiUrl(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    if (port !== '1234') return false;
    const path = (url.pathname || '/').replace(/\/+$/, '') || '/';
    if (path !== '/v1') return false;
    if (url.search || url.hash) return false;
    return isLoopbackHostname(url.hostname);
  } catch {
    return false;
  }
}

export function getConfiguredLocalOpenAiBaseUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.LOCAL_OPENAI_BASE_URL);
    if (stored && stored.trim()) return cleanedUrl(stored);
  } catch { /* ignore */ }
  return '';
}

export function getLocalOpenAiBaseUrl(): string {
  return getConfiguredLocalOpenAiBaseUrl() || DEFAULT_LOCAL_OPENAI_BASE_URL;
}

export function setLocalOpenAiBaseUrl(url: string): void {
  if (typeof window === 'undefined') return;
  const cleaned = cleanedUrl(url);
  try {
    if (!cleaned) {
      localStorage.removeItem(STORAGE_KEYS.LOCAL_OPENAI_BASE_URL);
      return;
    }
    // Saving the default LM Studio URL is an explicit opt-in, including on hosted web.
    localStorage.setItem(STORAGE_KEYS.LOCAL_OPENAI_BASE_URL, cleaned);
  } catch { /* private mode */ }
}

export function getLocalOpenAiModel(): string {
  if (typeof window === 'undefined') return '';
  try {
    return (localStorage.getItem(STORAGE_KEYS.LOCAL_OPENAI_MODEL) || '').trim();
  } catch {
    return '';
  }
}

export function setLocalOpenAiModel(model: string): void {
  if (typeof window === 'undefined') return;
  try {
    const cleaned = model.trim();
    if (!cleaned) localStorage.removeItem(STORAGE_KEYS.LOCAL_OPENAI_MODEL);
    else localStorage.setItem(STORAGE_KEYS.LOCAL_OPENAI_MODEL, cleaned);
  } catch { /* private mode */ }
}

/**
 * Auto-probe the default loopback OpenAI-compatible server only for desktop,
 * localhost pages, or a saved non-default URL. Hosted web stays quiet.
 */
export function isLocalOpenAiProbeAllowed(): boolean {
  if (configService.isImplicitLocalLlmAllowed()) return true;
  return Boolean(getConfiguredLocalOpenAiBaseUrl());
}

/** Base URL chat may call. Empty on hosted web until a URL is saved. */
export function getLocalOpenAiChatBaseUrl(): string {
  if (!isLocalOpenAiProbeAllowed()) return '';
  return getConfiguredLocalOpenAiBaseUrl()
    || (configService.isImplicitLocalLlmAllowed() ? DEFAULT_LOCAL_OPENAI_BASE_URL : '');
}

export type LocalOpenAiTestResult = {
  success: boolean;
  message: string;
  latencyMs: number;
  models: string[];
};

export async function testLocalOpenAiCompat(opts: {
  baseUrl?: string;
  explicit?: boolean;
  fetchImpl?: typeof fetch;
} = {}): Promise<LocalOpenAiTestResult> {
  const start = Date.now();
  const explicit = Boolean(opts.explicit || (opts.baseUrl && opts.baseUrl.trim()));
  const base = cleanedUrl(opts.baseUrl || getLocalOpenAiBaseUrl());
  if (!explicit && !isLocalOpenAiProbeAllowed()) {
    return {
      success: false,
      message: 'Hosted web does not probe a local OpenAI-compatible server until you save a custom URL or click Test.',
      latencyMs: 0,
      models: [],
    };
  }
  if (!base) {
    return { success: false, message: 'Enter a base URL first.', latencyMs: 0, models: [] };
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetchImpl(`${base}/models`, { signal: controller.signal });
    clearTimeout(timer);
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return { success: false, message: `Server error HTTP ${res.status}`, latencyMs, models: [] };
    }
    const payload: unknown = await res.json().catch(() => null);
    const models = parseOpenAiModelList(payload);
    return {
      success: true,
      message: `Connected (${models.length} model${models.length === 1 ? '' : 's'})`,
      latencyMs,
      models,
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const aborted = err instanceof DOMException && err.name === 'AbortError';
    return {
      success: false,
      message: aborted
        ? 'Timed out. Is the local server running?'
        : 'Could not reach that OpenAI-compatible URL.',
      latencyMs,
      models: [],
    };
  }
}
