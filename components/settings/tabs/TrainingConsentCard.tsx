import React, { useCallback, useEffect, useState } from 'react';
import { apiBase, workerFetchWithAuthRetry } from '../../../services/apiClient';
import { useAppAuth } from '../../../services/auth/useAppAuth';
import { Button } from '../../ui/Button';

/**
 * Privacy-first opt-in control for clean-room Luminara trajectory contributions.
 * Strictly OFF by default. Never includes BYOK calls or closed third-party providers.
 */
export const TrainingConsentCard: React.FC = () => {
  const auth = useAppAuth();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [optIn, setOptIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const loadConsent = useCallback(async () => {
    const base = apiBase();
    if (!base || !auth.authenticated) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const r = await workerFetchWithAuthRetry(`${base}/api/privacy/training-consent`, { method: 'GET' });
      if (r.status === 401) {
        setOptIn(false);
        return;
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = (await r.json()) as { ok?: boolean; optIn?: boolean };
      if (data.ok) setOptIn(Boolean(data.optIn));
    } catch {
      setError('Could not load model contribution preference.');
    } finally {
      setLoading(false);
    }
  }, [auth.authenticated]);

  useEffect(() => {
    void loadConsent();
  }, [loadConsent]);

  const toggleConsent = async (next: boolean) => {
    const base = apiBase();
    if (!base || saving || !auth.authenticated) return;
    setSaving(true);
    setError(null);
    setSavedNotice(null);
    try {
      const r = await workerFetchWithAuthRetry(`${base}/api/privacy/training-consent`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ optIn: next }),
      });
      const data = (await r.json().catch(() => ({}))) as { ok?: boolean; optIn?: boolean; error?: string };
      if (!r.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${r.status}`);
      }
      setOptIn(Boolean(data.optIn));
      setSavedNotice(data.optIn ? 'Opt-in enabled for Luminara clean-room models.' : 'Opt-in disabled.');
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not update preference.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="p-3.5 rounded-xl bg-white/[0.02] border border-white/5 space-y-2.5"
      aria-label="Clean-room model contribution"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-xs font-bold text-gray-200 block">
            Help improve Luminara models (Opt-In)
          </span>
          <span className="text-[11px] text-gray-400 leading-relaxed block">
            Off by default. When enabled, only redacted hosted runs on Luminara models are kept; your own BYOK keys and closed third-party APIs are never recorded. Erasing your account deletes stored traces.
          </span>
        </div>
        {!auth.loading && auth.authenticated && (
          <label className="inline-flex items-center gap-2 text-xs font-mono text-gray-200 cursor-pointer shrink-0">
            <input
              type="checkbox"
              checked={optIn}
              disabled={loading || saving || !apiBase()}
              onChange={(e) => void toggleConsent(e.target.checked)}
              aria-label="Contribute redacted Luminara model runs"
              className="accent-gold focus-visible:ring-2 focus-visible:ring-gold"
            />
            <span>{optIn ? 'Enabled' : 'Disabled'}</span>
          </label>
        )}
      </div>

      {!auth.loading && !auth.authenticated && (
        <p className="text-[11px] text-gray-400" role="status">
          Sign in above to view or change your optional training contribution setting (off by default).
        </p>
      )}
      {error && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-danger-300" role="alert">
          <span>{error}</span>
          <Button type="button" variant="ghost" size="xs" onClick={() => void loadConsent()}>
            Retry
          </Button>
        </div>
      )}
      {savedNotice && !error && (
        <p className="text-[11px] text-emerald-300" role="status">
          {savedNotice}
        </p>
      )}
    </div>
  );
};
