import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiBase, workerFetchWithAuthRetry } from '../../../services/apiClient';
import { Button } from '../../ui/Button';
import { ConfirmModal } from '../../ui/ConfirmModal';
import {
  API_KEY_SCOPE_META,
  ApiKeyRow,
  EMPTY_STATE_COPY,
  EXPIRY_PRESETS,
  REVEAL_ONCE_WARNING,
  buildLuminaraInferenceCurl,
  formatKeyRow,
  formatUsdCents,
  parseApiKeyList,
  redactKey,
} from './apiKeysTabUtils';
import { formatAuDate } from '../../../utils/formatAuDate';
import { buildCursorMcpServersJson, mcpHttpUrlFromApiBase } from '../../../services/mcp/cursorMcpSnippet';
import { AgentConnectionsPanel } from './AgentConnectionsPanel';
import { productTelemetry } from '../../../services/analytics/productTelemetry';
import { useAppAuth } from '../../../services/auth/useAppAuth';

type CreatedKey = { key: string; name: string; scopes: string[] };

type BillingSummaryView = {
  plan: string;
  planTitle: string;
  isPaid: boolean;
  activeUntil: number | null;
  budget: {
    usedCents: number;
    capCents: number;
    remainingCents: number | null;
    percentUsed: number;
    hardStopActive: boolean;
  };
  freeQuota: {
    auditsUsed: number;
    auditsLimit: number;
    askUsed: number;
    askLimit: number;
  } | null;
};

type ExpiryPresetId = (typeof EXPIRY_PRESETS)[number]['id'];

/**
 * Settings tab for Luminara-hosted MCP API keys (lm_live_*). The full key is
 * returned by the server only once, at creation: it lives exclusively in the
 * `created` state below and is wiped when the reveal modal closes. List and
 * revoke calls only ever touch id / name / prefix metadata.
 */
