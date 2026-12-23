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
  LOCAL_MODEL_CATALOG,
  ollamaPullCommand,
} from '../services/llm/localModelCatalog';
import {
  huggingFaceGgufSearchUrl,
  ollamaHfPullCommand,
  ollamaHfPullName,
  parseHuggingFaceGgufModels,
  searchHuggingFaceGguf,
} from '../services/llm/huggingFaceGguf';
import {
  createOllamaPullTracker,
  parseOllamaPullNdjsonChunk,
  pullOllamaModel,
  listInstalledOllamaModels,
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
      expect(['8gb', '16gb', '32gb+']).toContain(model.ramTier);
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
      snapshot: { status: 'success', completedBytes: 50, totalBytes: 200, percent: 25 },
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
  });
});
