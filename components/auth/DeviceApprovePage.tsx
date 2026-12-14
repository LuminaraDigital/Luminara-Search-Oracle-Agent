import React, { useCallback, useEffect, useState } from 'react';
import { apiBase, workerFetchWithAuthRetry } from '../../services/apiClient';
import { useAppAuth } from '../../services/auth/useAppAuth';
import { PlaySafeDocument } from '../legal/PlaySafeDocument';
import { Button } from '../ui/Button';
import { API_KEY_SCOPE_META } from '../settings/tabs/apiKeysTabUtils';

function cleanUserCodeInput(raw: string): string {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

type LookupDetails = {
  userCode: string;
  clientName: string;
  requestedScopes: string[];
  plan: string;
  allowedScopes: string[];
  status: string;
};

/**
 * RFC 8628 Device Verification UI (/device).
 * Signed-in users review requested scopes and approve or deny headless CLI sessions.
 */
export const DeviceApprovePage: React.FC<{ onSignInRequest?: () => void }> = ({ onSignInRequest }) => {
  const auth = useAppAuth();
  const [userCode, setUserCode] = useState(() => {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams(window.location.search);
    return cleanUserCodeInput(params.get('user_code') || '');
  });
  const [lookup, setLookup] = useState<LookupDetails | null>(null);
  const [loadingLookup, setLoadingLookup] = useState(false);
  const [submitting, setSubmitting] = useState<'approve' | 'deny' | null>(null);
  const [resultState, setResultState] = useState<'idle' | 'approved' | 'denied'>('idle');
  const [error, setError] = useState<string | null>(null);

  const normalizedLen = userCode.replace(/[^A-Z0-9]/g, '').length;

  const fetchLookup = useCallback(async (codeToCheck: string) => {
    const base = apiBase();
    if (!base || codeToCheck.replace(/[^A-Z0-9]/g, '').length !== 8) {
      setLookup(null);
      return;
    }
    setLoadingLookup(true);
    setError(null);
    try {
      const res = await workerFetchWithAuthRetry(
        `${base}/api/oauth/device/lookup?user_code=${encodeURIComponent(codeToCheck)}`,
        { method: 'GET' },
      );
      if (res.status === 401) {
        setLookup(null);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as LookupDetails & { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setLookup(null);
        setError(data.error || `Could not look up device code (HTTP ${res.status}).`);
        return;
      }
      setLookup(data);
    } catch {
      setError('Could not reach Luminara servers to check that code.');
    } finally {
      setLoadingLookup(false);
    }
  }, []);

  useEffect(() => {
    if (auth.authenticated && normalizedLen === 8 && resultState === 'idle') {
      void fetchLookup(userCode);
    }
  }, [auth.authenticated, normalizedLen, userCode, resultState, fetchLookup]);

  const handleDecision = async (decision: 'approve' | 'deny') => {
    const base = apiBase();
    if (!base || normalizedLen !== 8 || submitting) return;
    setSubmitting(decision);
    setError(null);
    try {
      const res = await workerFetchWithAuthRetry(`${base}/api/oauth/device/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ user_code: userCode, decision }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; status?: string; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error || `Request failed (HTTP ${res.status}).`);
        return;
      }
      setResultState(decision === 'approve' ? 'approved' : 'denied');
    } catch {
      setError('Network error while confirming device access. Try again.');
    } finally {
      setSubmitting(null);
    }
  };

  const openSignIn = () => {
    if (onSignInRequest) {
      onSignInRequest();
      return;
    }
    window.dispatchEvent(new CustomEvent('luminara-open-login', { detail: { mode: 'signin' } }));
  };

  return (
    <PlaySafeDocument
      title="Authorize Luminara CLI device"
      lede="Confirm the verification code shown in your terminal to issue a scoped API key without pasting secrets."
    >
      <div className="mx-auto mt-10 max-w-lg rounded-2xl border border-white/10 bg-white/[0.02] p-6 space-y-5">
        {!auth.loading && !auth.authenticated ? (
          <div className="space-y-4" role="status">
            <p className="text-sm text-[var(--color-ink-2)] leading-relaxed">
              Sign in to your Luminara Suite account first, then confirm device code{' '}
              <span className="font-mono text-[var(--color-ink)]">{userCode || 'XXXX-XXXX'}</span>.
            </p>
            <div className="flex flex-wrap gap-3">
              <Button type="button" variant="primary" size="sm" onClick={openSignIn}>
                Sign in to continue
              </Button>
              <a
                href="/"
                className="inline-flex min-h-11 items-center text-xs text-gold-light underline underline-offset-2 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold"
              >
                Back to Luminara Suite
              </a>
            </div>
          </div>
        ) : resultState === 'approved' ? (
          <div className="space-y-3" role="status">
            <h2 className="text-base font-semibold text-[var(--color-ink)]">Device authorized</h2>
            <p className="text-sm text-[var(--color-ink-2)] leading-relaxed">
              Your terminal session now has a scoped API key. You can close this window and return to the CLI.
            </p>
            <a
              href="/#settings"
              className="inline-flex min-h-11 items-center text-xs text-gold-light underline underline-offset-2 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold"
            >
              Manage API keys in Settings
            </a>
          </div>
        ) : resultState === 'denied' ? (
          <div className="space-y-3" role="status">
            <h2 className="text-base font-semibold text-[var(--color-ink)]">Authorization denied</h2>
            <p className="text-sm text-[var(--color-ink-2)] leading-relaxed">
              No key was issued. If you did not start this login request, no further action is needed.
            </p>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void handleDecision('approve');
            }}
          >
            <div>
              <label
                htmlFor="device-user-code"
                className="block text-[11px] font-mono uppercase tracking-wider text-[var(--color-ink-2)] mb-1.5"
              >
                Verification code
              </label>
              <input
                id="device-user-code"
                type="text"
                value={userCode}
                maxLength={9}
                autoComplete="off"
                placeholder="ABCD-EFGH"
                onChange={(e) => setUserCode(cleanUserCodeInput(e.target.value))}
                className="w-full px-3 py-2.5 rounded-xl bg-black/40 border border-white/15 font-mono text-base tracking-widest uppercase text-[var(--color-ink)] placeholder:text-gray-500 outline-none focus-visible:ring-2 focus-visible:ring-gold"
              />
            </div>

            {loadingLookup && (
              <p className="text-xs text-[var(--color-ink-2)]" role="status">
                Checking device request...
              </p>
            )}

            {lookup && (
              <div className="rounded-xl border border-white/10 bg-black/30 p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-[var(--color-ink-2)]">Client</span>
                  <span className="font-mono text-[var(--color-ink)]">{lookup.clientName}</span>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-[var(--color-ink-2)]">Active plan</span>
                  <span className="font-mono uppercase text-gold-light">{lookup.plan}</span>
                </div>
                <div className="pt-1 space-y-1">
                  <p className="text-[11px] font-mono uppercase tracking-wider text-[var(--color-ink-2)]">
                    Requested scopes
                  </p>
                  <ul className="space-y-1">
                    {lookup.requestedScopes.map((s) => {
                      const allowed = lookup.allowedScopes.includes(s);
                      const meta = API_KEY_SCOPE_META[s];
                      return (
                        <li key={s} className="text-xs flex items-center justify-between gap-2">
                          <span className="font-mono text-[var(--color-ink)]">{meta?.label || s}</span>
                          <span className={allowed ? 'text-[11px] text-emerald-300' : 'text-[11px] text-danger-300'}>
                            {allowed ? s : `${s} (upgrade required)`}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </div>
            )}

            {error && (
              <div className="text-xs text-danger-300 flex items-center justify-between gap-2" role="alert">
                <span>{error}</span>
                {normalizedLen === 8 && (
                  <Button type="button" variant="ghost" size="xs" onClick={() => void fetchLookup(userCode)}>
                    Retry
                  </Button>
                )}
              </div>
            )}

            {lookup && lookup.requestedScopes.some((s) => !lookup.allowedScopes.includes(s)) && (
              <p className="text-xs text-amber-200" role="status">
                One or more requested scopes require a higher plan. Upgrade your plan or deny this request.
              </p>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={submitting === 'approve'}
                disabled={
                  normalizedLen !== 8 ||
                  submitting !== null ||
                  !apiBase() ||
                  Boolean(lookup && lookup.requestedScopes.some((s) => !lookup.allowedScopes.includes(s)))
                }
              >
                Approve device
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                loading={submitting === 'deny'}
                disabled={normalizedLen !== 8 || submitting !== null || !apiBase()}
                onClick={() => void handleDecision('deny')}
              >
                Deny
              </Button>
            </div>
          </form>
        )}
      </div>
    </PlaySafeDocument>
  );
};
