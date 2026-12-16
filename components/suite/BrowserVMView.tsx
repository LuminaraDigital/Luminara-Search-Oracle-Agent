import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppView } from '../../types';
import { ICONS } from '../ui/icons';
import { Button } from '../ui/Button';
import {
  browserStreamWebSocketUrl,
  fetchBrowserMeshStatus,
  invokeBrowserMeshRpc,
  revokeBrowserMeshPairing,
  runBrowserRenderedAudit,
  startBrowserMeshPairing,
  type BrowserMeshPairStart,
  type BrowserMeshStatus,
  type MeshBotScreen,
  type RenderedAuditResult,
} from '../../services/browserAction/browserMeshClient';
import { draftPersistenceService, DRAFT_KEYS } from '../../services/state/draftPersistenceService';

export interface BrowserVMViewProps {
  onSelectView: (view: AppView) => void;
  initialUrl?: string;
}

const DEFAULT_BOTS: MeshBotScreen[] = [
  { id: 'oracle', name: 'Oracle', role: 'Live Research & Verified Answers' },
  { id: 'audit', name: 'Instant Audit', role: 'Rendered DOM, Schema & CWV Inspector' },
  { id: 'research', name: 'Remy Research', role: 'Cross-Tab Competitor & Citation Scout' },
  { id: 'vision', name: 'Vision Auditor', role: 'Viewport Screenshot & UI Teardown' },
  { id: 'data-analyst', name: 'Dana Analyst', role: 'Structured Table & Batch Extractor' },
  { id: 'enquiry', name: 'Enquiry Desk', role: 'Booking & Outcomes Verification' },
];

function toSafeFrameUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\r\n]+$/.test(trimmed)) return trimmed;
  if (/^[A-Za-z0-9+/=\r\n]+$/.test(trimmed)) return `data:image/jpeg;base64,${trimmed}`;
  return null;
}

