import React, { useEffect, useState } from 'react';
import {
  decidePublishRequest,
  executePublishRequest,
  fetchPublishState,
  requestPublishApproval,
  type PublishPreview,
  type PublishState,
} from '../../services/publish/publishClient';

interface PublishApproveCardProps {
  domain: string;
}

/**
 * Approve card for a prepared asset (Track MK-3). Shows the exact text, the destination and the
 * schedule, and sends nothing until the account owner (or staff they allowed) approves that exact text.
 * Renders nothing unless the server says publishing is on, so it adds nothing while the flag is off.
 */
export const PublishApproveCard: React.FC<PublishApproveCardProps> = ({ domain }) => {
  const [state, setState] = useState<PublishState | null>(null);
  const [assetId, setAssetId] = useState('');
  const [preview, setPreview] = useState<{ requestId: string; data: PublishPreview } | null>(null);
  const [approved, setApproved] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetchPublishState(domain).then((s) => {
      if (!cancelled) setState(s);
    });
    return () => {
      cancelled = true;
    };
  }, [domain]);

  if (!state?.enabled || !state.projectId) return null;
  const projectId = state.projectId;
  const connection = state.connections?.[0];
  const assets = state.assets ?? [];

  const start = async () => {
    if (!connection || !assetId) return;
    setBusy(true);
    setNote(null);
    const res = await requestPublishApproval(projectId, assetId, connection.id);
    setBusy(false);
    if (!res.ok) {
      setNote([res.error, ...(res.reasons ?? [])].join(' '));
      return;
    }
    setApproved(false);
    setPreview({ requestId: res.requestId, data: res.preview });
  };

  const decide = async (decision: 'approve' | 'deny') => {
    if (!preview) return;
    setBusy(true);
    const res = await decidePublishRequest(projectId, preview.requestId, decision, preview.data.bodyHash);
    setBusy(false);
    if (!res.ok) {
      setNote(res.error);
      return;
    }
    if (decision === 'deny') {
      setPreview(null);
      setNote('Not sent.');
    } else {
      setApproved(true);
      setNote('Approved for this exact text. It expires in 30 minutes.');
    }
  };

  const send = async () => {
    if (!preview) return;
    setBusy(true);
    const res = await executePublishRequest(projectId, preview.requestId);
    setBusy(false);
    if (!res.ok) {
      setNote(res.error);
      return;
    }
    setPreview(null);
    setApproved(false);
    setNote(
      preview.data.result === 'scheduled'
        ? 'Handed to WordPress, which will publish it at the scheduled time.'
        : 'Saved to WordPress as a draft. Open it there to publish.',
    );
  };

  return (
    <div className="mb-6 rounded-xl border border-gold/30 bg-black/60 p-4" aria-label="Approve and send to WordPress">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <span className="text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded bg-gold/15 border border-gold/40 text-gold-light font-bold">
          Approve and send
        </span>
        <span className="text-xs text-gray-400">Nothing leaves Luminara until you approve this exact text.</span>
      </div>

      {!connection && <p className="text-sm text-gray-300">Connect a WordPress site for this project to send a prepared asset.</p>}
      {connection && assets.length === 0 && (
        <p className="text-sm text-gray-300">No prepared asset is marked ready and assigned to WordPress for this project.</p>
      )}

      {connection && assets.length > 0 && !preview && (
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={assetId}
            onChange={(e) => setAssetId(e.target.value)}
            className="rounded-lg bg-black border border-white/20 px-2 py-1.5 text-sm text-white"
            aria-label="Prepared asset"
          >
            <option value="">Choose an asset</option>
            {assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy || !assetId}
            onClick={start}
            className="px-3 py-1.5 rounded-lg bg-gold/20 hover:bg-gold/30 border border-gold/60 text-[11px] font-bold uppercase tracking-wider text-gold-light disabled:opacity-40"
          >
            Review before sending
          </button>
        </div>
      )}

      {preview && (
        <div>
          <dl className="text-xs text-gray-300 mb-2 grid grid-cols-[auto,1fr] gap-x-3 gap-y-1">
            <dt className="text-gray-500">Destination</dt>
            <dd>{preview.data.site}</dd>
            <dt className="text-gray-500">What happens</dt>
            <dd>
              {preview.data.result === 'scheduled'
                ? `WordPress schedules it for ${new Date(preview.data.scheduledFor ?? 0).toLocaleString()}`
                : 'Saved as a draft. You publish it in WordPress.'}
            </dd>
          </dl>
          <p className="text-sm font-semibold text-white mb-1">{preview.data.title}</p>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border border-white/10 bg-black p-3 text-xs leading-relaxed text-gray-200">
            {preview.data.bodyMd}
          </pre>
          <div className="mt-3 flex flex-wrap gap-2">
            {!approved && state.canApprove && (
              <button
                type="button"
                disabled={busy}
                onClick={() => decide('approve')}
                className="px-3 py-1.5 rounded-lg bg-gold/20 hover:bg-gold/30 border border-gold/60 text-[11px] font-bold uppercase tracking-wider text-gold-light disabled:opacity-40"
              >
                Approve this text
              </button>
            )}
            {!approved && !state.canApprove && (
              <p className="text-xs text-gray-400">The account owner has to approve this. Ask them to open this card.</p>
            )}
            {approved && (
              <button
                type="button"
                disabled={busy}
                onClick={send}
                className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 border border-white/20 text-[11px] font-bold uppercase tracking-wider text-white disabled:opacity-40"
              >
                Send to WordPress
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => (approved ? setPreview(null) : decide('deny'))}
              className="px-3 py-1.5 rounded-lg border border-white/20 text-[11px] font-bold uppercase tracking-wider text-gray-300 disabled:opacity-40"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {note && <p className="mt-2 text-xs text-gray-300" role="status">{note}</p>}
    </div>
  );
};
