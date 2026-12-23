export const HUGGING_FACE_MODELS_API = 'https://huggingface.co/api/models';
export const HUGGING_FACE_GGUF_LIMIT = 20;

const REPO_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/;

export interface HuggingFaceGgufModel {
  id: string;
  downloads: number | null;
  likes: number | null;
  pipelineTag: string | null;
  tags: string[];
}

function isHuggingFaceRepoId(id: string): boolean {
  return REPO_ID_RE.test(id.trim());
}

export function huggingFaceGgufSearchUrl(query: string, limit = HUGGING_FACE_GGUF_LIMIT): string {
  const params = new URLSearchParams({
    filter: 'gguf',
    limit: String(Math.max(1, Math.min(limit, 50))),
    sort: 'downloads',
  });
  const trimmed = query.trim();
  if (trimmed) params.set('search', trimmed);
  return `${HUGGING_FACE_MODELS_API}?${params.toString()}`;
}

export function huggingFaceModelPageUrl(id: string): string {
  return `https://huggingface.co/${id.trim()}`;
}

export function huggingFaceGgufFilesUrl(id: string): string {
  return `https://huggingface.co/${id.trim()}/tree/main`;
}

/** Ollama pull name for a Hugging Face GGUF repo. */
export function ollamaHfPullName(repoId: string): string {
  return `hf.co/${repoId.trim()}`;
}

export function ollamaHfPullCommand(repoId: string): string {
  return `ollama pull ${ollamaHfPullName(repoId)}`;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function parseHuggingFaceGgufModels(payload: unknown): HuggingFaceGgufModel[] {
  if (!Array.isArray(payload)) return [];
  const models: HuggingFaceGgufModel[] = [];
  const seen = new Set<string>();
  for (const row of payload) {
    if (!row || typeof row !== 'object') continue;
    const record = row as Record<string, unknown>;
    const id = String(record.id || record.modelId || '').trim();
    if (!isHuggingFaceRepoId(id) || seen.has(id)) continue;
    const tags = Array.isArray(record.tags)
      ? record.tags.map((tag) => String(tag || '').trim()).filter(Boolean)
      : [];
    if (tags.length > 0 && !tags.some((tag) => tag.toLowerCase() === 'gguf')) continue;
    seen.add(id);
    models.push({
      id,
      downloads: asFiniteNumber(record.downloads),
      likes: asFiniteNumber(record.likes),
      pipelineTag: typeof record.pipeline_tag === 'string' && record.pipeline_tag.trim()
        ? record.pipeline_tag.trim()
        : null,
      tags,
    });
  }
  return models;
}

export type HuggingFaceSearchResult =
  | { ok: true; models: HuggingFaceGgufModel[] }
  | { ok: false; message: string };

export async function searchHuggingFaceGguf(
  query: string,
  opts: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<HuggingFaceSearchResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(huggingFaceGgufSearchUrl(query), { signal: opts.signal });
    if (!res.ok) {
      return { ok: false, message: `Hugging Face search failed (HTTP ${res.status}).` };
    }
    const payload: unknown = await res.json().catch(() => null);
    return { ok: true, models: parseHuggingFaceGgufModels(payload) };
  } catch (err) {
    if (opts.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      return { ok: false, message: 'Search cancelled.' };
    }
    return { ok: false, message: 'Could not reach Hugging Face. Check the connection and try again.' };
  }
}