export const BrowserVMView: React.FC<BrowserVMViewProps> = ({ onSelectView, initialUrl }) => {
  const [status, setStatus] = useState<BrowserMeshStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [pairing, setPairing] = useState<BrowserMeshPairStart | null>(null);
  const [pairBusy, setPairBusy] = useState(false);
  const [targetUrl, setTargetUrl] = useState(initialUrl || 'https://luminarasuite.com');
  const [activeBot, setActiveBot] = useState<string>('oracle');
  const [takeoverActive, setTakeoverActive] = useState(false);
  const [liveFrame, setLiveFrame] = useState<string | null>(null);
  const [auditBusy, setAuditBusy] = useState(false);
  const [spillBusy, setSpillBusy] = useState(false);
  const [auditResult, setAuditResult] = useState<RenderedAuditResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const activeBotRef = useRef(activeBot);
  activeBotRef.current = activeBot;

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await fetchBrowserMeshStatus();
      setStatus(next);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to reach Browser Mesh status');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!status?.paired || !status.online || typeof WebSocket === 'undefined') {
      wsRef.current?.close();
      wsRef.current = null;
      return;
    }
    const ws = new WebSocket(browserStreamWebSocketUrl());
    wsRef.current = ws;
    ws.onopen = () => {
      try {
        ws.send(JSON.stringify({ type: 'select_bot', bot_id: activeBotRef.current }));
      } catch {
        // Ignore send errors while socket settles.
      }
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { type?: string; data_base64?: string; takeover?: boolean };
        if (msg.type === 'frame' && msg.data_base64) {
          const safe = toSafeFrameUrl(msg.data_base64);
          if (safe) setLiveFrame(safe);
        } else if (msg.type === 'bot_event' && typeof msg.takeover === 'boolean') {
          setTakeoverActive(msg.takeover);
        }
      } catch {
        // Ignore non-JSON frames.
      }
    };
    return () => {
      ws.close();
      wsRef.current = null;
    };
  }, [status?.paired, status?.online]);

  const handleStartPair = async () => {
    setPairBusy(true);
    setErrorMsg(null);
    try {
      const res = await startBrowserMeshPairing('Luminara Desktop');
      if (!res.ok) {
        setErrorMsg(res.error || 'Could not generate pairing code');
      } else {
        setPairing(res);
        await refresh();
      }
    } finally {
      setPairBusy(false);
    }
  };

  const handleRevoke = async () => {
    setPairBusy(true);
    try {
      await revokeBrowserMeshPairing();
      setPairing(null);
      setLiveFrame(null);
      setAuditResult(null);
      await refresh();
    } finally {
      setPairBusy(false);
    }
  };

  const handleRunLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetUrl.trim()) return;
    setAuditBusy(true);
    setErrorMsg(null);
    try {
      const res = await runBrowserRenderedAudit(targetUrl.trim(), true);
      setAuditResult(res);
      const nextFrame = toSafeFrameUrl(res.screenshot_base64);
      if (nextFrame) {
        setLiveFrame(nextFrame);
      }
      if (!res.ok && res.error) {
        setErrorMsg(res.error);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to run live rendered audit.');
    } finally {
      setAuditBusy(false);
    }
  };

  const handleLoadSpill = async () => {
    const spillId = auditResult?.spill_id;
    if (!spillId || spillBusy) return;
    setSpillBusy(true);
    setErrorMsg(null);
    try {
      const res = (await invokeBrowserMeshRpc('fetch_spill', {
        spill_id: spillId,
      })) as unknown as RenderedAuditResult & { payload?: RenderedAuditResult };
      const next = res.payload ? { ...res, ...res.payload } : res;
      if (next.ok !== false) {
        setAuditResult(next);
        const spillFrame = toSafeFrameUrl(next.screenshot_base64);
        if (spillFrame) {
          setLiveFrame(spillFrame);
        }
      } else {
        setErrorMsg(next.error || 'Could not load full spilled snapshot.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not load full spilled snapshot.');
    } finally {
      setSpillBusy(false);
    }
  };

  const handleTakeoverToggle = async () => {
    const method = takeoverActive ? 'resume_from_takeover' : 'takeover';
    const res = await invokeBrowserMeshRpc(method, {});
    if (res.ok) {
      setTakeoverActive(!takeoverActive);
    }
  };

  const handoffToSuiteView = (nextView: AppView) => {
    const cleanUrl = auditResult?.url || targetUrl.trim();
    if (cleanUrl) {
      draftPersistenceService.setDraft(DRAFT_KEYS.AUDIT_URL, cleanUrl);
    }
    onSelectView(nextView);
  };

  const bots = status?.bots && status.bots.length > 0 ? status.bots : DEFAULT_BOTS;

  return (
    <div className="w-full max-w-6xl mx-auto p-4 md:p-6 space-y-6 text-ink animate-fade-in">
      <header className="rounded-2xl border border-rule bg-surface-1 p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-2 max-w-2xl">
          <div className="inline-flex items-center gap-2 rounded-full border border-gold/40 bg-gold/10 px-3 py-0.5 text-[10px] font-mono font-medium text-gold">
            <ICONS.Network className="h-3.5 w-3.5" />
            <span>CLOUDFLARE DURABLE OBJECT MESH · ZERO AWS / AZURE</span>
          </div>
          <h1 className="text-2xl md:text-3xl font-display text-gold-light">Luminara Browser VM Studio</h1>
          <p className="text-xs md:text-sm text-ink-2">
            Dedicated watchable Chromium VM fabric for all Luminara Suite apps. Bots browse through your paired
            Luminara Browser node over an outbound Cloudflare Durable Object tunnel with instant human Take the Wheel
            preemption and signed LUM-SIG-V2 receipts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-mono border ${
              status?.online
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : status?.paired
                  ? 'border-warning-500/40 bg-warning-500/15 text-warning-300'
                  : 'border-rule bg-surface-2 text-ink-2'
            }`}
          >
            <span className={`h-2 w-2 rounded-full ${status?.online ? 'bg-emerald-400' : status?.paired ? 'bg-warning-400' : 'bg-ink-2'}`} />
            {loading ? 'Checking mesh...' : status?.online ? 'Node Online' : status?.paired ? 'Node Paired (Offline)' : 'Not Paired'}
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={() => void refresh()} className="min-h-11 font-mono text-xs">
            <ICONS.Refresh className="h-3.5 w-3.5 mr-1.5" />
            Refresh
          </Button>
          <a
            href={status?.downloadUrl || 'https://github.com/LuminaraDigital/Luminara-Browser/releases/latest'}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl border border-rule bg-surface-2 px-3 py-2 min-h-11 text-xs font-mono text-ink hover:border-gold/50 transition-colors"
          >
            <ICONS.Download className="h-3.5 w-3.5 text-gold" />
            <span>Luminara Browser Host</span>
          </a>
        </div>
      </header>

      {errorMsg && (
        <div role="alert" className="rounded-xl border border-danger-500/40 bg-danger-500/10 px-4 py-3 text-xs text-danger-300 font-mono">
          {errorMsg}
        </div>
      )}

      {/* Per-Bot Virtual Computer Selector */}
      <section className="rounded-2xl border border-rule bg-surface-1 p-5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-xs font-mono uppercase tracking-wider text-ink-2">Suite Bot Virtual Screens</h2>
          <span className="text-[11px] font-mono text-ink-2">
            Relay: {status?.browserMeshUrl || 'https://browser.luminarasuite.com'}
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {bots.map((bot) => {
            const selected = activeBot === bot.id;
            return (
              <button
                key={bot.id}
                type="button"
                onClick={() => {
                  setActiveBot(bot.id);
                  if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
                    try {
                      wsRef.current.send(JSON.stringify({ type: 'select_bot', bot_id: bot.id }));
                    } catch {
                      // Ignore transient socket close race.
                    }
                  }
                }}
                className={`text-left rounded-xl border p-3.5 transition-all ${
                  selected
                    ? 'border-gold/60 bg-gold/10'
                    : 'border-rule bg-surface-2 hover:border-gold/30'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-ink">{bot.name}</span>
                  <span className="text-[10px] font-mono uppercase text-gold">{selected ? 'Active Screen' : bot.id}</span>
                </div>
                <p className="text-xs text-ink-2 mt-1">{bot.role}</p>
              </button>
            );
          })}
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Pairing & Controls */}
        <section className="lg:col-span-5 rounded-2xl border border-rule bg-surface-1 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-ink">1. Pair Your Luminara Browser Host</h2>
            {status?.paired && (
              <Button type="button" variant="ghost" size="sm" disabled={pairBusy} onClick={() => void handleRevoke()} className="text-xs text-danger-400 font-mono">
                Revoke Node
              </Button>
            )}
          </div>
          <p className="text-xs text-ink-2 leading-relaxed">
            No port forwarding or cloud VM bills. Your local Luminara Browser connects outbound over TLS WebSockets to
            Cloudflare Durable Objects (`browser.luminarasuite.com`).
          </p>
          {status?.fallbackLabel ? (
            <p role="status" className="text-xs text-ink-2 leading-relaxed">
              {status.fallbackLabel}
            </p>
          ) : (
            <p className="text-xs text-ink-2 leading-relaxed">
              Pair a Windows node to browse on your machine. When no node is paired, reads can use the hosted Luminara Browser API. The status line names which one is in use.
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="primary" size="sm" disabled={pairBusy} onClick={() => void handleStartPair()} className="min-h-11 font-mono text-xs">
              <ICONS.Zap className="h-3.5 w-3.5 mr-1.5" />
              {pairing?.code ? 'Generate New Code' : 'Generate 6-Digit Pairing Code'}
            </Button>
            {status?.paired && (
              <Button
                type="button"
                variant={takeoverActive ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => void handleTakeoverToggle()}
                className="min-h-11 font-mono text-xs"
              >
                <ICONS.Stop className="h-3.5 w-3.5 mr-1.5" />
                {takeoverActive ? 'Resume Bot Control' : 'Take the Wheel (Pause Bots)'}
              </Button>
            )}
          </div>

          {pairing?.code && (
            <div className="rounded-xl border border-gold/40 bg-surface-2 p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-mono uppercase text-gold">Pairing Code</span>
                <span className="text-xl font-mono font-bold tracking-widest text-gold-light">{pairing.code}</span>
              </div>
              <pre className="rounded-lg border border-rule bg-surface-1 p-2.5 text-[11px] font-mono overflow-x-auto text-ink">
                {pairing.cliPairCommand}
                {'\n'}
                {pairing.cliConnectCommand}
              </pre>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(`${pairing.cliPairCommand}\n${pairing.cliConnectCommand}`);
                  setCopiedCmd(true);
                  setTimeout(() => setCopiedCmd(false), 2000);
                }}
                className="text-xs font-mono"
              >
                {copiedCmd ? <ICONS.Check className="h-3.5 w-3.5 mr-1.5 text-emerald-400" /> : <ICONS.Copy className="h-3.5 w-3.5 mr-1.5" />}
                {copiedCmd ? 'Copied commands' : 'Copy pairing commands'}
              </Button>
            </div>
          )}

          {/* Cross-App Suite Handoff */}
          <div className="pt-2 border-t border-rule space-y-2">
            <div className="text-[11px] font-mono uppercase tracking-wider text-ink-2">Send Active Page To Suite App</div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => handoffToSuiteView(AppView.INSTANT_AUDIT)} className="text-xs font-mono border border-rule">
                Instant Audit
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => handoffToSuiteView(AppView.DATA_ANALYST)} className="text-xs font-mono border border-rule">
                Data Analyst
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => handoffToSuiteView(AppView.VISION)} className="text-xs font-mono border border-rule">
                Vision Audit
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => handoffToSuiteView(AppView.ORACLE_AGENT)} className="text-xs font-mono border border-rule">
                Oracle Chat
              </Button>
            </div>
          </div>
        </section>

        {/* Right: Live Browser VM Screen + Lookup */}
        <section className="lg:col-span-7 rounded-2xl border border-rule bg-surface-1 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-ink">2. Live Browser Lookup &amp; Rendered Viewport</h2>
            <span className="text-[11px] font-mono text-ink-2">Bot: {activeBot}</span>
          </div>

          <form onSubmit={(e) => void handleRunLookup(e)} className="flex flex-col sm:flex-row gap-2">
            <input
              type="url"
              value={targetUrl}
              onChange={(e) => setTargetUrl(e.target.value)}
              placeholder="https://example.com"
              aria-label="Target URL for Luminara Browser VM lookup"
              className="flex-1 rounded-xl border border-rule bg-surface-2 px-3.5 py-2.5 min-h-11 text-xs font-mono text-ink focus:border-gold outline-none"
            />
            <Button type="submit" variant="primary" size="sm" disabled={auditBusy || !status?.paired} className="min-h-11 font-mono text-xs shrink-0">
              <ICONS.Search className="h-3.5 w-3.5 mr-1.5" />
              {auditBusy ? 'Browsing...' : 'Inspect Live Page'}
            </Button>
          </form>

          <div className="rounded-xl border border-rule bg-surface-2 overflow-hidden min-h-[260px] flex items-center justify-center relative">
            {liveFrame ? (
              <img src={liveFrame} alt="Live Chromium viewport frame from paired Luminara Browser node" className="w-full h-auto object-contain max-h-[420px]" />
            ) : (
              <div className="p-8 text-center space-y-2 max-w-md">
                <ICONS.Cpu className="h-8 w-8 text-gold mx-auto opacity-75" />
                <div className="text-xs font-mono text-ink">
                  {status?.online
                    ? 'Connected. Run Inspect Live Page to render and stream the active viewport.'
                    : 'Not measured yet. Pair and connect a Luminara Browser host to stream live Chromium viewports.'}
                </div>
              </div>
            )}
          </div>

          {auditResult && (
            <div className="rounded-xl border border-rule bg-surface-2 p-4 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono">
                <span className="text-gold-light font-semibold">
                  {auditResult.title || auditResult.preview?.title || auditResult.url || auditResult.preview?.url || 'Rendered Snapshot'}
                </span>
                <span className="text-ink-2">
                  Status: {auditResult.measurementStatus || (auditResult.ok ? 'measured' : 'not_measured')}
                  {auditResult.receipt_id ? ` · Receipt: ${auditResult.receipt_id}` : ''}
                </span>
              </div>
              {(auditResult.spilled || auditResult.result_spilled) && auditResult.spill_id && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gold/40 bg-gold/10 px-3 py-2 text-[11px] font-mono">
                  <span className="text-gold-light">Snapshot truncated at 256 KiB ({auditResult.spill_id}).</span>
                  <Button type="button" variant="secondary" size="sm" disabled={spillBusy} onClick={() => void handleLoadSpill()}>
                    {spillBusy ? 'Loading...' : 'Load Full Snapshot'}
                  </Button>
                </div>
              )}
              {auditResult.text_excerpt && (
                <p className="text-ink-2 line-clamp-4 whitespace-pre-wrap">{auditResult.text_excerpt}</p>
              )}
              {Array.isArray(auditResult.actions) && auditResult.actions.length > 0 && (
                <div className="text-[11px] font-mono text-ink-2">
                  Indexed interactive elements: {auditResult.element_count ?? auditResult.actions.length}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
