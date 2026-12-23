import {
  AIProviderType,
  GenerateOptions,
  GenerateResult,
  StreamChunk,
} from '../../../types';
import { buildChatMessages } from '../../chat/messages';
import { parseOpenAiSseStream } from '../../../utils/sse';
import { BaseAIProvider } from './BaseAIProvider';
import { applyToolsToChatBody, parseToolCallsFromMessage } from '../openaiTools';
import type { GenerateFinishReason } from '../../../types';
import {
  getLocalOpenAiChatBaseUrl,
  getLocalOpenAiModel,
} from '../localOpenAiCompat';
import { parseOpenAiModelList } from '../liveModelCatalog';

/**
 * Chat against a user-configured OpenAI-compatible local server
 * (LM Studio, llama-server, vLLM). Hosted web stays quiet until a URL is saved.
 */
export class LocalOpenAiProvider extends BaseAIProvider {
  id = 'localopenai';
  name = 'Local OpenAI-compatible server';
  type: AIProviderType = 'localopenai';
  config = {
    model: 'local-model',
    endpoint: '',
    temperature: 0.7,
    maxTokens: 4096,
  };
  capabilities = {
    streaming: true,
    functionCalling: true,
    vision: false,
    audio: false,
    maxContextLength: 32000,
  };

  private resolveModel(optionsModel?: string): string {
    if (optionsModel && optionsModel.trim()) return optionsModel.trim();
    return getLocalOpenAiModel() || this.config.model;
  }

  private requireBaseUrl(): string {
    const base = getLocalOpenAiChatBaseUrl();
    if (!base) {
      throw new Error('Local OpenAI-compatible URL is not available. Save a URL in Settings. Hosted web does not call localhost until then.');
    }
    return base;
  }

  async isAvailable(): Promise<boolean> {
    const base = getLocalOpenAiChatBaseUrl();
    if (!base) return false;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1200);
      const res = await fetch(`${base}/models`, { signal: controller.signal });
      clearTimeout(timeoutId);
      return res.ok;
    } catch {
      return false;
    }
  }

  async listModels(): Promise<string[]> {
    const base = getLocalOpenAiChatBaseUrl();
    if (!base) return [];
    try {
      const res = await fetch(`${base}/models`);
      if (!res.ok) return [];
      const payload: unknown = await res.json().catch(() => null);
      return parseOpenAiModelList(payload);
    } catch {
      return [];
    }
  }

  async generateText(prompt: string, options?: GenerateOptions): Promise<GenerateResult> {
    const startTime = Date.now();
    const model = this.resolveModel(options?.model);
    const body: Record<string, unknown> = {
      model,
      messages: buildChatMessages(prompt, options),
      temperature: options?.temperature ?? this.config.temperature,
      max_tokens: options?.maxTokens ?? this.config.maxTokens,
      stream: false,
    };
    applyToolsToChatBody(body, options);
    const response = await fetch(`${this.requireBaseUrl()}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const err = await response.text();
      throw new Error(`Local OpenAI-compatible error (${response.status}): ${err}`);
    }
    const data = await response.json();
    const text = data.choices?.[0]?.message?.content || '';
    const toolCalls = parseToolCallsFromMessage(data.choices?.[0]?.message);
    return {
      text,
      tokenUsage: {
        prompt: this.estimateTokens(prompt),
        completion: this.estimateTokens(text),
        total: this.estimateTokens(prompt) + this.estimateTokens(text),
      },
      finishReason: (data.choices?.[0]?.finish_reason as GenerateFinishReason) || (toolCalls?.length ? 'tool_calls' : 'stop'),
      toolCalls,
      latencyMs: Date.now() - startTime,
    };
  }

  async *streamText(prompt: string, options?: GenerateOptions): AsyncIterable<StreamChunk> {
    const model = this.resolveModel(options?.model);
    const body: Record<string, unknown> = {
      model,
      messages: buildChatMessages(prompt, options),
      temperature: options?.temperature ?? this.config.temperature,
      max_tokens: options?.maxTokens ?? this.config.maxTokens,
      stream: true,
    };
    applyToolsToChatBody(body, options);
    const response = await fetch(`${this.requireBaseUrl()}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok || !response.body) {
      const err = await response.text();
      throw new Error(`Local OpenAI-compatible stream error (${response.status}): ${err}`);
    }
    for await (const chunk of parseOpenAiSseStream(response)) {
      if (chunk.text) yield { text: chunk.text };
      if (chunk.toolCalls?.length) {
        yield {
          toolCalls: chunk.toolCalls,
          finishReason: (chunk.finishReason as GenerateFinishReason) || 'tool_calls',
        };
      }
    }
  }
}
