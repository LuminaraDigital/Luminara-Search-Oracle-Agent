export type LocalModelRamTier = '8gb' | '16gb' | '32gb+' | '48gb+';
export type LocalModelCapability = 'tools' | 'vision' | 'thinking' | 'embedding';

export interface LocalCatalogModel {
  ollamaName: string;
  label: string;
  ramTier: LocalModelRamTier;
  capabilities: readonly LocalModelCapability[];
  /** True when the Ollama library page lists the tools badge. */
  supportsTools: boolean;
  summary: string;
}

export const OLLAMA_LOCAL_DIRECTORY_URL = 'https://ollama.com/search?c=local';

export const RAM_TIER_LABEL: Record<LocalModelRamTier, string> = {
  '8gb': '8 GB',
  '16gb': '16 GB',
  '32gb+': '32 GB+',
  '48gb+': '48 GB+',
};

/**
 * Suite shortlist of Ollama library names. Capability badges follow each
 * model's Ollama library page. RAM tiers follow the default tag size listed there.
 */
export const LOCAL_MODEL_CATALOG: readonly LocalCatalogModel[] = [
  {
    ollamaName: 'llama3.2',
    label: 'Llama 3.2',
    ramTier: '8gb',
    capabilities: ['tools'],
    supportsTools: true,
    summary: 'Default 3B chat model. Ollama lists tool calling.',
  },
  {
    ollamaName: 'qwen2.5',
    label: 'Qwen 2.5',
    ramTier: '8gb',
    capabilities: ['tools'],
    supportsTools: true,
    summary: 'Default 7B chat model. Ollama lists tool calling.',
  },
  {
    ollamaName: 'qwen2.5-coder',
    label: 'Qwen 2.5 Coder',
    ramTier: '8gb',
    capabilities: ['tools'],
    supportsTools: true,
    summary: 'Default 7B coding model. Ollama lists tool calling.',
  },
  {
    ollamaName: 'qwen3',
    label: 'Qwen 3',
    ramTier: '8gb',
    capabilities: ['tools', 'thinking'],
    supportsTools: true,
    summary: 'Default 8B model. Ollama lists tools and thinking.',
  },
  {
    ollamaName: 'mistral',
    label: 'Mistral',
    ramTier: '8gb',
    capabilities: ['tools'],
    supportsTools: true,
    summary: 'Mistral 7B. Ollama lists tool calling.',
  },
  {
    ollamaName: 'deepseek-r1',
    label: 'DeepSeek R1',
    ramTier: '8gb',
    capabilities: ['tools', 'thinking'],
    supportsTools: true,
    summary: 'Default 8B reasoning model. Ollama lists tools and thinking.',
  },
  {
    ollamaName: 'gemma3',
    label: 'Gemma 3',
    ramTier: '8gb',
    capabilities: ['vision'],
    supportsTools: false,
    summary: 'Default 4B model. Ollama lists vision. Chat only for Suite audits.',
  },
  {
    ollamaName: 'nomic-embed-text',
    label: 'Nomic Embed Text',
    ramTier: '8gb',
    capabilities: ['embedding'],
    supportsTools: false,
    summary: 'Embedding model. Not used for Suite chat or audits.',
  },
  {
    ollamaName: 'qwen2.5:14b',
    label: 'Qwen 2.5 14B',
    ramTier: '16gb',
    capabilities: ['tools'],
    supportsTools: true,
    summary: '14B chat model. Ollama lists tool calling.',
  },
  {
    ollamaName: 'llama3.2-vision',
    label: 'Llama 3.2 Vision',
    ramTier: '16gb',
    capabilities: ['vision'],
    supportsTools: false,
    summary: 'Default 11B vision model, about 7.8 GB download. 16 GB typical RAM is the safer fit. Chat only for Suite audits.',
  },
  {
    ollamaName: 'llama3.3',
    label: 'Llama 3.3',
    ramTier: '48gb+',
    capabilities: ['tools'],
    supportsTools: true,
    summary: '70B chat model, about 43 GB download. Ollama lists tool calling.',
  },
];

export function catalogToolBadge(model: LocalCatalogModel): 'Tools for Suite audits' | 'Chat only' | 'Embedding only' {
  if (model.capabilities.includes('embedding')) return 'Embedding only';
  return model.supportsTools ? 'Tools for Suite audits' : 'Chat only';
}

export function ollamaPullCommand(name: string): string {
  return `ollama pull ${name.trim()}`;
}

export function isEmbeddingOnlyOllamaModel(name: string): boolean {
  const id = name.trim().toLowerCase();
  if (!id) return false;
  const catalog = LOCAL_MODEL_CATALOG.find((model) => model.ollamaName === id || id.startsWith(`${model.ollamaName}:`));
  if (catalog?.capabilities.includes('embedding')) return true;
  return /(^|[/:-])embed/.test(id);
}

export function isChatCapableOllamaModel(name: string): boolean {
  return Boolean(name.trim()) && !isEmbeddingOnlyOllamaModel(name);
}

export const OLLAMA_HOSTED_ORIGIN_NOTE =
  'Ollama blocks browser requests from this site by default. Allow this origin with OLLAMA_ORIGINS, or use the Luminara Desktop app.';
