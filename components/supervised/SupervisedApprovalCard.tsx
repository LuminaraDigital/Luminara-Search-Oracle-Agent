/**
 * Shows a supervised action card to a person. Agents do not get Approve or Reject.
 * Opened from ?supervised_approval=prp_...
 */
import React, { useCallback, useEffect, useId, useState } from 'react';
import { apiBase, workerFetchWithAuthRetry } from '../../services/apiClient';
import type { ApprovalRequest } from '../../services/trust/approvalReceipt';
import { Button } from '../ui/Button';

export const SUPERVISED_APPROVAL_EVENT = 'luminara-supervised-approval';

type DiffPreview = { field: string; before: string; after: string; kind: string };

type CardPayload = {
  approval: ApprovalRequest;
  preview: DiffPreview | null;
  proposal: { proposal_id: string; payload_sha256: string; epoch: number; effect_class: string };
  status: string;
  hold_until: number | null;
  cancel_window_sec: number;
};

export function supervisedApprovalId(search: string): string | null {
  const id = new URLSearchParams(search).get('supervised_approval');
  if (!id || !/^prp_[A-Za-z0-9._:-]{1,80}$/.test(id)) return null;
  return id;
}

export function SupervisedApprovalCard({
  payload,
  canDecide,
  deciding,
  onDecide,
  onCancel,
  onClose,
}: {
  payload: CardPayload;
  canDecide: boolean;
  deciding: boolean;
  onDecide: (decision: 'approve' | 'reject') => void;
  onCancel: () => void;
  onClose: () => void;
}): React.ReactElement {
  const titleId = useId();
  const card = payload.approval;
  const preview = payload.preview;
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/85 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-md rounded-2xl border border-gold/40 bg-black/95 p-6 text-gray-200">
        <h2 id={titleId} className="text-sm font-bold uppercase tracking-widest text-gold-light">{card.title}</h2>
        <p className="mt-3 text-sm leading-relaxed">{card.summary}</p>
        <p className="mt-2 text-xs text-gray-400">
          Effect: {payload.proposal.effect_class}. Lease epoch {payload.proposal.epoch}. Payload {payload.proposal.payload_sha256.slice(0, 12)}.
        </p>
        {preview && (
          <pre className="mt-3 overflow-x-auto rounded-xl border border-gold/20 bg-black/60 p-3 text-xs text-gray-300">
            {preview.kind} {preview.field}{'\n'}
            - {preview.before || '(empty)'}{'\n'}
            + {preview.after}
          </pre>
        )}
        {payload.status === 'holding' && (
          <p className="mt-3 text-sm">Approved. The send waits {payload.cancel_window_sec} seconds so you can cancel.</p>
        )}
        {canDecide ? (
          <p className="mt-4 text-sm">A person has to approve this before Suite applies the change.</p>
        ) : (
          <p className="mt-4 text-sm">An agent cannot decide this action. A person has to.</p>
        )}
        <div className="mt-4 flex justify-end gap-3">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>Close</Button>
          {canDecide && payload.status === 'holding' && (
            <Button type="button" variant="secondary" size="sm" disabled={deciding} onClick={onCancel}>Cancel send</Button>
          )}
          {canDecide && payload.status === 'awaiting_approval' && (
            <>
              <Button type="button" variant="secondary" size="sm" disabled={deciding} onClick={() => onDecide('reject')}>Reject</Button>
              <Button type="button" variant="primary" size="sm" disabled={deciding} onClick={() => onDecide('approve')}>Approve</Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

type Load = { kind: 'loading' } | { kind: 'ready'; payload: CardPayload } | { kind: 'message'; text: string };

export function useSupervisedApproval(auth: { loading: boolean; authenticated: boolean }, askToSignIn: () => void): React.ReactNode {
  const [requestId, setRequestId] = useState<string | null>(() => supervisedApprovalId(window.location.search));
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [deciding, setDeciding] = useState(false);
  const close = useCallback(() => setRequestId(null), []);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('supervised_approval')) return;
    url.searchParams.delete('supervised_approval');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  }, []);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const id = (event as CustomEvent<unknown>).detail;
      if (typeof id === 'string' && supervisedApprovalId(`?supervised_approval=${id}`)) setRequestId(id);
    };
    window.addEventListener(SUPERVISED_APPROVAL_EVENT, onOpen);
    return () => window.removeEventListener(SUPERVISED_APPROVAL_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (requestId && !auth.loading && !auth.authenticated) askToSignIn();
    // askToSignIn is a fresh function each render. Only the sign-in state should re-trigger it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId, auth.loading, auth.authenticated]);

  useEffect(() => {
    if (!requestId || !auth.authenticated) return;
    let cancelled = false;
    setLoad({ kind: 'loading' });
    void workerFetchWithAuthRetry(`${apiBase()}/api/supervised/proposals/${encodeURIComponent(requestId)}`)
      .then(async (response) => {
        const body = await response.json().catch(() => null) as CardPayload & { error?: string } | null;
        if (cancelled) return;
        if (response.ok && body?.proposal?.proposal_id === requestId && body.approval) {
          setLoad({ kind: 'ready', payload: body });
        } else setLoad({ kind: 'message', text: body?.error || 'This approval was not found.' });
      })
      .catch(() => {
        if (!cancelled) setLoad({ kind: 'message', text: 'The approval could not be loaded.' });
      });
    return () => { cancelled = true; };
  }, [requestId, auth.authenticated]);

  const onDecide = (decision: 'approve' | 'reject') => {
    if (!requestId || deciding || load.kind !== 'ready') return;
    setDeciding(true);
    const payload = load.payload;
    void workerFetchWithAuthRetry(`${apiBase()}/api/supervised/proposals/${encodeURIComponent(requestId)}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        decision,
        payload_sha256: payload.proposal.payload_sha256,
        epoch: payload.proposal.epoch,
      }),
    }).then(async (response) => {
      const body = await response.json().catch(() => null) as { error?: { message?: string } | string; status?: string } | null;
      setDeciding(false);
      if (!response.ok) {
        const message = typeof body?.error === 'string' ? body.error : body?.error?.message;
        setLoad({ kind: 'message', text: message || 'The decision could not be sent.' });
        return;
      }
      setLoad({
        kind: 'message',
        text: decision === 'approve'
          ? (body?.status === 'holding' ? 'Approved. The send waits for the cancel window.' : 'Approved. Suite can apply the change.')
          : 'Rejected. Nothing was changed.',
      });
    }).catch(() => {
      setDeciding(false);
      setLoad({ kind: 'message', text: 'The decision could not be sent.' });
    });
  };

  const onCancel = () => {
    if (!requestId || deciding) return;
    setDeciding(true);
    void workerFetchWithAuthRetry(`${apiBase()}/api/supervised/proposals/${encodeURIComponent(requestId)}/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }).then(async (response) => {
      setDeciding(false);
      setLoad({ kind: 'message', text: response.ok ? 'Cancelled. Nothing was sent.' : 'The cancel could not be sent.' });
    }).catch(() => {
      setDeciding(false);
      setLoad({ kind: 'message', text: 'The cancel could not be sent.' });
    });
  };

  if (!requestId || !auth.authenticated || auth.loading) return null;
  if (load.kind === 'ready') {
    return (
      <SupervisedApprovalCard
        payload={load.payload}
        canDecide
        deciding={deciding}
        onDecide={onDecide}
        onCancel={onCancel}
        onClose={close}
      />
    );
  }
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/85 p-4">
      <div role="dialog" aria-modal="true" aria-label="Supervised approval" className="w-full max-w-md rounded-2xl border border-gold/40 bg-black/95 p-6 text-sm text-gray-200">
        <p>{load.kind === 'loading' ? 'Loading the approval.' : load.text}</p>
        <div className="mt-4 flex justify-end">
          <Button type="button" variant="ghost" size="sm" onClick={close}>Close</Button>
        </div>
      </div>
    </div>
  );
}
