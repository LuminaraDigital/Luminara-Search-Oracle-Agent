import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseJsonc } from '../scripts/lib/jsonc.mjs';
import { flagEnabled, PREPROD_GATED_FLAGS } from '../worker/preprodFlags';
import worker from '../worker/index';
import type { Env } from '../worker/env';
import { localModelDirectoryEnabled } from '../services/llm/localModelDirectoryFlag';
import {
  catalogToolBadge,
  isChatCapableOllamaModel,
  LOCAL_MODEL_CATALOG,
  OLLAMA_HOSTED_ORIGIN_NOTE,
  ollamaPullCommand,
  RAM_TIER_LABEL,
} from '../services/llm/localModelCatalog';
import { aiProviderService, resolveReportedActiveModel } from '../services/aiProviderService';
import {
  huggingFaceGgufSearchUrl,
  ollamaHfPullCommand,
  ollamaHfPullName,
  parseHuggingFaceGgufModels,
  searchHuggingFaceGguf,
} from '../services/llm/huggingFaceGguf';
import {
  cancelOllamaPull,
  createOllamaPullTracker,
  getOllamaPullView,
  parseOllamaPullNdjsonChunk,
  pullOllamaModel,
  listInstalledOllamaModels,
  readableOllamaPullError,
  selectOllamaChatModel,
  startOllamaPull,
} from '../services/llm/ollamaPull';
import {
  isLocalOpenAiProbeAllowed,
  testLocalOpenAiCompat,
} from '../services/llm/localOpenAiCompat';
import { configService } from '../services/configService';

const LOOPBACK = /127\.0\.0\.1|localhost|\[::1\]/i;

function memoryStorage(initial: Record<string, string> = {}) {
  const store: Record<string, string> = { ...initial };
  return {
    getItem: (key: string) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null),
    setItem: (key: string, value: string) => { store[key] = value; },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { for (const key of Object.keys(store)) delete store[key]; },
  };
}

