import React, { useEffect, useState } from 'react';
import type {
  ConnectorStatus,
  DiscoveredMcpTool,
  ExternalAuthKind,
  OAuthDiscoveryMetadata,
  ToolManifestDiff,
} from '../../../services/connectors/catalog';
import { Button } from '../../ui/Button';

export type PendingDrift = {
  hash: string;
  tools: DiscoveredMcpTool[];
  diff: ToolManifestDiff;
  detectedAt: number;
};

export type InstalledConnectorView = {
  id: string;
  projectId: string | null;
  catalogId: string | null;
  name: string;
  endpointUrl: string;
  authKind: ExternalAuthKind;
  authHeaderName: string;
  hasCredential: boolean;
  enabled: boolean;
  status: ConnectorStatus;
  allowedTools: string[];
  tools: DiscoveredMcpTool[];
  toolSummary: { total: number; read: number; write: number; destructive: number; suspicious: number };
  manifestHash: string | null;
  pendingDrift: PendingDrift | null;
  oauthMetadata: OAuthDiscoveryMetadata | null;
  instructions: string | null;
  lastProbedAt: number | null;
  lastError: string | null;
  firstAction: string;
};

export const CONNECTOR_STATUS_STYLE: Record<ConnectorStatus, { label: string; cls: string }> = {
  connected: { label: 'Connected', cls: 'bg-success-500/10 text-success-400 border-success-500/30' },
  needs_auth: { label: 'Needs auth', cls: 'bg-warning-500/10 text-warning-300 border-warning-500/30' },
  drift_detected: { label: 'Drift detected', cls: 'bg-danger-500/10 text-danger-300 border-danger-500/30' },
  error: { label: 'Error', cls: 'bg-danger-500/10 text-danger-300 border-danger-500/30' },
  needs_probe: { label: 'Not probed', cls: 'bg-white/5 text-gray-300 border-white/10' },
  disabled: { label: 'Disabled', cls: 'bg-white/5 text-gray-400 border-white/10' },
  unavailable: { label: 'Unavailable', cls: 'bg-white/5 text-gray-400 border-white/10' },
};

const RISK_STYLE: Record<'read' | 'write' | 'destructive', string> = {
  read: 'bg-success-500/10 text-success-400 border-success-500/20',
  write: 'bg-warning-500/10 text-warning-300 border-warning-500/20',
  destructive: 'bg-danger-500/10 text-danger-300 border-danger-500/20',
};

interface ConnectorCardProps {
  connector: InstalledConnectorView;
  expanded: boolean;
  busy: boolean;
  onToggleExpand: () => void;
  onProbe: () => void;
  onStartOAuth: () => void;
  onMutate: (body: Record<string, unknown>, okMessage: string) => Promise<void>;
  onRequestDelete: () => void;
}

