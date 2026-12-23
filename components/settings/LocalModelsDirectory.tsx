import React, { useEffect, useMemo, useState } from 'react';
import { Button } from '../ui/Button';
import { configService } from '../../services/configService';
import {
  catalogToolBadge,
  isChatCapableOllamaModel,
  LOCAL_MODEL_CATALOG,
  OLLAMA_HOSTED_ORIGIN_NOTE,
  OLLAMA_LOCAL_DIRECTORY_URL,
  ollamaPullCommand,
  RAM_TIER_LABEL,
  type LocalCatalogModel,
  type LocalModelRamTier,
} from '../../services/llm/localModelCatalog';
import {
  huggingFaceGgufFilesUrl,
  huggingFaceModelPageUrl,
  ollamaHfPullCommand,
  ollamaHfPullName,
  searchHuggingFaceGguf,
  type HuggingFaceGgufModel,
} from '../../services/llm/huggingFaceGguf';
import {
  cancelOllamaPull,
  getOllamaPullView,
  listInstalledOllamaModels,
  selectOllamaChatModel,
  startOllamaPull,
  subscribeOllamaPull,
  type OllamaPullSnapshot,
} from '../../services/llm/ollamaPull';
import {
  DEFAULT_LOCAL_OPENAI_BASE_URL,
  getLocalOpenAiBaseUrl,
  getLocalOpenAiModel,
  isLocalOpenAiProbeAllowed,
  setLocalOpenAiBaseUrl,
  setLocalOpenAiModel,
  testLocalOpenAiCompat,
} from '../../services/llm/localOpenAiCompat';

const RAM_FILTERS: Array<LocalModelRamTier | 'all'> = ['all', '8gb', '16gb', '32gb+', '48gb+'];

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

function CapabilityPills({ model }: { model: LocalCatalogModel }) {
  return (
    <div className="flex flex-wrap gap-1">
      <span className={`text-[9px] px-1.5 py-0.5 rounded border font-bold ${model.supportsTools ? 'bg-success-500/20 text-success-400 border-success-500/30' : 'bg-warning-500/15 text-warning-400 border-warning-500/30'}`}>
        {catalogToolBadge(model)}
      </span>
      <span className="text-[9px] px-1.5 py-0.5 rounded border border-white/15 text-gray-300">
        {RAM_TIER_LABEL[model.ramTier]} typical RAM
      </span>
      {model.capabilities.filter((cap) => cap !== 'tools').map((cap) => (
        <span key={cap} className="text-[9px] px-1.5 py-0.5 rounded border border-white/15 text-gray-300 uppercase tracking-wider">
          {cap}
        </span>
      ))}
    </div>
  );
}