function installBrowser(opts: { hostname: string; storage?: Record<string, string> }) {
  const protocol = opts.hostname === 'localhost' || opts.hostname === '127.0.0.1' ? 'http:' : 'https:';
  const origin = `${protocol}//${opts.hostname}`;
  vi.stubGlobal('localStorage', memoryStorage(opts.storage));
  vi.stubGlobal('window', {
    location: {
      hostname: opts.hostname,
      host: opts.hostname,
      origin,
      protocol,
      href: `${origin}/`,
      search: '',
    },
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
}

function ndjsonStream(lines: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(`${line}\n`));
      controller.close();
    },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('LOCAL_MODEL_DIRECTORY_ENABLED flag', () => {
  const wrangler = parseJsonc(readFileSync(resolve(__dirname, '..', 'wrangler.jsonc'), 'utf8')) as {
    vars: Record<string, unknown>;
    env: { production: { vars: Record<string, unknown> }; staging: { vars: Record<string, unknown> } };
  };

  it('is gated, off in production, on in staging, and read through flagEnabled', () => {
    expect(PREPROD_GATED_FLAGS as readonly string[]).toContain('LOCAL_MODEL_DIRECTORY_ENABLED');
    expect(wrangler.vars.LOCAL_MODEL_DIRECTORY_ENABLED).toBe('false');
    expect(wrangler.env.staging.vars.LOCAL_MODEL_DIRECTORY_ENABLED).toBe('true');
    expect(wrangler.env.production.vars.LOCAL_MODEL_DIRECTORY_ENABLED).toBe('false');
    expect(flagEnabled(wrangler.vars.LOCAL_MODEL_DIRECTORY_ENABLED)).toBe(false);
    expect(flagEnabled('true')).toBe(true);
  });

  it('stays hidden unless public health turns it on', () => {
    expect(localModelDirectoryEnabled({ ok: true, telegram: false, requireAuth: false, plans: {} })).toBe(false);
    expect(localModelDirectoryEnabled({ ok: true, telegram: false, requireAuth: false, plans: {}, localModelDirectory: false })).toBe(false);
    expect(localModelDirectoryEnabled({ ok: true, telegram: false, requireAuth: false, plans: {}, localModelDirectory: true })).toBe(true);
    expect(localModelDirectoryEnabled({ ok: false, telegram: false, requireAuth: false, plans: {}, localModelDirectory: true })).toBe(false);
  });

  it('reports the flag on public health', async () => {
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    const off = await worker.fetch(new Request('https://luminarasuite.com/api/health'), { ASSETS: {} } as Env, ctx);
    expect(((await off.json()) as { localModelDirectory?: boolean }).localModelDirectory).toBe(false);
    const on = await worker.fetch(
      new Request('https://luminarasuite.com/api/health'),
      { ASSETS: {}, LOCAL_MODEL_DIRECTORY_ENABLED: 'true' } as Env,
      ctx,
    );
    expect(((await on.json()) as { localModelDirectory?: boolean }).localModelDirectory).toBe(true);
  });
});

describe('curated local model catalog', () => {
  it('tags every shortlist model with RAM, capabilities, and a tool badge', () => {
    expect(LOCAL_MODEL_CATALOG.length).toBeGreaterThan(5);
    for (const model of LOCAL_MODEL_CATALOG) {
      expect(model.ollamaName).toMatch(/^[a-z0-9][a-z0-9._:-]*$/);
      expect(['8gb', '16gb', '32gb+', '48gb+']).toContain(model.ramTier);
      expect(model.capabilities.length).toBeGreaterThan(0);
      expect(catalogToolBadge(model)).toBe(
        model.capabilities.includes('embedding')
          ? 'Embedding only'
          : model.supportsTools
            ? 'Tools for Suite audits'
            : 'Chat only',
      );
      expect(ollamaPullCommand(model.ollamaName)).toBe(`ollama pull ${model.ollamaName}`);
    }
    expect(catalogToolBadge(LOCAL_MODEL_CATALOG.find((m) => m.ollamaName === 'llama3.2')!)).toBe('Tools for Suite audits');
    expect(catalogToolBadge(LOCAL_MODEL_CATALOG.find((m) => m.ollamaName === 'gemma3')!)).toBe('Chat only');
    expect(catalogToolBadge(LOCAL_MODEL_CATALOG.find((m) => m.ollamaName === 'nomic-embed-text')!)).toBe('Embedding only');
    expect(LOCAL_MODEL_CATALOG.find((m) => m.ollamaName === 'llama3.3')?.ramTier).toBe('48gb+');
    expect(RAM_TIER_LABEL['48gb+']).toBe('48 GB+');
    expect(LOCAL_MODEL_CATALOG.find((m) => m.ollamaName === 'llama3.2-vision')?.ramTier).toBe('16gb');
    expect(LOCAL_MODEL_CATALOG.find((m) => m.ollamaName === 'llama3.2-vision')?.summary).toContain('7.8 GB');
  });

  it('keeps embedding-only Ollama models out of chat selection', () => {
    expect(isChatCapableOllamaModel('llama3.2')).toBe(true);
    expect(isChatCapableOllamaModel('nomic-embed-text')).toBe(false);
    expect(isChatCapableOllamaModel('nomic-embed-text:latest')).toBe(false);
  });
});

describe('Hugging Face GGUF search', () => {
  it('parses Hub rows and formats hf.co pull commands', () => {
    const models = parseHuggingFaceGgufModels([
      {
        id: 'bartowski/Hermes-3-Llama-3.1-8B-GGUF',
        downloads: 11013,
        likes: 27,
        pipeline_tag: 'text-generation',
        tags: ['gguf', 'text-generation'],
      },
      { id: 'not-a-repo', tags: ['gguf'] },
      { id: 'org/skip-me', tags: ['safetensors'] },
    ]);
    expect(models).toEqual([{
      id: 'bartowski/Hermes-3-Llama-3.1-8B-GGUF',
      downloads: 11013,
      likes: 27,
      pipelineTag: 'text-generation',
      tags: ['gguf', 'text-generation'],
    }]);
    expect(ollamaHfPullName(models[0].id)).toBe('hf.co/bartowski/Hermes-3-Llama-3.1-8B-GGUF');
    expect(ollamaHfPullCommand(models[0].id)).toBe('ollama pull hf.co/bartowski/Hermes-3-Llama-3.1-8B-GGUF');
    expect(huggingFaceGgufSearchUrl('qwen 7b')).toContain('filter=gguf');
    expect(huggingFaceGgufSearchUrl('qwen 7b')).toContain('search=qwen+7b');
  });

  it('returns a clear error when the Hub request fails', async () => {
    const fetchImpl = vi.fn(async () => new Response('nope', { status: 503 }));
    await expect(searchHuggingFaceGguf('llama', { fetchImpl })).resolves.toEqual({
      ok: false,
      message: 'Hugging Face search failed (HTTP 503).',
    });
  });
});

describe('Ollama pull stream', () => {
  it('tracks NDJSON layer progress and success', () => {
    const tracker = createOllamaPullTracker();
    const chunk = [
      '{"status":"pulling manifest"}',
      '{"status":"downloading","digest":"sha256:aaa","total":100,"completed":40}',
      '{"status":"downloading","digest":"sha256:bbb","total":100,"completed":10}',
      '{"status":"success"}',
    ].join('\n') + '\n';
    const parsed = parseOllamaPullNdjsonChunk(chunk, tracker);
    expect(parsed.rest).toBe('');
    expect(parsed.events.at(-1)).toEqual({
      kind: 'progress',
      snapshot: { status: 'success', completedBytes: 50, totalBytes: 200, percent: 100 },
    });
  });

  it('pulls through /api/pull and reports stream progress', async () => {
    installBrowser({ hostname: 'localhost' });
    const fetchMock = vi.fn(async () => new Response(ndjsonStream([
      '{"status":"pulling manifest"}',
      '{"status":"downloading","digest":"sha256:aaa","total":50,"completed":50}',
      '{"status":"success"}',
    ]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const seen: number[] = [];
    const result = await pullOllamaModel({
      name: 'llama3.2',
      fetchImpl: fetchMock,
      onProgress: (snap) => { if (snap.percent != null) seen.push(snap.percent); },
    });
    expect(result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:11434/api/pull',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ model: 'llama3.2', stream: true }),
      }),
    );
    expect(seen).toContain(100);
  });

  it('does not report 100 percent or a signed URL when a pull fails', async () => {
    installBrowser({ hostname: 'localhost' });
    const tracker = createOllamaPullTracker();
    const progress = tracker.ingest({
      status: 'downloading',
      digest: 'sha256:aaa',
      total: 50,
      completed: 50,
    });
    expect(progress).toEqual({
      kind: 'progress',
      snapshot: { status: 'downloading', completedBytes: 50, totalBytes: 50, percent: 99 },
    });
    const signed = 'pull model manifest: Get "https://dd20bb891979d25aebc8bec07b2b3bbc.r2.cloudflarestorage.com/ollama/docker/registry/v2/blobs/sha256/aa/data?X-Amz-Signature=secret": dial tcp: lookup registry.ollama.ai: no such host';
    const live = 'max retries exceeded: Get " redirect target not allowed: dd20bb891979d25aebc8bec07b2b3bbc.r2.cloudflarestorage.com resolves to non-public 198.18.128.15';
    expect(readableOllamaPullError(signed)).toBe('Ollama could not download that model. Check the network and try again.');
    expect(readableOllamaPullError(live)).toBe('Ollama could not download that model. Check the network and try again.');
    expect(readableOllamaPullError(live)).not.toContain('r2.cloudflarestorage.com');
    expect(readableOllamaPullError(live)).not.toContain('198.18.128.15');
    expect(readableOllamaPullError(signed)).not.toContain('https://');
    expect(readableOllamaPullError(signed)).not.toContain('X-Amz-Signature');

    const fetchMock = vi.fn(async () => new Response(ndjsonStream([
      '{"status":"downloading","digest":"sha256:aaa","total":50,"completed":50}',
      `{"error":${JSON.stringify(live)}}`,
    ]), { status: 200 }));
    const seen: number[] = [];
    const result = await pullOllamaModel({
      name: 'llama3.2',
      fetchImpl: fetchMock,
      onProgress: (snap) => { if (snap.percent != null) seen.push(snap.percent); },
    });
    expect(result).toEqual({
      ok: false,
      cancelled: false,
      message: 'Ollama could not download that model. Check the network and try again.',
    });
    expect(seen).toEqual([99]);
    expect(seen).not.toContain(100);
  });

  it('cancels an in-flight pull', async () => {
    installBrowser({ hostname: 'localhost' });
    const encoder = new TextEncoder();
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        controller.enqueue(encoder.encode('{"status":"pulling manifest"}\n'));
      },
    });
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        streamController?.error(new DOMException('Aborted', 'AbortError'));
      });
      return new Response(body, { status: 200 });
    });
    const controller = new AbortController();
    const pending = pullOllamaModel({ name: 'llama3.2', signal: controller.signal, fetchImpl: fetchMock });
    controller.abort();
    await expect(pending).resolves.toEqual({ ok: false, cancelled: true, message: 'Download cancelled.' });
  });
});

