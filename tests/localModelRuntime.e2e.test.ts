import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configService } from '../services/configService';
import { listInstalledOllamaModels, pullOllamaModel } from '../services/llm/ollamaPull';
import { setLocalOpenAiBaseUrl, setLocalOpenAiModel } from '../services/llm/localOpenAiCompat';
import { LocalOpenAiProvider } from '../services/llm/providers/LocalOpenAiProvider';
import { OllamaNativeProvider } from '../services/llm/providers/OllamaNativeProvider';

function memoryStorage(initial: Record<string, string> = {}) {
  const store: Record<string, string> = { ...initial };
  return {
    getItem: (key: string) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null),
    setItem: (key: string, value: string) => { store[key] = value; },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { for (const key of Object.keys(store)) delete store[key]; },
  };
}

function installBrowser(hostname: string) {
  const protocol = hostname === 'localhost' || hostname === '127.0.0.1' ? 'http:' : 'https:';
  const origin = `${protocol}//${hostname}`;
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('window', {
    location: { hostname, host: hostname, origin, protocol, href: `${origin}/`, search: '' },
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>) {
  const server = createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      res.statusCode = 500;
      res.end(String(err));
    });
  });
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done, fail) => server.close((err) => (err ? fail(err) : done()))),
      });
    });
  });
}

const servers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  while (servers.length) {
    const server = servers.pop();
    if (server) await server.close();
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('local mock Ollama and OpenAI-compatible servers', () => {
  it('lists tags, pulls with progress, cancels, and selects the installed model', async () => {
    installBrowser('localhost');
    const installed = new Set<string>();
    const ollama = await listen(async (req, res) => {
      if (req.url === '/api/tags' && req.method === 'GET') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ models: [...installed].map((name) => ({ name })) }));
        return;
      }
      if (req.url === '/api/pull' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req)) as { model?: string };
        const name = String(body.model || '');
        res.setHeader('content-type', 'application/x-ndjson');
        res.write('{"status":"pulling manifest"}\n');
        res.write('{"status":"downloading","digest":"sha256:aaa","total":100,"completed":40}\n');
        if (name === 'slow-model') {
          const timer = setTimeout(() => {
            if (!res.writableEnded) {
              res.write('{"status":"success"}\n');
              res.end();
            }
          }, 4000);
          req.on('close', () => clearTimeout(timer));
          return;
        }
        res.write('{"status":"downloading","digest":"sha256:aaa","total":100,"completed":100}\n');
        res.write('{"status":"success"}\n');
        installed.add(name);
        res.end();
        return;
      }
      res.statusCode = 404;
      res.end('missing');
    });
    servers.push(ollama);
    configService.setOllamaEndpoint(ollama.url);

    expect(await listInstalledOllamaModels()).toMatchObject({ allowed: true, models: [] });

    const percents: number[] = [];
    const pulled = await pullOllamaModel({
      name: 'llama3.2',
      onProgress: (snap) => { if (snap.percent != null) percents.push(snap.percent); },
    });
    expect(pulled).toEqual({ ok: true });
    expect(percents).toContain(40);
    expect(percents).toContain(100);

    const listed = await listInstalledOllamaModels();
    expect(listed.models).toEqual(['llama3.2']);
    configService.setOllamaModel('llama3.2');
    expect(configService.getOllamaModel()).toBe('llama3.2');
    const probe = await new OllamaNativeProvider().probeStatus();
    expect(probe.models).toContain('llama3.2');

    const controller = new AbortController();
    const pending = pullOllamaModel({ name: 'slow-model', signal: controller.signal });
    await new Promise((r) => setTimeout(r, 50));
    controller.abort();
    await expect(pending).resolves.toEqual({ ok: false, cancelled: true, message: 'Download cancelled.' });
    expect((await listInstalledOllamaModels()).models).toEqual(['llama3.2']);
  });

  it('runs chat and tool calls against a live OpenAI-compatible mock server', async () => {
    installBrowser('localhost');
    const openai = await listen(async (req, res) => {
      if (req.url === '/v1/models' && req.method === 'GET') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ data: [{ id: 'lmstudio-local' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req)) as {
          model?: string;
          tools?: unknown[];
          stream?: boolean;
        };
        res.setHeader('content-type', 'application/json');
        if (body.tools?.length) {
          res.end(JSON.stringify({
            choices: [{
              finish_reason: 'tool_calls',
              message: {
                content: '',
                tool_calls: [{
                  id: 'call_1',
                  function: { name: 'lookup_page', arguments: '{"url":"https://example.test"}' },
                }],
              },
            }],
          }));
          return;
        }
        res.end(JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: `hello from ${body.model}` } }],
        }));
        return;
      }
      res.statusCode = 404;
      res.end('missing');
    });
    servers.push(openai);
    setLocalOpenAiBaseUrl(`${openai.url}/v1`);
    setLocalOpenAiModel('lmstudio-local');

    const provider = new LocalOpenAiProvider();
    expect(await provider.isAvailable()).toBe(true);
    expect(await provider.listModels()).toEqual(['lmstudio-local']);

    const chat = await provider.generateText('ping');
    expect(chat.text).toBe('hello from lmstudio-local');

    const tools = await provider.generateText('use a tool', {
      tools: [{ name: 'lookup_page', description: 'Look up a page', parameters: { type: 'object', properties: {} } }],
    });
    expect(tools.finishReason).toBe('tool_calls');
    expect(tools.toolCalls).toEqual([{
      id: 'call_1',
      name: 'lookup_page',
      arguments: { url: 'https://example.test' },
    }]);
  });

  it('does not call the OpenAI-compatible mock from hosted web until a URL is saved', async () => {
    installBrowser('luminarasuite.com');
    let hits = 0;
    const openai = await listen((_req, res) => {
      hits += 1;
      res.statusCode = 200;
      res.end('{}');
    });
    servers.push(openai);

    const provider = new LocalOpenAiProvider();
    expect(await provider.isAvailable()).toBe(false);
    await expect(provider.generateText('ping')).rejects.toThrow(/not available/i);
    expect(hits).toBe(0);

    setLocalOpenAiBaseUrl(`${openai.url}/v1`);
    expect(await provider.isAvailable()).toBe(true);
    expect(hits).toBeGreaterThan(0);
  });
});