export const ApiKeysTab: React.FC = () => {
  const auth = useAppAuth();
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [accessDenied, setAccessDenied] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const [allowedScopes, setAllowedScopes] = useState<string[]>(['mcp:free', 'inference:free']);
  const [apiKeyRpmLimit, setApiKeyRpmLimit] = useState(20);
  const [billingSummary, setBillingSummary] = useState<BillingSummaryView | null>(null);
  const [name, setName] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<string[]>(['mcp:free', 'inference:free']);
  const [expiryPreset, setExpiryPreset] = useState<ExpiryPresetId>('never');
  const [monthlyCapUsd, setMonthlyCapUsd] = useState('');
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ApiKeyRow | null>(null);
  const [created, setCreated] = useState<CreatedKey | null>(null);
  const [copied, setCopied] = useState(false);
  const [snippetCopied, setSnippetCopied] = useState(false);
  const [curlCopied, setCurlCopied] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);
  const snippetTimer = useRef<number | undefined>(undefined);
  const curlTimer = useRef<number | undefined>(undefined);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const base = apiBase();
    if (!base) {
      setLoading(false);
      return;
    }
    try {
      const [keysRes, billingRes] = await Promise.allSettled([
        workerFetchWithAuthRetry(`${base}/api/api-keys`, { method: 'GET' }),
        workerFetchWithAuthRetry(`${base}/api/billing/summary`, { method: 'GET' }),
      ]);
      if (keysRes.status === 'rejected') throw keysRes.reason;
      const r = keysRes.value;
      if (r.status === 401) {
        setSignedOut(true);
        setKeys([]);
        setBillingSummary(null);
        return;
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = (await r.json()) as {
        mcpAccess?: unknown;
        allowedScopes?: unknown;
        apiKeyRpmLimit?: unknown;
      };
      setSignedOut(false);
      setAccessDenied(data.mcpAccess === false);
      const nextAllowed = Array.isArray(data.allowedScopes)
        ? data.allowedScopes.filter((s): s is string => typeof s === 'string')
        : ['mcp:free', 'inference:free'];
      setAllowedScopes(nextAllowed);
      setSelectedScopes((prev) => {
        const filtered = prev.filter((s) => nextAllowed.includes(s));
        return filtered.length > 0 ? filtered : nextAllowed.slice(0, 2);
      });
      if (typeof data.apiKeyRpmLimit === 'number' && data.apiKeyRpmLimit > 0) {
        setApiKeyRpmLimit(data.apiKeyRpmLimit);
      }
      setKeys(parseApiKeyList(data));

      if (billingRes.status === 'fulfilled' && billingRes.value.ok) {
        const b = (await billingRes.value.json().catch(() => null)) as BillingSummaryView & { ok?: boolean } | null;
        if (b && b.ok) setBillingSummary(b);
      }
    } catch {
      setError('Could not load API keys. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      window.clearTimeout(copyTimer.current);
      window.clearTimeout(snippetTimer.current);
      window.clearTimeout(curlTimer.current);
    };
  }, [load]);

  const toggleScope = (scope: string) => {
    if (!allowedScopes.includes(scope)) return;
    setSelectedScopes((prev) => {
      if (prev.includes(scope)) {
        return prev.length > 1 ? prev.filter((s) => s !== scope) : prev;
      }
      return [...prev, scope];
    });
  };

  const createKey = async () => {
    const base = apiBase();
    if (!base || creating) return;
    const trimmedCap = monthlyCapUsd.trim();
    let monthlyBudgetCents: number | undefined;
    if (trimmedCap) {
      const parsedUsd = Number(trimmedCap);
      if (!Number.isFinite(parsedUsd) || parsedUsd <= 0) {
        setError('Monthly spend cap must be a positive USD dollar amount (for example 15).');
        return;
      }
      monthlyBudgetCents = Math.max(1, Math.round(parsedUsd * 100));
    }
    const preset = EXPIRY_PRESETS.find((p) => p.id === expiryPreset);
    const expiresAt = preset && preset.days > 0 ? Date.now() + preset.days * 86_400_000 : undefined;
    setCreating(true);
    setError(null);
    try {
      const r = await workerFetchWithAuthRetry(`${base}/api/api-keys`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: name.trim() || 'MCP key',
          scopes: selectedScopes,
          ...(expiresAt ? { expiresAt } : {}),
          ...(monthlyBudgetCents ? { monthlyBudgetCents } : {}),
        }),
      });
      const data = (await r.json().catch(() => ({}))) as {
        ok?: boolean;
        key?: string;
        meta?: { scopes?: string[] };
        error?: string;
      };
      if (!r.ok || !data.ok || typeof data.key !== 'string') {
        throw new Error(data.error || `HTTP ${r.status}`);
      }
      // Reveal-once: full material goes into the modal, never the row list.
      setCreated({
        key: data.key,
        name: name.trim() || 'MCP key',
        scopes: Array.isArray(data.meta?.scopes) ? data.meta.scopes : selectedScopes,
      });
      productTelemetry.track('mcp_key_created', { source: 'settings' });
      setName('');
      setMonthlyCapUsd('');
      await load();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Key creation failed.');
    } finally {
      setCreating(false);
    }
  };

  const revokeKey = async (row: ApiKeyRow) => {
    const base = apiBase();
    if (!base || revokingId) return;
    setRevokingId(row.id);
    setError(null);
    try {
      const r = await workerFetchWithAuthRetry(`${base}/api/api-keys/${encodeURIComponent(row.id)}`, {
        method: 'DELETE',
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setKeys((prev) => prev.filter((k) => k.id !== row.id));
    } catch {
      setError('Revoke failed. Try again.');
    } finally {
      setRevokingId(null);
    }
  };

  const copyCreated = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.key);
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Copy failed. Select the key text and copy it manually.');
    }
  };

  const copyCursorSnippet = async () => {
    if (!created) return;
    try {
      const snippet = buildCursorMcpServersJson(mcpHttpUrlFromApiBase(apiBase()), created.key);
      await navigator.clipboard.writeText(snippet);
      productTelemetry.track('mcp_snippet_copied', { source: 'settings' });
      setSnippetCopied(true);
      window.clearTimeout(snippetTimer.current);
      snippetTimer.current = window.setTimeout(() => setSnippetCopied(false), 2000);
    } catch {
      setError('Copy failed. Select the text and copy it manually.');
    }
  };

  const copyCurlSnippet = async () => {
    if (!created) return;
    try {
      const origin = apiBase() || (typeof window !== 'undefined' ? window.location.origin : '');
      const snippet = buildLuminaraInferenceCurl(origin, created.key);
      await navigator.clipboard.writeText(snippet);
      setCurlCopied(true);
      window.clearTimeout(curlTimer.current);
      curlTimer.current = window.setTimeout(() => setCurlCopied(false), 2000);
    } catch {
      setError('Copy failed. Select the text and copy it manually.');
    }
  };

  const closeReveal = () => {
    setCreated(null);
    setCopied(false);
    setSnippetCopied(false);
    setCurlCopied(false);
  };

  const guest = signedOut || (!auth.loading && !auth.authenticated);

  return (
    <div className="space-y-3">
      <p className="text-xs text-gray-400 leading-relaxed">
        Hosted keys let MCP clients, scripts, and OpenAI-compatible tools call your Luminara Suite account. Key material exists only in the reveal dialog after creation.
      </p>

      {!guest && billingSummary && (
        <div className="p-3 rounded-xl bg-white/[0.02] border border-white/10 space-y-2" aria-label="Plan and monthly runway">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-gray-100">
              {billingSummary.planTitle} plan runway
            </span>
            <span className="text-[11px] font-mono text-gold-light">
              {apiKeyRpmLimit} RPM/key
            </span>
          </div>
          {billingSummary.budget.capCents > 0 ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-gray-300 font-mono">
                <span>Hosted spend this cycle</span>
                <span>
                  {formatUsdCents(billingSummary.budget.usedCents)} / {formatUsdCents(billingSummary.budget.capCents)}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="Monthly hosted API runway"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(billingSummary.budget.percentUsed)}
                className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden"
              >
                <div
                  className={billingSummary.budget.hardStopActive ? 'h-full bg-danger-400' : 'h-full bg-gold'}
                  style={{ width: `${Math.min(100, Math.max(0, billingSummary.budget.percentUsed))}%` }}
                />
              </div>
              {billingSummary.budget.hardStopActive && (
                <p className="text-[11px] text-danger-300" role="alert">
                  Monthly hosted API cap reached (HTTP 402 protection active). Upgrade or switch to BYOK keys.
                </p>
              )}
            </div>
          ) : (
            <p className="text-[11px] text-gray-400 leading-relaxed">
              Free tier includes {apiKeyRpmLimit} RPM for MCP + luminara-code inference
              {billingSummary.freeQuota
                ? ` (${billingSummary.freeQuota.auditsUsed}/${billingSummary.freeQuota.auditsLimit} audits, ${billingSummary.freeQuota.askUsed}/${billingSummary.freeQuota.askLimit} Ask today).`
                : '.'}
            </p>
          )}
        </div>
      )}

      <div className="p-3 rounded-xl bg-white/[0.02] border border-white/5 space-y-3">
        <label className="block text-[10px] font-mono uppercase tracking-wider text-gray-400" htmlFor="mcp-api-key-name">
          New key name
        </label>
        <div className="flex items-center gap-2">
          <input
            id="mcp-api-key-name"
            type="text"
            value={name}
            maxLength={64}
            onChange={(e) => setName(e.target.value)}
            placeholder="Cursor or CLI agent"
            className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-xs text-gray-200 placeholder:text-gray-600 outline-none focus-visible:ring-2 focus-visible:ring-gold"
          />
          <Button
            variant="primary"
            size="sm"
            onClick={createKey}
            loading={creating}
            disabled={creating || !apiBase() || guest || accessDenied}
          >
            Create key
          </Button>
        </div>

        <fieldset className="space-y-1.5">
          <legend className="text-[10px] font-mono uppercase tracking-wider text-gray-400">
            Allowed scopes
          </legend>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {Object.entries(API_KEY_SCOPE_META).map(([scopeId, meta]) => {
              const allowed = allowedScopes.includes(scopeId);
              const checked = selectedScopes.includes(scopeId);
              return (
                <label
                  key={scopeId}
                  className={`flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                    allowed
                      ? 'border-white/10 bg-black/30 text-gray-200 cursor-pointer'
                      : 'border-white/5 bg-black/20 text-gray-500 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!allowed}
                    onChange={() => toggleScope(scopeId)}
                    className="mt-0.5 accent-gold focus-visible:ring-2 focus-visible:ring-gold"
                  />
                  <span className="min-w-0">
                    <span className="block font-medium">
                      {meta.label}
                      {!allowed ? ' (Upgrade)' : ''}
                    </span>
                    <span className="block text-[10px] text-gray-400 leading-snug">{meta.description}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div>
            <label className="block text-[10px] font-mono uppercase tracking-wider text-gray-400 mb-1" htmlFor="mcp-api-key-expiry">
              Expiry
            </label>
            <select
              id="mcp-api-key-expiry"
              value={expiryPreset}
              onChange={(e) => setExpiryPreset(e.target.value as ExpiryPresetId)}
              className="w-full px-2.5 py-2 rounded-xl bg-black/40 border border-white/10 text-xs text-gray-200 outline-none focus-visible:ring-2 focus-visible:ring-gold"
            >
              {EXPIRY_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[10px] font-mono uppercase tracking-wider text-gray-400 mb-1" htmlFor="mcp-api-key-cap">
              Optional key cap (USD/mo)
            </label>
            <input
              id="mcp-api-key-cap"
              type="number"
              min="1"
              step="1"
              value={monthlyCapUsd}
              onChange={(e) => setMonthlyCapUsd(e.target.value)}
              placeholder="Inherit plan cap"
              className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-xs text-gray-200 placeholder:text-gray-600 outline-none focus-visible:ring-2 focus-visible:ring-gold"
            />
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-danger-300 leading-relaxed" role="alert">
          <span>{error}</span>
          <Button type="button" variant="ghost" size="xs" onClick={() => void load()}>
            Retry
          </Button>
        </div>
      )}
      {guest && (
        <p className="text-[11px] text-gray-400 leading-relaxed" role="status">
          Sign in (Overview tab) to manage hosted MCP keys.
        </p>
      )}
      {accessDenied && (
        <p className="text-[11px] text-warning-300 leading-relaxed" role="status">
          API key creation is disabled for this account right now. You can still revoke the keys listed here.
        </p>
      )}

      {loading ? (
        <p className="text-[11px] text-gray-500" role="status">Loading keys…</p>
      ) : !signedOut && !accessDenied && keys.length === 0 ? (
        <p className="text-[11px] text-gray-400 leading-relaxed" role="status">
          {EMPTY_STATE_COPY}
        </p>
      ) : (
        <ul className="space-y-2">
          {keys.map((k) => {
            const fmt = formatKeyRow(k);
            return (
              <li
                key={k.id}
                className="p-3 rounded-xl bg-white/[0.02] border border-white/5 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <span className="block text-xs font-bold text-gray-200 truncate">{fmt.label}</span>
                  <span className="block text-[10px] font-mono text-gray-400">
                    {redactKey(k.prefix)} · created {fmt.created} · {fmt.lastUsed}
                    {k.expiresAt ? ` · expires ${formatAuDate(k.expiresAt)}` : ''}
                    {typeof k.monthlyBudgetCents === 'number' && k.monthlyBudgetCents > 0
                      ? ` · cap ${formatUsdCents(k.monthlyBudgetCents)}/mo`
                      : ''}
                  </span>
                  {k.scopes && k.scopes.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {k.scopes.map((s) => (
                        <span
                          key={s}
                          className="px-1.5 py-0.5 rounded bg-white/5 border border-white/10 text-[9px] font-mono text-gray-300"
                        >
                          {s}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <Button
                  variant="ghost"
                  size="xs"
                  className="shrink-0 text-danger-400 hover:text-danger-300 hover:bg-danger-500/10"
                  onClick={() => setRevokeTarget(k)}
                  loading={revokingId === k.id}
                >
                  Revoke
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {!guest && <AgentConnectionsPanel />}

      {/* Reveal-once dialog: the ONLY place the full key ever exists client-side. */}
      {created && (
        <div
          className="fixed inset-0 z-[210] overflow-y-auto flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-200"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeReveal();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Key created"
            className="glass-morphism rounded-2xl shadow-2xl w-full max-w-md my-auto overflow-hidden bg-black/95 border border-gold/40 animate-in zoom-in-95 duration-200"
          >
            <div className="px-6 py-4 border-b bg-gradient-to-r from-gold/20 to-transparent border-gold/20">
              <h3 className="text-sm font-bold uppercase tracking-widest text-gold-light">
                Key created: {created.name}
              </h3>
            </div>
            <div className="px-6 py-4 space-y-3">
              <p className="text-xs text-warning-300 leading-relaxed font-bold">{REVEAL_ONCE_WARNING}</p>
              <p className="px-3 py-2 rounded-xl bg-black/60 border border-white/10 text-xs font-mono text-gray-100 break-all select-all">
                {created.key}
              </p>
            </div>
            <div className="px-6 py-4 border-t border-white/5 bg-black/40 flex flex-wrap items-center justify-end gap-3">
              <Button type="button" variant="secondary" size="sm" onClick={copyCreated}>
                {copied ? 'Copied' : 'Copy key'}
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={() => void copyCursorSnippet()}>
                {snippetCopied ? 'Copied snippet' : 'Copy Cursor snippet'}
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={() => void copyCurlSnippet()}>
                {curlCopied ? 'Copied curl' : 'Copy curl snippet'}
              </Button>
              <Button type="button" variant="primary" size="sm" onClick={closeReveal}>
                Done
              </Button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={revokeTarget !== null}
        title="Revoke this key?"
        description={
          revokeTarget
            ? `"${revokeTarget.name}" (${redactKey(revokeTarget.prefix)}) stops working immediately. Clients using it will get 401. This cannot be undone.`
            : undefined
        }
        confirmLabel="Revoke key"
        variant="danger"
        onCancel={() => setRevokeTarget(null)}
        onConfirm={() => {
          const target = revokeTarget;
          setRevokeTarget(null);
          if (target) void revokeKey(target);
        }}
      />
    </div>
  );
};
