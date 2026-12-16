import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiBase, workerFetchWithAuthRetry } from '../../../services/apiClient';
import {
  CONNECTOR_CATALOG,
  type ConnectorCatalogEntry,
  type ConnectorCategory,
  type ConnectorStatus,
  type DiscoveredMcpTool,
  type ExternalAuthKind,
  type OAuthDiscoveryMetadata,
  type ToolManifestDiff,
} from '../../../services/connectors/catalog';
import { Button } from '../../ui/Button';
import { ConfirmModal } from '../../ui/ConfirmModal';
import {
  CONNECTOR_STATUS_STYLE as STATUS_STYLE,
  ConnectorCard,
  type InstalledConnectorView as InstalledConnector,
} from './ConnectorCard';

type NativeConnector = {
  catalogId: 'gsc_readonly' | 'luminara_crm';
  name: string;
  enabled: boolean;
  connected: boolean;
  status: ConnectorStatus;
  detail: string;
};

type ProbePreview = {
  ok: boolean;
  status?: ConnectorStatus;
  endpointUrl?: string;
  tools?: DiscoveredMcpTool[];
  toolSummary?: { total: number; read: number; write: number; destructive: number; suspicious: number };
  recommendedAllowedTools?: string[];
  manifestHash?: string | null;
  oauthMetadata?: OAuthDiscoveryMetadata | null;
  error?: string;
  latencyMs?: number;
};

const CATEGORIES: ReadonlyArray<{ id: ConnectorCategory | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'cms', label: 'CMS' },
  { id: 'seo', label: 'SEO' },
  { id: 'crm', label: 'CRM' },
  { id: 'productivity', label: 'Productivity' },
  { id: 'dev', label: 'Dev' },
  { id: 'docs', label: 'Docs' },
  { id: 'comms', label: 'Comms' },
];

interface ConnectorsTabProps {
  initialConnectorId?: string | null;
  onOpenAccountTab?: () => void;
}

