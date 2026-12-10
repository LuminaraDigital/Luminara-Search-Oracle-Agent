import React, { useEffect, useState } from 'react';
import {
  decideApproval,
  fetchPendingApprovals,
  fetchPortfolio,
  type PendingApproval,
  type PortfolioClient,
} from '../../services/agency/agencyClient';

const MODE_LABEL = { staff: 'Staff approve', client: 'Client approves', both: 'Staff, then client' } as const;

function Reviewer({ projectId, onChanged }: { projectId: string; onChanged: () => void }) {
  const [items, setItems] = useState<PendingApproval[] | null>(null);
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    void fetchPendingApprovals(projectId).then((res) => {
      if (res.ok) setItems(res.pending);
      else setMsg(res.error);
    });
  useEffect(load, [projectId]);

  const decide = async (item: PendingApproval, decision: 'approve' | 'reject') => {
    setBusy(true);
    const res = await decideApproval(projectId, item.requestId, decision, item.bodyHash, decision === 'reject' ? note : undefined);
    setBusy(false);
    if (!res.ok) {
      setMsg(res.error);
      return;
    }
    setNote('');
    setMsg(
      res.status === 'approved'
        ? 'Approved for this exact text.'
        : res.status === 'waiting'
          ? `Recorded. Waiting for the ${res.waitingFor} approver.`
          : 'Rejected. Nothing was sent.',
    );
    load();
    onChanged();
  };

  if (!items) return msg ? <p className="text-xs text-gray-300 mt-2">{msg}</p> : null;
  return (
    <div className="mt-2 space-y-3">
      {items.length === 0 && <p className="text-xs text-gray-400">Nothing is waiting for approval.</p>}
      {items.map((item) => (
        <div key={item.requestId} className="rounded-lg border border-white/10 bg-black p-3">
          <p className="text-sm font-semibold text-white mb-1">{item.title}</p>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs leading-relaxed text-gray-200">{item.bodyMd}</pre>
          <p className="mt-2 text-[11px] text-gray-400">
            {item.steps.map((s) => `${s.step === 'staff' ? 'Staff' : 'Client'}: ${s.state === 'approved' ? 'approved' : 'waiting'}`).join('  ')}
          </p>
          {item.canDecide ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => decide(item, 'approve')}
                className="px-3 py-1.5 rounded-lg bg-gold/20 hover:bg-gold/30 border border-gold/60 text-[11px] font-bold uppercase tracking-wider text-gold-light disabled:opacity-40"
              >
                Approve this text
              </button>
              <input
                value={note}
                maxLength={500}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Note if you reject"
                aria-label="Rejection note"
                className="min-w-[10rem] flex-1 rounded-lg bg-black border border-white/20 px-2 py-1.5 text-xs text-white"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => decide(item, 'reject')}
                className="px-3 py-1.5 rounded-lg border border-white/20 text-[11px] font-bold uppercase tracking-wider text-gray-300 disabled:opacity-40"
              >
                Reject
              </button>
            </div>
          ) : (
            <p className="mt-2 text-xs text-gray-400">Not waiting on you right now.</p>
          )}
        </div>
      ))}
      {msg && <p className="text-xs text-gray-300" role="status">{msg}</p>}
    </div>
  );
}

/**
 * One list across an agency's clients (Track MK-4): the active decision, assets waiting for approval,
 * what is scheduled or sent, and the latest proof readings. Renders nothing while MK_AGENCY_ENABLED is off.
 */
export function AgencyPortfolio({ signedIn }: { signedIn: boolean }) {
  const [clients, setClients] = useState<PortfolioClient[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;
    void fetchPortfolio().then((res) => {
      if (!cancelled) setClients(res?.enabled ? res.clients : null);
    });
    return () => {
      cancelled = true;
    };
  }, [signedIn, tick]);

  if (!clients || clients.length === 0) return null;
  return (
    <section className="mb-6 rounded-xl border border-gold/30 bg-black/60 p-4" aria-label="Client portfolio">
      <h3 className="text-sm font-bold text-white mb-3">Client portfolio</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs text-gray-300">
          <thead className="text-gray-500">
            <tr>
              <th className="pr-3 pb-2 font-medium">Client</th>
              <th className="pr-3 pb-2 font-medium">Decision</th>
              <th className="pr-3 pb-2 font-medium">Waiting</th>
              <th className="pr-3 pb-2 font-medium">Scheduled</th>
              <th className="pr-3 pb-2 font-medium">Sent</th>
              <th className="pr-3 pb-2 font-medium">Proof</th>
              <th className="pb-2 font-medium">Sign-off</th>
            </tr>
          </thead>
          <tbody>
            {clients.map((c) => (
              <React.Fragment key={`${c.clientId}:${c.projectId}`}>
                <tr className="border-t border-white/10 align-top">
                  <td className="pr-3 py-2 text-white">
                    {c.name}
                    <span className="block text-[11px] text-gray-500">{c.domain}</span>
                  </td>
                  <td className="pr-3 py-2">{c.decision ? c.decision.title : 'None open'}</td>
                  <td className="pr-3 py-2">
                    {c.waitingApproval > 0 ? (
                      <button
                        type="button"
                        className="underline text-gold-light"
                        onClick={() => setOpen(open === c.projectId ? null : c.projectId)}
                      >
                        {c.waitingApproval} to approve
                      </button>
                    ) : (
                      `${c.assetsReady} ready`
                    )}
                  </td>
                  <td className="pr-3 py-2">{c.scheduled}</td>
                  <td className="pr-3 py-2">{c.published + c.handedOff}</td>
                  <td className="pr-3 py-2">
                    {c.proof.measurement === 'measured'
                      ? c.proof.readings.map((r) => `${r.label} ${r.value}`).join(', ')
                      : 'Not measured'}
                  </td>
                  <td className="py-2">{MODE_LABEL[c.approvalMode]}</td>
                </tr>
                {open === c.projectId && (
                  <tr>
                    <td colSpan={7} className="pb-3">
                      <Reviewer projectId={c.projectId} onChanged={() => setTick((n) => n + 1)} />
                    </td>
                  </tr>
                )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