describe('hosted web probe gate for the directory', () => {
  it('does not list, pull, or auto-test loopback servers on luminarasuite.com', async () => {
    installBrowser({ hostname: 'luminarasuite.com' });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      throw new Error(`unexpected fetch: ${String(input)}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(configService.isOllamaDaemonProbeAllowed()).toBe(false);
    expect(isLocalOpenAiProbeAllowed()).toBe(false);
    await expect(listInstalledOllamaModels()).resolves.toMatchObject({ allowed: false, models: [] });
    await expect(pullOllamaModel({ name: 'llama3.2', fetchImpl: fetchMock })).resolves.toMatchObject({
      ok: false,
      cancelled: false,
    });
    await expect(testLocalOpenAiCompat({ fetchImpl: fetchMock })).resolves.toMatchObject({ success: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some((call) => LOOPBACK.test(String(call[0])))).toBe(false);
    expect(OLLAMA_HOSTED_ORIGIN_NOTE).toContain('OLLAMA_ORIGINS');
    expect(OLLAMA_HOSTED_ORIGIN_NOTE).toContain('Luminara Desktop');
  });

  it('reports a 403 from a saved Ollama endpoint as an origin block', async () => {
    installBrowser({ hostname: 'luminarasuite.com', storage: { luminara_ollama_endpoint: 'http://127.0.0.1:11435' } });
    const fetchMock = vi.fn(async () => new Response('forbidden', { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(listInstalledOllamaModels()).resolves.toMatchObject({
      allowed: true,
      available: false,
      corsBlocked: true,
      models: [],
    });
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:11435/api/tags');
  });
});

describe('Ollama chat pin and active engine report', () => {
  it('pins the Ollama provider when a chat model is selected', () => {
    installBrowser({ hostname: 'localhost' });
    selectOllamaChatModel('qwen2.5');
    expect(configService.getOllamaModel()).toBe('qwen2.5');
    expect(configService.getChatModelPreference()).toEqual({
      mode: 'manual',
      provider: 'ollama',
      model: 'qwen2.5',
    });
    selectOllamaChatModel('nomic-embed-text');
    expect(configService.getChatModelPreference().model).toBe('qwen2.5');
  });

  it('reports the selected Ollama model when the request did not pass one', () => {
    installBrowser({ hostname: 'localhost' });
    configService.setOllamaModel('qwen2.5');
    expect(resolveReportedActiveModel('ollama', undefined, 'llama3.2')).toBe('qwen2.5');
    expect(resolveReportedActiveModel('groq', undefined, 'llama-3.3-70b-versatile')).toBe('llama-3.3-70b-versatile');
  });

  it('clears the Ollama cooldown when the user picks an installed model', async () => {
    installBrowser({ hostname: 'localhost' });
    aiProviderService.clearCooldowns();
    for (const id of ['nim', 'groq', 'openrouter', 'localopenai', 'freellm'] as const) {
      vi.spyOn(aiProviderService.getProvider(id)!, 'isAvailable').mockResolvedValue(false);
    }
    const ollama = aiProviderService.getProvider('ollama')!;
    vi.spyOn(ollama, 'isAvailable').mockResolvedValue(true);
    const generate = vi.spyOn(ollama, 'generateText')
      .mockRejectedValueOnce(new Error('Local Ollama error (404): model "llama3.2" not found'))
      .mockResolvedValueOnce({
        text: 'ready',
        tokenUsage: { prompt: 1, completion: 1, total: 2 },
        finishReason: 'stop',
      });

    await expect(aiProviderService.generateWithFailover('first')).rejects.toThrow(/llama3.2/);
    expect(aiProviderService.getCooldownRemainingMs('ollama')).toBeGreaterThan(0);

    selectOllamaChatModel('qwen2.5');
    expect(aiProviderService.getCooldownRemainingMs('ollama')).toBe(0);
    await expect(aiProviderService.generateWithFailover('second')).resolves.toMatchObject({ text: 'ready' });
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1]?.[1]).toMatchObject({ model: 'qwen2.5' });
  });
});

describe('Ollama pull survives Settings unmount', () => {
  it('keeps a pull running until Cancel', async () => {
    installBrowser({ hostname: 'localhost' });
    const encoder = new TextEncoder();
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        controller.enqueue(encoder.encode('{"status":"pulling manifest"}\n'));
      },
    });
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        streamController?.error(new DOMException('Aborted', 'AbortError'));
      });
      return new Response(body, { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const pending = startOllamaPull('llama3.2');
    await vi.waitFor(() => {
      expect(getOllamaPullView().name).toBe('llama3.2');
    });
    expect(getOllamaPullView().error).toBe('');
    cancelOllamaPull();
    await pending;
    expect(getOllamaPullView()).toMatchObject({ name: '', error: 'Download cancelled.' });
  });
});