export const ConnectorsTab: React.FC<ConnectorsTabProps> = ({ initialConnectorId, onOpenAccountTab }) => {
  const [connectors, setConnectors] = useState<InstalledConnector[]>([]);
  const [nativeList, setNativeList] = useState<NativeConnector[]>([]);
  const [loading, setLoading] = useState(true);
  const [signedOut, setSignedOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [expandedId, setExpandedId] = useState<string | null>(initialConnectorId ?? null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<InstalledConnector | null>(null);

  // Catalog search & inline setup
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<ConnectorCategory | 'all'>('all');
  const [setupEntry, setSetupEntry] = useState<ConnectorCatalogEntry | null>(null);
  const [setupEndpoint, setSetupEndpoint] = useState('');
  const [setupHeaderName, setSetupHeaderName] = useState('X-API-Key');
  const [setupSecret, setSetupSecret] = useState('');
  const [installingId, setInstallingId] = useState<string | null>(null);

  // Custom remote MCP form
  const [customOpen, setCustomOpen] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customUrl, setCustomUrl] = useState('');
  const [customAuth, setCustomAuth] = useState<ExternalAuthKind>('none');
  const [customHeader, setCustomHeader] = useState('X-API-Key');
  const [customSecret, setCustomSecret] = useState('');
  const [probingCustom, setProbingCustom] = useState(false);
  const [customPreview, setCustomPreview] = useState<ProbePreview | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const base = apiBase();
    if (!base) {
      setLoading(false);
      return;
    }
    try {
      const res = await workerFetchWithAuthRetry(`${base}/api/mcp-connectors`, { method: 'GET' });
      if (res.status === 401) {
        setSignedOut(true);
        setConnectors([]);
        setLoading(false);
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { connectors?: InstalledConnector[]; native?: NativeConnector[] };
      setSignedOut(false);
      setConnectors(data.connectors ?? []);
      setNativeList(data.native ?? []);
    } catch {
      setError('Could not load connectors. Try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (initialConnectorId) setExpandedId(initialConnectorId);
    if (typeof window === 'undefined' || !window.location?.search) return;
    const params = new URLSearchParams(window.location.search);
    const oauthState = params.get('oauth');
    if (oauthState === 'ok') {
      setNotice('OAuth sign-in complete. Your encrypted token was saved and the connector was probed.');
    } else if (oauthState === 'error') {
      const reason = params.get('reason') || 'unknown';
      const msg: Record<string, string> = {
        denied: 'OAuth sign-in was cancelled or denied by the provider.',
        invalid_state: 'OAuth link expired or belonged to another session. Start sign-in again.',
        token_exchange_failed: 'Provider rejected the OAuth token exchange. Try again or paste a Bearer token.',
        encryption_unconfigured: 'Connector encryption key is not configured on the server yet.',
      };
      setError(msg[reason] ?? 'OAuth sign-in did not complete. Try again or paste a Bearer token.');
    }
  }, [initialConnectorId]);

  const installedByCatalog = useMemo(() => {
    const map = new Map<string, InstalledConnector>();
    for (const c of connectors) {
      if (c.catalogId && !map.has(c.catalogId)) map.set(c.catalogId, c);
    }
    return map;
  }, [connectors]);

  const nativeByCatalog = useMemo(() => {
    return new Map<string, NativeConnector>(nativeList.map((n) => [n.catalogId, n]));
  }, [nativeList]);

  const filteredCatalog = useMemo(() => {
    const q = query.trim().toLowerCase();
    return CONNECTOR_CATALOG.filter((entry) => {
      if (category !== 'all' && entry.category !== category) return false;
      if (!q) return true;
      return (
        entry.name.toLowerCase().includes(q) ||
        entry.id.toLowerCase().includes(q) ||
        entry.description.toLowerCase().includes(q) ||
        entry.aliases.some((a) => a.toLowerCase().includes(q))
      );
    });
  }, [query, category]);

  const openExpand = (c: InstalledConnector) => {
    setExpandedId((prev) => (prev === c.id ? null : c.id));
  };

  const replaceConnector = (next: InstalledConnector) => {
    setConnectors((prev) => {
      const exists = prev.some((c) => c.id === next.id);
      return exists ? prev.map((c) => (c.id === next.id ? next : c)) : [next, ...prev];
    });
  };

  const mutateConnector = async (id: string, body: Record<string, unknown>, okMessage: string) => {
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      const res = await workerFetchWithAuthRetry(`${apiBase()}/api/mcp-connectors/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as { connector?: InstalledConnector; error?: string };
      if (!res.ok || !data.connector) throw new Error(data.error || `HTTP ${res.status}`);
      replaceConnector(data.connector);
      setNotice(okMessage);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Update failed.');
    } finally {
      setBusyId(null);
    }
  };

  const startOAuth = async (c: InstalledConnector) => {
    setBusyId(c.id);
    setError(null);
    setNotice(null);
    try {
      const res = await workerFetchWithAuthRetry(`${apiBase()}/api/mcp-connectors/${encodeURIComponent(c.id)}/oauth/start`, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as { authorizeUrl?: string; error?: string };
      if (!res.ok || !data.authorizeUrl) throw new Error(data.error || `HTTP ${res.status}`);
      window.location.assign(data.authorizeUrl);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start OAuth sign-in.');
      setBusyId(null);
    }
  };

  const probeInstalled = async (c: InstalledConnector) => {
    setBusyId(c.id);
    setError(null);
    setNotice(null);
    try {
      const res = await workerFetchWithAuthRetry(`${apiBase()}/api/mcp-connectors/${encodeURIComponent(c.id)}/probe`, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as { connector?: InstalledConnector; diff?: ToolManifestDiff | null; error?: string };
      if (!res.ok || !data.connector) throw new Error(data.error || `HTTP ${res.status}`);
      replaceConnector(data.connector);
      if (data.diff?.drifted) {
        setExpandedId(c.id);
        setNotice(`${c.name} changed its tool manifest since pinning. Review the diff before re-pinning.`);
      } else {
        setNotice(`Probed ${c.name}: ${STATUS_STYLE[data.connector.status].label.toLowerCase()} (${data.connector.tools.length} tools).`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Probe failed.');
    } finally {
      setBusyId(null);
    }
  };

  const removeConnector = async (target: InstalledConnector) => {
    setBusyId(target.id);
    setError(null);
    setNotice(null);
    try {
      const res = await workerFetchWithAuthRetry(`${apiBase()}/api/mcp-connectors/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
      });
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      setConnectors((prev) => prev.filter((c) => c.id !== target.id));
      if (expandedId === target.id) setExpandedId(null);
      setNotice(`Disconnected ${target.name}.`);
    } catch {
      setError(`Could not disconnect ${target.name}. Try again.`);
    } finally {
      setBusyId(null);
    }
  };

  const installConnector = async (payload: Record<string, unknown>, label: string, key: string) => {
    setInstallingId(key);
    setError(null);
    setNotice(null);
    try {
      const res = await workerFetchWithAuthRetry(`${apiBase()}/api/mcp-connectors`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as {
        connector?: InstalledConnector;
        alreadyInstalled?: boolean;
        error?: string;
      };
      if (!res.ok || !data.connector) throw new Error(data.error || `HTTP ${res.status}`);
      replaceConnector(data.connector);
      setSetupEntry(null);
      setSetupEndpoint('');
      setSetupSecret('');
      setCustomOpen(false);
      setCustomName('');
      setCustomUrl('');
      setCustomSecret('');
      setCustomPreview(null);
      if (data.connector.status === 'needs_auth' || data.connector.status === 'drift_detected') {
        setExpandedId(data.connector.id);
      }
      setNotice(
        data.alreadyInstalled
          ? `${label} is already saved on your account.`
          : data.connector.status === 'connected'
            ? `Connected ${label} (${data.connector.allowedTools.length}/${data.connector.tools.length} read-only tools enabled).`
            : `Saved ${label} (${STATUS_STYLE[data.connector.status].label.toLowerCase()}). Finish setup below.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : `Could not connect ${label}.`);
    } finally {
      setInstallingId(null);
    }
  };

  const handleCatalogClick = (entry: ConnectorCatalogEntry) => {
    const existing = installedByCatalog.get(entry.id);
    if (existing) {
      openExpand(existing);
      return;
    }
    if (entry.authKind === 'native') {
      if (onOpenAccountTab) onOpenAccountTab();
      setNotice(
        entry.nativeKind === 'gsc'
          ? 'Connect Google Search Console under Account -> Search Console.'
          : 'Activate Luminara CRM from the CRM bar or Account settings.',
      );
      return;
    }
    if (entry.authKind === 'manual') {
      setNotice(entry.firstAction);
      return;
    }
    if (!entry.requiresEndpointInput && entry.authKind === 'none') {
      void installConnector({ catalogId: entry.id }, entry.name, entry.id);
      return;
    }
    setSetupEntry(entry);
    setSetupEndpoint(entry.endpointUrl ?? '');
    setSetupHeaderName(entry.defaultHeaderName);
    setSetupSecret('');
  };

  const runCustomProbe = async () => {
    setProbingCustom(true);
    setError(null);
    setCustomPreview(null);
    try {
      const res = await workerFetchWithAuthRetry(`${apiBase()}/api/mcp-connectors/probe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          endpointUrl: customUrl.trim(),
          authKind: customAuth,
          authHeaderName: customAuth === 'header' ? customHeader.trim() : undefined,
          authHeaderValue: customSecret.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { probe?: ProbePreview; error?: string };
      setCustomPreview(data.probe ?? { ok: false, error: data.error || `HTTP ${res.status}` });
    } catch {
      setCustomPreview({ ok: false, error: 'Probe request failed.' });
    } finally {
      setProbingCustom(false);
    }
  };

  if (signedOut) {
    return (
      <div className="p-4 rounded-xl bg-white/[0.02] border border-white/10 space-y-2 text-xs text-gray-300">
        <p className="font-bold text-gold-light uppercase tracking-wider text-[11px]">Sign in required</p>
        <p className="leading-relaxed">
          Sign in to connect external services. Credentials are encrypted with AES-256-GCM at rest on your account and are never shared with AI agents in chat.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5 text-xs text-gray-200">
      <div className="space-y-1">
        <h4 className="text-[11px] font-bold uppercase tracking-wider text-gold-light">Connectors</h4>
        <p className="text-[11px] text-gray-400 leading-relaxed">
          Changes here save directly to your account. Every remote connector is checked for SSRF, scanned for suspicious tool descriptions, pinned by SHA-256 hash, and starts read-only. Secrets stay in this encrypted vault and are never shown to agents.
        </p>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-xl bg-danger-500/10 border border-danger-500/30 text-[11px] text-danger-300 flex items-center justify-between gap-2 flex-wrap">
          <span>{error}</span>
          <Button variant="ghost" size="xs" onClick={() => void load()}>Retry</Button>
        </div>
      )}

      {notice && (
        <p role="status" className="p-3 rounded-xl bg-gold/10 border border-gold/30 text-[11px] text-gold-light leading-relaxed">
          {notice}
        </p>
      )}

      {/* Installed connectors */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h5 className="text-[10px] font-mono uppercase tracking-wider text-gray-400">
            Installed ({connectors.length})
          </h5>
          <Button variant="ghost" size="xs" onClick={() => void load()} disabled={loading}>
            Refresh
          </Button>
        </div>

        {loading ? (
          <div className="space-y-2" aria-busy="true" aria-label="Loading connectors">
            <div className="h-14 rounded-xl bg-white/5 animate-pulse" />
            <div className="h-14 rounded-xl bg-white/5 animate-pulse" />
          </div>
        ) : connectors.length === 0 ? (
          <p className="p-3 rounded-xl bg-white/[0.02] border border-white/5 text-[11px] text-gray-400">
            No remote connectors added yet. Pick one from the catalog below or paste a public HTTPS endpoint.
          </p>
        ) : (
          <ul className="space-y-2">
            {connectors.map((c) => (
              <ConnectorCard
                key={c.id}
                connector={c}
                expanded={expandedId === c.id}
                busy={busyId === c.id}
                onToggleExpand={() => openExpand(c)}
                onProbe={() => void probeInstalled(c)}
                onStartOAuth={() => void startOAuth(c)}
                onMutate={(body, msg) => mutateConnector(c.id, body, msg)}
                onRequestDelete={() => setDeleteTarget(c)}
              />
            ))}
          </ul>
        )}
      </section>

      {/* Catalog */}
      <section className="space-y-3 pt-2 border-t border-white/10">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h5 className="text-[10px] font-mono uppercase tracking-wider text-gray-400">Add a connector</h5>
          <Button variant="ghost" size="xs" onClick={() => setCustomOpen((v) => !v)}>
            {customOpen ? 'Close custom URL' : 'Add custom HTTPS URL'}
          </Button>
        </div>

        {customOpen && (
          <div className="p-3 rounded-xl bg-white/[0.02] border border-gold/30 space-y-2.5">
            <p className="text-[11px] text-gray-300">
              Preview any public HTTPS MCP endpoint before saving. Local commands (npx or uvx) run on your own machine and cannot execute on hosted Luminara.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label htmlFor="custom-conn-name" className="block text-[10px] text-gray-400 mb-1">Name</label>
                <input
                  id="custom-conn-name"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="My MCP Server"
                  maxLength={80}
                  className="w-full rounded-lg border border-white/10 bg-black/70 px-2.5 py-1.5 text-[11px] text-white"
                />
              </div>
              <div>
                <label htmlFor="custom-conn-auth" className="block text-[10px] text-gray-400 mb-1">Auth mode</label>
                <select
                  id="custom-conn-auth"
                  value={customAuth}
                  onChange={(e) => setCustomAuth(e.target.value as ExternalAuthKind)}
                  className="w-full rounded-lg border border-white/10 bg-black/70 px-2.5 py-1.5 text-[11px] text-white"
                >
                  <option value="none">None (public)</option>
                  <option value="bearer">Bearer token</option>
                  <option value="header">Custom header</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="custom-conn-url" className="block text-[10px] text-gray-400 mb-1">Endpoint URL (HTTPS)</label>
              <input
                id="custom-conn-url"
                type="url"
                value={customUrl}
                onChange={(e) => setCustomUrl(e.target.value)}
                placeholder="https://example.com/mcp"
                className="w-full rounded-lg border border-white/10 bg-black/70 px-2.5 py-1.5 text-[11px] text-white"
              />
            </div>
            {customAuth === 'header' && (
              <div>
                <label htmlFor="custom-conn-hdr" className="block text-[10px] text-gray-400 mb-1">Header name</label>
                <input
                  id="custom-conn-hdr"
                  value={customHeader}
                  onChange={(e) => setCustomHeader(e.target.value)}
                  className="w-full rounded-lg border border-white/10 bg-black/70 px-2.5 py-1.5 text-[11px] text-white"
                />
              </div>
            )}
            {customAuth !== 'none' && (
              <div>
                <label htmlFor="custom-conn-secret" className="block text-[10px] text-gray-400 mb-1">Credential value</label>
                <input
                  id="custom-conn-secret"
                  type="password"
                  autoComplete="off"
                  value={customSecret}
                  onChange={(e) => setCustomSecret(e.target.value)}
                  placeholder="Optional during preview; encrypted when saved"
                  className="w-full rounded-lg border border-white/10 bg-black/70 px-2.5 py-1.5 text-[11px] text-white"
                />
              </div>
            )}
            <div className="flex items-center gap-2 flex-wrap">
              <Button variant="secondary" size="xs" disabled={!customUrl.trim() || probingCustom} loading={probingCustom} onClick={() => void runCustomProbe()}>
                Preview & probe
              </Button>
              <Button
                variant="primary"
                size="xs"
                disabled={!customUrl.trim() || installingId === 'custom'}
                loading={installingId === 'custom'}
                onClick={() =>
                  void installConnector(
                    {
                      name: customName.trim() || undefined,
                      endpointUrl: customUrl.trim(),
                      authKind: customAuth,
                      authHeaderName: customAuth === 'header' ? customHeader.trim() : undefined,
                      authHeaderValue: customSecret.trim() || undefined,
                    },
                    customName.trim() || customUrl.trim(),
                    'custom',
                  )
                }
              >
                Connect
              </Button>
            </div>
            {customPreview && (
              <div className={`p-2.5 rounded-lg border text-[11px] ${customPreview.ok ? 'bg-black/50 border-white/10 text-gray-200' : 'bg-danger-500/10 border-danger-500/30 text-danger-300'}`}>
                {customPreview.ok && customPreview.toolSummary ? (
                  customPreview.status === 'needs_auth' ? (
                    <p>Endpoint requires authentication (HTTP 401/403). Save it and add your token above.</p>
                  ) : (
                    <p className="font-mono text-[10px] tabular-nums">
                      Found {customPreview.toolSummary.total} tools ({customPreview.toolSummary.read} read, {customPreview.toolSummary.write} write, {customPreview.toolSummary.destructive} destructive, {customPreview.toolSummary.suspicious} flagged). Default enabled: {customPreview.recommendedAllowedTools?.length ?? 0}.
                    </p>
                  )
                ) : (
                  <p>{customPreview.error || 'Probe failed.'}</p>
                )}
              </div>
            )}
          </div>
        )}

        <div className="space-y-2">
          <label htmlFor="connector-search" className="sr-only">Search connectors</label>
          <input
            id="connector-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search connectors (WordPress, Cloudflare, Linear, GitHub...)"
            className="w-full rounded-lg border border-white/10 bg-black/70 px-3 py-2 text-xs text-white"
          />
          <div className="flex items-center gap-1.5 flex-wrap">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
                className={`px-2 py-1 rounded-lg border text-[10px] font-mono uppercase tracking-wider transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold ${
                  category === cat.id
                    ? 'bg-gold/15 border-gold/40 text-gold-light'
                    : 'bg-white/[0.02] border-white/10 text-gray-400 hover:text-gray-200'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        {setupEntry && (
          <div className="p-3 rounded-xl bg-white/[0.03] border border-gold/40 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-gold-light text-xs">Connect {setupEntry.name}</span>
              <Button variant="ghost" size="xs" onClick={() => setSetupEntry(null)}>Cancel</Button>
            </div>
            <p className="text-[11px] text-gray-300 leading-relaxed">{setupEntry.safetyProfile}</p>
            {setupEntry.requiresEndpointInput && (
              <div>
                <label htmlFor="setup-endpoint" className="block text-[10px] text-gray-400 mb-1">Endpoint URL (HTTPS)</label>
                <input
                  id="setup-endpoint"
                  type="url"
                  value={setupEndpoint}
                  onChange={(e) => setSetupEndpoint(e.target.value)}
                  placeholder={setupEntry.setupFields.find((f) => f.key === 'endpointUrl')?.placeholder}
                  className="w-full rounded-lg border border-white/10 bg-black/70 px-2.5 py-1.5 text-[11px] text-white"
                />
              </div>
            )}
            {setupEntry.authKind === 'header' && (
              <div>
                <label htmlFor="setup-hdr" className="block text-[10px] text-gray-400 mb-1">Auth header name</label>
                <input
                  id="setup-hdr"
                  value={setupHeaderName}
                  onChange={(e) => setSetupHeaderName(e.target.value)}
                  className="w-full rounded-lg border border-white/10 bg-black/70 px-2.5 py-1.5 text-[11px] text-white"
                />
              </div>
            )}
            {(setupEntry.authKind === 'bearer' || setupEntry.authKind === 'header' || setupEntry.authKind === 'oauth') && (
              <div>
                <label htmlFor="setup-secret" className="block text-[10px] text-gray-400 mb-1">
                  {setupEntry.authKind === 'oauth' ? 'Access token (optional Bearer)' : setupEntry.authKind === 'header' ? 'Secret header value' : 'Access token (Bearer)'}
                </label>
                <input
                  id="setup-secret"
                  type="password"
                  autoComplete="off"
                  value={setupSecret}
                  onChange={(e) => setSetupSecret(e.target.value)}
                  placeholder="Leave blank to save now and authenticate later"
                  className="w-full rounded-lg border border-white/10 bg-black/70 px-2.5 py-1.5 text-[11px] text-white"
                />
                {setupEntry.authKind === 'oauth' && (
                  <p className="text-[10px] text-gray-400 mt-1">
                    Leave blank to use Sign in with OAuth (PKCE) after saving, or paste a Bearer token if your provider does not accept automatic client registration.
                  </p>
                )}
              </div>
            )}
            <Button
              variant="primary"
              size="xs"
              disabled={(setupEntry.requiresEndpointInput && !setupEndpoint.trim()) || installingId === setupEntry.id}
              loading={installingId === setupEntry.id}
              onClick={() =>
                void installConnector(
                  {
                    catalogId: setupEntry.id,
                    endpointUrl: setupEntry.requiresEndpointInput ? setupEndpoint.trim() : undefined,
                    authHeaderName: setupEntry.authKind === 'header' ? setupHeaderName.trim() : undefined,
                    authHeaderValue: setupSecret.trim() || undefined,
                  },
                  setupEntry.name,
                  setupEntry.id,
                )
              }
            >
              Save & probe
            </Button>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {filteredCatalog.map((entry) => {
            const installed = installedByCatalog.get(entry.id);
            const native = nativeByCatalog.get(entry.id);
            const status = installed ? installed.status : native ? native.status : null;
            const actionLabel = installed
              ? installed.status === 'needs_auth'
                ? 'Authenticate'
                : 'Manage'
              : entry.authKind === 'native'
                ? native?.connected
                  ? 'Connected'
                  : 'Open Account'
                : entry.authKind === 'manual'
                  ? 'How it works'
                  : 'Connect';
            return (
              <div
                key={entry.id}
                className="p-3 rounded-xl bg-white/[0.02] border border-white/10 flex flex-col justify-between gap-2.5"
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-gray-100 text-xs">{entry.name}</span>
                    {status ? (
                      <span className={`px-1.5 py-0.5 rounded border text-[9px] font-mono uppercase ${STATUS_STYLE[status].cls}`}>
                        {STATUS_STYLE[status].label}
                      </span>
                    ) : (
                      <span className="px-1.5 py-0.5 rounded border border-white/10 text-[9px] font-mono uppercase text-gray-400">
                        {entry.authKind === 'none' ? 'Public' : entry.authKind}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-gray-400 leading-relaxed">{entry.description}</p>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[9px] font-mono uppercase text-gray-500">{entry.category}</span>
                  <Button
                    variant={installed ? 'ghost' : 'secondary'}
                    size="xs"
                    loading={installingId === entry.id}
                    onClick={() => handleCatalogClick(entry)}
                  >
                    {actionLabel}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
        {filteredCatalog.length === 0 && (
          <p className="text-[11px] text-gray-400 text-center py-2">
            No catalog connectors match "{query}". Use "Add custom HTTPS URL" above to connect any public MCP server.
          </p>
        )}
      </section>

      <ConfirmModal
        open={deleteTarget !== null}
        title="Disconnect this connector?"
        description={deleteTarget ? `"${deleteTarget.name}" and its encrypted credential will be removed from your account.` : undefined}
        confirmLabel="Disconnect"
        variant="danger"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          const target = deleteTarget;
          setDeleteTarget(null);
          if (target) void removeConnector(target);
        }}
      />
    </div>
  );
};
