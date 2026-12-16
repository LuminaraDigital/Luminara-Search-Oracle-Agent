/**
 * Shows a gateway spend card to a person. Agents do not get Approve or Reject.
 * Opened from a tool result or from ?gateway_approval=apr_...
 */
import React, { useCallback, useEffect, useId, useState } from 'react';
import { apiBase, workerFetchWithAuthRetry } from '../../services/apiClient';
import {
  GATEWAY_APPROVAL_EVENT,
  gatewayApprovalIdFromText,
  type ApprovalRequest,
} from '../../services/gateway/toolGatewayClient';
import { Button } from '../ui/Button';

export function gatewayApprovalId(search: string): string | null {
  const id = new URLSearchParams(search).get('gateway_approval');
  if (!id || !/^apr_[A-Za-z0-9._:-]{1,80}$/.test(id)) return null;
  return id;
}

export function GatewaySpendReview({ output }: { output: string }): React.ReactElement | null {
  const id = gatewayApprovalIdFromText(output);
  if (!id) return null;
  return (
    <Button
      type="button"
      variant="primary"
      size="sm"
      onClick={() => window.dispatchEvent(new CustomEvent(GATEWAY_APPROVAL_EVENT, { detail: id }))}
    >
      Review this spend
    </Button>
  );
}

export function GatewayApprovalCard({
  card,
  canDecide,
  deciding,
  onDecide,
  onClose,
}: {
  card: ApprovalRequest;
  canDecide: boolean;
  deciding: boolean;
  onDecide: (decision: 'approve' | 'reject') => void;
  onClose: () => void;
}): React.ReactElement {
  const titleId = useId();
  const cost = card.cost_estimate;
  const costLine = cost
    ? `Estimated cost: ${cost.amount} ${cost.currency}. ${cost.verified ? 'The price was checked against the provider rate.' : 'The price is an estimate.'}`
    : 'Estimated cost: not verified.';
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/85 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-md rounded-2xl border border-gold/40 bg-black/95 p-6 text-gray-200">
        <h2 id={titleId} className="text-sm font-bold uppercase tracking-widest text-gold-light">{card.title}</h2>
        <p className="mt-3 text-sm leading-relaxed">{card.summary}</p>
        <p className="mt-3 text-sm">{costLine}</p>
        <p className="mt-2 text-xs text-gray-400">Risk: {card.risk}. Requested by {card.requested_by}.</p>
        {card.evidence.length > 0 && (
          <ul className="mt-3 space-y-2 text-xs">
            {card.evidence.map((item) => (
              <li key={item.source_url}>
                <a className="text-gold-light underline" href={item.source_url}>{item.source_url}</a>
                {item.excerpt ? <span className="mt-1 block text-gray-300">{item.excerpt}</span> : null}
              </li>
            ))}
          </ul>
        )}
        {canDecide ? (
          <p className="mt-4 text-sm">A person has to approve this before the paid call runs.</p>
        ) : (
          <p className="mt-4 text-sm">An agent cannot decide this spend. A person has to.</p>
        )}
        <div className="mt-4 flex justify-end gap-3">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>Close</Button>
          {canDecide && (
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

type Load = { kind: 'loading' } | { kind: 'ready'; card: ApprovalRequest } | { kind: 'message'; text: string };

export function useGatewayApproval(auth: { loading: boolean; authenticated: boolean }, askToSignIn: () => void): React.ReactNode {
  const [requestId, setRequestId] = useState<string | null>(() => gatewayApprovalId(window.location.search));
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [deciding, setDeciding] = useState(false);
  const close = useCallback(() => setRequestId(null), []);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('gateway_approval')) return;
    url.searchParams.delete('gateway_approval');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  }, []);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const id = (event as CustomEvent<unknown>).detail;
      if (typeof id === 'string' && gatewayApprovalId(`?gateway_approval=${id}`)) setRequestId(id);
    };
    window.addEventListener(GATEWAY_APPROVAL_EVENT, onOpen);
    return () => window.removeEventListener(GATEWAY_APPROVAL_EVENT, onOpen);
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
    void workerFetchWithAuthRetry(`${apiBase()}/api/gateway/approvals/${encodeURIComponent(requestId)}`)
      .then(async (response) => {
        const body = await response.json().catch(() => null) as { approval?: ApprovalRequest; error?: string } | null;
        if (cancelled) return;
        if (response.ok && body?.approval?.id === requestId) setLoad({ kind: 'ready', card: body.approval });
        else setLoad({ kind: 'message', text: body?.error || 'This approval was not found.' });
      })
      .catch(() => {
        if (!cancelled) setLoad({ kind: 'message', text: 'The approval could not be loaded.' });
      });
    return () => { cancelled = true; };
  }, [requestId, auth.authenticated]);

  const onDecide = (decision: 'approve' | 'reject') => {
    if (!requestId || deciding) return;
    setDeciding(true);
    void workerFetchWithAuthRetry(`${apiBase()}/api/gateway/approvals/${encodeURIComponent(requestId)}/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision }),
    }).then(async (response) => {
      const body = await response.json().catch(() => null) as { error?: string } | null;
      setDeciding(false);
      setLoad({ kind: 'message', text: response.ok ? (decision === 'approve' ? 'Approved. The paid call can run when the agent asks again.' : 'Rejected. Nothing was charged.') : (body?.error || 'The decision could not be sent.') });
    }).catch(() => {
      setDeciding(false);
      setLoad({ kind: 'message', text: 'The decision could not be sent.' });
    });
  };

  if (!requestId || !auth.authenticated || auth.loading) return null;
  if (load.kind === 'ready') {
    return <GatewayApprovalCard card={load.card} canDecide deciding={deciding} onDecide={onDecide} onClose={close} />;
  }
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/85 p-4">
      <div role="dialog" aria-modal="true" aria-label="Gateway approval" className="w-full max-w-md rounded-2xl border border-gold/40 bg-black/95 p-6 text-sm text-gray-200">
        <p>{load.kind === 'loading' ? 'Loading the approval.' : load.text}</p>
        <div className="mt-4 flex justify-end">
          <Button type="button" variant="ghost" size="sm" onClick={close}>Close</Button>
        </div>
      </div>
    </div>
  );
}