export const ConnectorCard: React.FC<ConnectorCardProps> = ({
  connector: c,
  expanded,
  busy,
  onToggleExpand,
  onProbe,
  onStartOAuth,
  onMutate,
  onRequestDelete,
}) => {
  const [authKind, setAuthKind] = useState<ExternalAuthKind>(c.authKind === 'none' ? 'bearer' : c.authKind);
  const [headerName, setHeaderName] = useState(c.authHeaderName);
  const [secretValue, setSecretValue] = useState('');
  const [allowList, setAllowList] = useState<string[]>(c.allowedTools);
  const [notes, setNotes] = useState(c.instructions ?? '');

  useEffect(() => {
    setAuthKind(c.authKind === 'none' ? 'bearer' : c.authKind);
    setHeaderName(c.authHeaderName);
    setAllowList(c.allowedTools);
    setNotes(c.instructions ?? '');
  }, [c.authKind, c.authHeaderName, c.allowedTools, c.instructions]);

  const badge = CONNECTOR_STATUS_STYLE[c.status];

  return (
    <li
      className={`rounded-xl bg-white/[0.02] border ${c.status === 'drift_detected' ? 'border-danger-500/40' : expanded ? 'border-gold/40' : 'border-white/10'} p-3 space-y-3`}
    >
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-bold text-gray-100 truncate">{c.name}</span>
            <span className={`px-1.5 py-0.5 rounded border text-[9px] font-mono uppercase ${badge.cls}`}>
              {badge.label}
            </span>
            {c.toolSummary.suspicious > 0 && (
              <span className="px-1.5 py-0.5 rounded border text-[9px] font-mono uppercase bg-danger-500/10 text-danger-300 border-danger-500/30">
                {c.toolSummary.suspicious} flagged
              </span>
            )}
          </div>
          <p className="text-[10px] font-mono text-gray-400 break-all">{c.endpointUrl}</p>
          <p className="text-[10px] font-mono text-gray-400 tabular-nums">
            {c.allowedTools.length}/{c.tools.length} tools enabled
            {c.manifestHash ? ` · pin sha256:${c.manifestHash.slice(0, 10)}` : ''}
            {c.hasCredential ? ' · credential saved' : ''}
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
          <Button variant="ghost" size="xs" onClick={onProbe} loading={busy}>
            Probe
          </Button>
          <Button variant="secondary" size="xs" onClick={onToggleExpand} aria-expanded={expanded}>
            {expanded ? 'Hide' : c.status === 'needs_auth' ? 'Authenticate' : c.status === 'drift_detected' ? 'Review diff' : 'Manage'}
          </Button>
        </div>
      </div>

      {c.lastError && c.status === 'error' && (
        <p className="text-[11px] text-danger-300 leading-relaxed">{c.lastError}</p>
      )}

      {expanded && (
        <div className="pt-3 border-t border-white/10 space-y-4">
          {c.pendingDrift && (
            <div className="p-3 rounded-xl bg-danger-500/10 border border-danger-500/30 space-y-2">
              <p className="text-[11px] font-bold text-danger-300">
                Tool manifest changed since pinning (calls paused)
              </p>
              <ul className="text-[10px] font-mono text-gray-200 space-y-1">
                {c.pendingDrift.diff.added.length > 0 && (
                  <li>Added: {c.pendingDrift.diff.added.join(', ')}</li>
                )}
                {c.pendingDrift.diff.removed.length > 0 && (
                  <li>Removed: {c.pendingDrift.diff.removed.join(', ')}</li>
                )}
                {c.pendingDrift.diff.modified.map((m) => (
                  <li key={m.name}>
                    Changed: {m.name} ({m.reasons.join(', ')})
                    {m.riskEscalated ? ` [risk ${m.previousRisk} -> ${m.nextRisk}]` : ''}
                    {m.newlySuspicious ? ' [flagged]' : ''}
                  </li>
                ))}
              </ul>
              <p className="text-[10px] text-gray-300">
                Re-pinning drops removed, risk-escalated, and flagged tools from the allowlist automatically.
              </p>
              <Button
                variant="secondary"
                size="xs"
                loading={busy}
                onClick={() => void onMutate({ approveDrift: true }, `Re-pinned ${c.name} to sha256:${c.pendingDrift!.hash.slice(0, 10)}.`)}
              >
                Approve and re-pin manifest
              </Button>
            </div>
          )}

          <div className="space-y-2">
            <p className="text-[10px] font-mono uppercase tracking-wider text-gray-400">Authentication</p>
            {(c.authKind === 'oauth' || Boolean(c.oauthMetadata?.authorizationServers?.length)) && (
              <div className="p-2.5 rounded-lg bg-white/[0.02] border border-white/10 space-y-2">
                <p className="text-[11px] text-gray-300 leading-relaxed">
                  {c.oauthMetadata?.authorizationServers?.length
                    ? `OAuth server discovered (${c.oauthMetadata.authorizationServers[0]}). `
                    : 'Supports OAuth 2.1 with PKCE. '}
                  Sign in with OAuth below, or paste a personal access token (Bearer) if the provider does not allow automatic client registration.
                </p>
                <Button variant="primary" size="xs" loading={busy} onClick={onStartOAuth}>
                  {c.hasCredential ? 'Reconnect with OAuth' : 'Sign in with OAuth'}
                </Button>
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label htmlFor={`auth-kind-${c.id}`} className="block text-[10px] text-gray-400 mb-1">
                  Auth mode
                </label>
                <select
                  id={`auth-kind-${c.id}`}
                  value={authKind}
                  onChange={(e) => setAuthKind(e.target.value as ExternalAuthKind)}
                  className="w-full rounded-lg border border-white/10 bg-black/70 px-2.5 py-1.5 text-[11px] text-white"
                >
                  <option value="none">None (public)</option>
                  <option value="bearer">Bearer token</option>
                  <option value="header">Custom header</option>
                  <option value="oauth">OAuth (Bearer token)</option>
                </select>
              </div>
              {authKind === 'header' && (
                <div>
                  <label htmlFor={`auth-hdr-${c.id}`} className="block text-[10px] text-gray-400 mb-1">
                    Header name
                  </label>
                  <input
                    id={`auth-hdr-${c.id}`}
                    value={headerName}
                    onChange={(e) => setHeaderName(e.target.value)}
                    placeholder="X-API-Key"
                    className="w-full rounded-lg border border-white/10 bg-black/70 px-2.5 py-1.5 text-[11px] text-white"
                  />
                </div>
              )}
            </div>
            {authKind !== 'none' && (
              <div>
                <label htmlFor={`auth-val-${c.id}`} className="block text-[10px] text-gray-400 mb-1">
                  {authKind === 'header' ? 'Secret header value' : 'Access token'}
                </label>
                <input
                  id={`auth-val-${c.id}`}
                  type="password"
                  autoComplete="off"
                  value={secretValue}
                  onChange={(e) => setSecretValue(e.target.value)}
                  placeholder={c.hasCredential ? 'Saved (enter a new value to rotate)' : 'Paste secret value'}
                  className="w-full rounded-lg border border-white/10 bg-black/70 px-2.5 py-1.5 text-[11px] text-white"
                />
              </div>
            )}
            <div className="flex items-center gap-2 flex-wrap">
              {authKind !== 'none' && (
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={busy || !secretValue.trim()}
                  onClick={async () => {
                    await onMutate(
                      { authKind, authHeaderName: headerName, authHeaderValue: secretValue },
                      `Saved credential and re-probed ${c.name}.`,
                    );
                    setSecretValue('');
                  }}
                >
                  Save credential & probe
                </Button>
              )}
              {c.hasCredential && (
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => void onMutate({ clearCredential: true }, `Cleared credential for ${c.name}.`)}
                >
                  Clear credential
                </Button>
              )}
            </div>
          </div>

          {c.tools.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <p className="text-[10px] font-mono uppercase tracking-wider text-gray-400">
                  Tool allowlist ({allowList.length}/{c.tools.length})
                </p>
                <button
                  type="button"
                  onClick={() => setAllowList(c.tools.filter((t) => t.risk === 'read' && !t.suspicious).map((t) => t.name))}
                  className="text-[10px] text-gold underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold rounded"
                >
                  Read-only safe defaults
                </button>
              </div>
              <ul className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                {c.tools.map((tool) => {
                  const checked = allowList.includes(tool.name);
                  return (
                    <li key={tool.name} className="p-2 rounded-lg bg-black/40 border border-white/5 flex items-start gap-2">
                      <input
                        id={`tool-${c.id}-${tool.name}`}
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setAllowList((prev) =>
                            e.target.checked ? [...new Set([...prev, tool.name])] : prev.filter((n) => n !== tool.name),
                          );
                        }}
                        className="mt-0.5 accent-gold"
                      />
                      <label htmlFor={`tool-${c.id}-${tool.name}`} className="min-w-0 flex-1 cursor-pointer space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-[10px] text-gray-100 break-all">{tool.name}</span>
                          <span className={`px-1 py-0 rounded border text-[9px] font-mono uppercase ${RISK_STYLE[tool.risk]}`}>
                            {tool.risk}
                          </span>
                          {tool.suspicious && (
                            <span className="px-1 py-0 rounded border text-[9px] font-mono uppercase bg-danger-500/15 text-danger-300 border-danger-500/30">
                              flagged: {tool.flags.join(', ')}
                            </span>
                          )}
                        </div>
                        {tool.description && (
                          <p className="text-[10px] text-gray-400 line-clamp-2">{tool.description}</p>
                        )}
                      </label>
                    </li>
                  );
                })}
              </ul>
              <Button
                variant="secondary"
                size="xs"
                loading={busy}
                onClick={() => void onMutate({ allowedTools: allowList }, `Saved allowlist for ${c.name}.`)}
              >
                Save allowlist
              </Button>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor={`notes-${c.id}`} className="block text-[10px] font-mono uppercase tracking-wider text-gray-400">
              Usage instructions (optional)
            </label>
            <textarea
              id={`notes-${c.id}`}
              rows={2}
              maxLength={1000}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Only read issues in the SEO project."
              className="w-full rounded-lg border border-white/10 bg-black/70 px-2.5 py-1.5 text-[11px] text-white"
            />
            <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
              <Button
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() => void onMutate({ instructions: notes.trim() || null }, `Saved instructions for ${c.name}.`)}
              >
                Save instructions
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => void onMutate({ enabled: !c.enabled }, `${c.enabled ? 'Disabled' : 'Enabled'} ${c.name}.`)}
                >
                  {c.enabled ? 'Disable' : 'Enable'}
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  className="text-danger-400 hover:text-danger-300 hover:bg-danger-500/10"
                  disabled={busy}
                  onClick={onRequestDelete}
                >
                  Disconnect
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </li>
  );
};