export const LocalModelsDirectory: React.FC = () => {
  const probeAllowed = configService.isOllamaDaemonProbeAllowed();
  const [ramFilter, setRamFilter] = useState<LocalModelRamTier | 'all'>('all');
  const [installed, setInstalled] = useState<string[]>([]);
  const [installedState, setInstalledState] = useState<'idle' | 'loading' | 'ready' | 'error' | 'cors'>('idle');
  const [installedTick, setInstalledTick] = useState(0);
  const [activeModel, setActiveModel] = useState(() => configService.getOllamaModel());
  const [hfQuery, setHfQuery] = useState('');
  const [hfModels, setHfModels] = useState<HuggingFaceGgufModel[]>([]);
  const [hfState, setHfState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [hfError, setHfError] = useState('');
  const [copied, setCopied] = useState('');
  const [pullName, setPullName] = useState(() => getOllamaPullView().name);
  const [pullSnap, setPullSnap] = useState<OllamaPullSnapshot | null>(() => getOllamaPullView().snap);
  const [pullError, setPullError] = useState(() => getOllamaPullView().error);
  const [openaiUrl, setOpenaiUrl] = useState(() => getLocalOpenAiBaseUrl());
  const [openaiModel, setOpenaiModel] = useState(() => getLocalOpenAiModel());
  const [openaiModels, setOpenaiModels] = useState<string[]>([]);
  const [openaiStatus, setOpenaiStatus] = useState('');
  const [openaiTesting, setOpenaiTesting] = useState(false);

  const catalog = useMemo(
    () => (ramFilter === 'all' ? LOCAL_MODEL_CATALOG : LOCAL_MODEL_CATALOG.filter((model) => model.ramTier === ramFilter)),
    [ramFilter],
  );

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!probeAllowed) {
        if (!cancelled) {
          setInstalled([]);
          setInstalledState('idle');
        }
        return;
      }
      setInstalledState('loading');
      const result = await listInstalledOllamaModels();
      if (cancelled) return;
      if (!result.allowed) {
        setInstalled([]);
        setInstalledState('idle');
        return;
      }
      setInstalled(result.models);
      setInstalledState(result.available ? 'ready' : result.corsBlocked ? 'cors' : 'error');
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [probeAllowed, installedTick]);

  useEffect(() => {
    const sync = () => {
      const view = getOllamaPullView();
      setPullName(view.name);
      setPullSnap(view.snap);
      setPullError(view.error);
      if (!view.name && view.snap?.status === 'success' && !view.error) {
        setInstalledTick((tick) => tick + 1);
      }
    };
    sync();
    return subscribeOllamaPull(sync);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setHfState('loading');
      setHfError('');
      void searchHuggingFaceGguf(hfQuery, { signal: controller.signal }).then((result) => {
        if (controller.signal.aborted) return;
        if (!result.ok) {
          if (result.message === 'Search cancelled.') return;
          setHfModels([]);
          setHfState('error');
          setHfError(result.message);
          return;
        }
        setHfModels(result.models);
        setHfState('ready');
      });
    }, 300);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [hfQuery]);

  useEffect(() => {
    if (!isLocalOpenAiProbeAllowed()) return;
    void testLocalOpenAiCompat().then((result) => {
      if (!result.success) return;
      setOpenaiModels(result.models);
      setOpenaiStatus(result.message);
    });
  }, []);

  const markCopied = (key: string) => {
    setCopied(key);
    window.setTimeout(() => setCopied((current) => (current === key ? '' : current)), 1500);
  };

  const startPull = (name: string) => {
    if (!probeAllowed || pullName) return;
    void startOllamaPull(name);
  };

  return (
    <div className="space-y-4">
      <div className="p-3 rounded-xl bg-white/[0.02] border border-white/10 space-y-2">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h4 className="text-[10px] font-bold uppercase tracking-widest text-gold-light">Local Models Directory</h4>
            <p className="text-[10px] text-gray-400 mt-1">
              Curated Ollama names for Suite, plus live Hugging Face GGUF search. Tool badges mark models that can run Suite audits.
            </p>
          </div>
          <a
            href={OLLAMA_LOCAL_DIRECTORY_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 text-[10px] text-gold-light underline focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none rounded"
          >
            Browse Ollama local models
          </a>
        </div>
        {!probeAllowed && (
          <p className="text-[10px] text-gray-400">
            This hosted page does not contact a local Ollama daemon unless you save a custom endpoint.
            Copy an <code className="text-gold-light">ollama pull</code> command, or use one-click install in the Luminara Desktop app.
            {' '}{OLLAMA_HOSTED_ORIGIN_NOTE}
          </p>
        )}
      </div>

      {probeAllowed && (
        <section className="p-3 rounded-xl bg-white/[0.02] border border-white/10 space-y-2" aria-labelledby="installed-local-models">
          <div className="flex items-center justify-between">
            <h4 id="installed-local-models" className="text-[10px] font-bold uppercase tracking-widest text-gold-light">Installed on this machine</h4>
            <Button variant="ghost" size="none" onClick={() => setInstalledTick((tick) => tick + 1)} className="px-2 py-0.5 rounded text-[10px] font-mono text-gold-light border border-gold/30">
              Refresh
            </Button>
          </div>
          {installedState === 'loading' && <p className="text-[10px] text-gray-400">Checking the local Ollama daemon.</p>}
          {installedState === 'error' && <p className="text-[10px] text-warning-400">Ollama is not reachable at {configService.getOllamaEndpoint()}.</p>}
          {installedState === 'cors' && <p className="text-[10px] text-warning-400">{OLLAMA_HOSTED_ORIGIN_NOTE}</p>}
          {installedState === 'ready' && installed.length === 0 && <p className="text-[10px] text-gray-400">No models are installed yet.</p>}
          {installed.length > 0 && (
            <ul className="space-y-1">
              {installed.map((name) => (
                <li key={name} className="flex items-center justify-between gap-2">
                  <code className="text-[10px] text-gray-200">{name}</code>
                  {isChatCapableOllamaModel(name) ? (
                    <Button
                      variant={activeModel === name ? 'success' : 'secondary'}
                      size="none"
                      onClick={() => {
                        selectOllamaChatModel(name);
                        setActiveModel(name);
                      }}
                      className="px-2 py-0.5 rounded text-[10px]"
                    >
                      {activeModel === name ? 'Active' : 'Use this model'}
                    </Button>
                  ) : (
                    <span className="text-[9px] text-gray-400">Embedding only</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="p-3 rounded-xl bg-white/[0.02] border border-white/10 space-y-3" aria-labelledby="suite-local-shortlist">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 id="suite-local-shortlist" className="text-[10px] font-bold uppercase tracking-widest text-gold-light">Suite shortlist</h4>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by typical RAM">
            {RAM_FILTERS.map((tier) => (
              <button
                key={tier}
                type="button"
                onClick={() => setRamFilter(tier)}
                aria-pressed={ramFilter === tier}
                className={`px-2 py-0.5 rounded text-[10px] border focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none ${ramFilter === tier ? 'border-gold text-gold-light' : 'border-white/15 text-gray-400'}`}
              >
                {tier === 'all' ? 'All' : RAM_TIER_LABEL[tier]}
              </button>
            ))}
          </div>
        </div>
        <ul className="space-y-2">
          {catalog.map((model) => {
            const command = ollamaPullCommand(model.ollamaName);
            const installedAlready = installed.includes(model.ollamaName) || installed.some((name) => name.startsWith(`${model.ollamaName}:`));
            return (
              <li key={model.ollamaName} className="p-2 rounded-lg border border-white/10 space-y-1">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs text-white font-bold">{model.label}</p>
                    <code className="text-[10px] text-gray-400">{model.ollamaName}</code>
                  </div>
                  {installedAlready && <span className="text-[9px] text-success-400 font-bold">Installed</span>}
                </div>
                <p className="text-[10px] text-gray-400">{model.summary}</p>
                <CapabilityPills model={model} />
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button
                    variant="ghost"
                    size="none"
                    onClick={() => void copyText(command).then((ok) => ok && markCopied(command))}
                    className="px-2 py-0.5 rounded text-[10px] border border-white/15"
                  >
                    {copied === command ? 'Copied' : 'Copy pull command'}
                  </Button>
                  {probeAllowed && !installedAlready && (
                    <Button
                      variant="secondary"
                      size="none"
                      disabled={Boolean(pullName)}
                      onClick={() => void startPull(model.ollamaName)}
                      className="px-2 py-0.5 rounded text-[10px]"
                    >
                      {pullName === model.ollamaName ? 'Downloading' : 'Download'}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {(pullName || pullSnap || pullError) && (
        <section className="p-3 rounded-xl bg-white/[0.02] border border-white/10 space-y-2" aria-live="polite">
          <div className="flex items-center justify-between">
            <p className="text-[10px] text-gray-300">{pullName ? `Downloading ${pullName}` : pullSnap?.status || 'Download'}</p>
            {pullName && (
              <Button variant="danger" size="none" onClick={() => cancelOllamaPull()} className="px-2 py-0.5 rounded text-[10px]">
                Cancel
              </Button>
            )}
          </div>
          {pullSnap && (
            <div className="h-1.5 rounded bg-white/10 overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pullSnap.percent ?? 0}>
              <div className="h-full bg-gold" style={{ width: `${pullSnap.percent ?? 8}%` }} />
            </div>
          )}
          {pullError && <p className="text-[10px] text-warning-400">{pullError}</p>}
        </section>
      )}

      <section className="p-3 rounded-xl bg-white/[0.02] border border-white/10 space-y-2" aria-labelledby="hf-gguf-search">
        <h4 id="hf-gguf-search" className="text-[10px] font-bold uppercase tracking-widest text-gold-light">Hugging Face GGUF search</h4>
        <label htmlFor="hf-gguf-query" className="block text-[10px] font-bold uppercase tracking-widest text-gray-400">Search GGUF models</label>
        <input
          id="hf-gguf-query"
          type="search"
          value={hfQuery}
          onChange={(e) => setHfQuery(e.target.value)}
          placeholder="llama, qwen, mistral"
          className="w-full bg-black/60 border border-white/15 focus:border-gold rounded-xl px-4 py-2 text-xs text-white font-mono placeholder:text-gray-500 focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none"
        />
        {hfState === 'loading' && <p className="text-[10px] text-gray-400">Searching Hugging Face.</p>}
        {hfState === 'error' && <p className="text-[10px] text-warning-400">{hfError}</p>}
        {hfState === 'ready' && hfModels.length === 0 && <p className="text-[10px] text-gray-400">No GGUF models matched that search.</p>}
        <ul className="space-y-2">
          {hfModels.map((model) => {
            const command = ollamaHfPullCommand(model.id);
            const pullNameForModel = ollamaHfPullName(model.id);
            return (
              <li key={model.id} className="p-2 rounded-lg border border-white/10 space-y-1">
                <a href={huggingFaceModelPageUrl(model.id)} target="_blank" rel="noopener noreferrer" className="text-xs text-gold-light underline focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none rounded">
                  {model.id}
                </a>
                <p className="text-[10px] text-gray-400">
                  <a href={huggingFaceGgufFilesUrl(model.id)} target="_blank" rel="noopener noreferrer" className="underline">GGUF files</a>
                  {model.pipelineTag ? ` · ${model.pipelineTag}` : ''}
                  {model.downloads != null ? ` · ${model.downloads.toLocaleString()} Hugging Face downloads` : ''}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="ghost"
                    size="none"
                    onClick={() => void copyText(command).then((ok) => ok && markCopied(command))}
                    className="px-2 py-0.5 rounded text-[10px] border border-white/15"
                  >
                    {copied === command ? 'Copied' : 'Copy pull command'}
                  </Button>
                  {probeAllowed && (
                    <Button
                      variant="secondary"
                      size="none"
                      disabled={Boolean(pullName)}
                      onClick={() => void startPull(pullNameForModel)}
                      className="px-2 py-0.5 rounded text-[10px]"
                    >
                      {pullName === pullNameForModel ? 'Downloading' : 'Download'}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="p-3 rounded-xl bg-white/[0.02] border border-white/10 space-y-2" aria-labelledby="local-openai-compat">
        <h4 id="local-openai-compat" className="text-[10px] font-bold uppercase tracking-widest text-gold-light">OpenAI-compatible local server</h4>
        <p className="text-[10px] text-gray-400">
          LM Studio, llama-server, and vLLM can expose an OpenAI-compatible base URL. Save the URL to use that server for chat and tool calls. Hosted pages skip the default {DEFAULT_LOCAL_OPENAI_BASE_URL} probe until you save a URL or click Test.
        </p>
        <label htmlFor="local-openai-base" className="block text-[10px] font-bold uppercase tracking-widest text-gray-400">Base URL</label>
        <input
          id="local-openai-base"
          type="text"
          value={openaiUrl}
          onChange={(e) => setOpenaiUrl(e.target.value)}
          placeholder={DEFAULT_LOCAL_OPENAI_BASE_URL}
          className="w-full bg-black/60 border border-white/15 focus:border-gold rounded-xl px-4 py-2 text-xs text-white font-mono placeholder:text-gray-500 focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none"
        />
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="none"
            loading={openaiTesting}
            onClick={() => {
              setOpenaiTesting(true);
              void testLocalOpenAiCompat({ baseUrl: openaiUrl, explicit: true }).then((result) => {
                setOpenaiTesting(false);
                setOpenaiStatus(`${result.success ? 'OK' : 'Failed'}: ${result.message}`);
                setOpenaiModels(result.models);
              });
            }}
            className="px-2 py-0.5 rounded text-[10px]"
          >
            Test
          </Button>
          <Button
            variant="ghost"
            size="none"
            onClick={() => {
              setLocalOpenAiBaseUrl(openaiUrl);
              setOpenaiUrl(getLocalOpenAiBaseUrl());
              setOpenaiStatus('Saved.');
            }}
            className="px-2 py-0.5 rounded text-[10px] border border-white/15"
          >
            Save URL
          </Button>
        </div>
        {openaiStatus && <p className="text-[10px] text-gray-300">{openaiStatus}</p>}
        {openaiModels.length > 0 && (
          <div>
            <label htmlFor="local-openai-model" className="block text-[10px] font-bold uppercase tracking-widest text-gray-400 mb-1">Model</label>
            <select
              id="local-openai-model"
              value={openaiModel}
              onChange={(e) => {
                setOpenaiModel(e.target.value);
                setLocalOpenAiModel(e.target.value);
                if (e.target.value) {
                  configService.setChatModelPreference({ mode: 'manual', provider: 'localopenai', model: e.target.value });
                }
              }}
              className="w-full bg-black/60 border border-white/15 focus:border-gold rounded-xl px-4 py-2 text-xs text-white font-mono focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none"
            >
              <option value="">Select a model</option>
              {openaiModels.map((id) => (
                <option key={id} value={id}>{id}</option>
              ))}
            </select>
          </div>
        )}
      </section>
    </div>
  );
};
