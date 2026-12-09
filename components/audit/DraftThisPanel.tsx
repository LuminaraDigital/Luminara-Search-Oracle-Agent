import React, { useEffect, useState } from 'react';
import {
  DRAFT_KIND_OPTIONS,
  createDraft,
  fetchDrafts,
  updateDraft,
  type DraftAnchor,
  type DraftKindId,
  type DraftView,
} from '../../services/marketing/draftsClient';

const FIELD = 'bg-black/60 border border-white/20 rounded-lg px-2 py-1.5 text-xs text-white';
const BTN = 'px-3 py-1.5 rounded-lg border border-gold/40 text-[11px] font-bold uppercase tracking-wider text-gold-light disabled:opacity-40';

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * "Draft this" on a finding or the Decision Card. It renders nothing until the Worker says drafts are on.
 * Every draft starts from the finding or decision it sits under; there is no blank page.
 */
export const DraftThisPanel: React.FC<DraftAnchor> = ({ findingId, decisionId }) => {
  const [drafts, setDrafts] = useState<DraftView[] | null>(null);
  const [kind, setKind] = useState<DraftKindId>('social_post');
  const [channel, setChannel] = useState('linkedin');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; texts: string[] } | null>(null);

  useEffect(() => {
    let live = true;
    setDrafts(null);
    if (findingId || decisionId) void fetchDrafts({ findingId, decisionId }).then((rows) => { if (live) setDrafts(rows); });
    return () => { live = false; };
  }, [findingId, decisionId]);

  if (drafts === null || (!findingId && !decisionId)) return null;
  const option = DRAFT_KIND_OPTIONS.find((o) => o.kind === kind)!;
  const replace = (next: DraftView) => setDrafts((rows) => (rows ?? []).map((r) => (r.id === next.id ? next : r)));

  const pickKind = (next: DraftKindId) => {
    setKind(next);
    setChannel(DRAFT_KIND_OPTIONS.find((o) => o.kind === next)!.channels[0]?.id ?? '');
  };

  const write = async () => {
    setBusy(true);
    setNote(null);
    const result = await createDraft({ findingId, decisionId, kind, ...(option.channels.length > 0 ? { channel } : {}) });
    setBusy(false);
    if (result.ok) setDrafts([result.draft, ...(drafts ?? [])]);
    else setNote(result.error);
  };

  const move = async (draft: DraftView, status: 'ready' | 'exported', texts?: string[]) => {
    setBusy(true);
    const result = await updateDraft(draft.id, { status, ...(texts ? { texts } : {}) });
    setBusy(false);
    if (result.draft) replace(result.draft);
    if (!result.ok) {
      setNote(result.error);
      return null;
    }
    setNote(result.corrections ? 'Saved. Your edits will shape the next draft.' : null);
    setEditing(null);
    return result.draft;
  };

  const exportDraft = async (draft: DraftView) => {
    const done = await move(draft, 'exported', editing?.id === draft.id ? editing.texts : undefined);
    if (done?.bodyMd) download(`${done.kind}-${done.channel || 'draft'}.md`, done.bodyMd);
  };

  const copyDraft = async (draft: DraftView) => {
    if (!draft.bodyMd) return;
    try {
      await navigator.clipboard.writeText(draft.bodyMd);
      setNote('Copied.');
    } catch {
      setNote('Copy was blocked by the browser. Use Export instead.');
    }
  };

  return (
    <section className="mt-4 rounded-xl border border-white/10 bg-white/[0.03] p-4" aria-label="Draft this">
      <h3 className="text-[11px] font-mono uppercase tracking-wider text-gray-400 mb-2">Draft this</h3>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Draft kind" value={kind} onChange={(e) => pickKind(e.target.value as DraftKindId)} className={FIELD}>
          {DRAFT_KIND_OPTIONS.map((o) => <option key={o.kind} value={o.kind}>{o.label}</option>)}
        </select>
        {option.channels.length > 0 && (
          <select aria-label="Channel" value={channel} onChange={(e) => setChannel(e.target.value)} className={FIELD}>
            {option.channels.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        )}
        <button type="button" disabled={busy} onClick={write} className={BTN}>{busy ? 'Writing...' : 'Write draft'}</button>
      </div>
      {note && <p className="mt-2 text-xs text-amber-300/90" role="status">{note}</p>}

      <ul className="mt-3 space-y-3">
        {drafts.map((draft) => (
          <li key={draft.id} className="rounded-lg border border-white/10 bg-black/40 p-3 text-xs text-gray-300">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <span className="font-bold text-white">{draft.title}</span>
              <span className="font-mono text-[10px] uppercase tracking-wider text-gold-light">{draft.checkStatus.replace('_', ' ')}</span>
              <span className="font-mono text-[10px] uppercase tracking-wider text-gray-500">{draft.status}</span>
            </div>
            {draft.checkStatus === 'blocked' && (
              <div className="mb-2 rounded-lg border border-red-400/40 bg-red-500/5 p-2" role="alert">
                <p className="font-bold text-red-300 mb-1">Blocked. Nothing was changed for you.</p>
                <ul className="list-disc pl-4 space-y-0.5">
                  {draft.blocks.filter((b) => b.severity === 'block').map((b, i) => <li key={`b${i}`}>{b.detail}{b.excerpt ? ` ("${b.excerpt}")` : ''}</li>)}
                  {draft.formatFindings.filter((f) => f.severity === 'block').map((f, i) => <li key={`f${i}`}>{f.detail}</li>)}
                </ul>
              </div>
            )}
            {draft.checkStatus !== 'blocked' && [...draft.blocks, ...draft.formatFindings].length > 0 && (
              <ul className="mb-2 list-disc pl-4 text-amber-300/90 space-y-0.5">
                {[...draft.blocks, ...draft.formatFindings].map((f, i) => <li key={i}>{f.detail}</li>)}
              </ul>
            )}
            {editing?.id === draft.id ? (
              <div className="space-y-2">
                {draft.segments.map((s, i) => (
                  <label key={i} className="block">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-gray-500">{s.part} ({s.kind})</span>
                    <textarea
                      rows={2}
                      value={editing.texts[i]}
                      onChange={(e) => setEditing({ id: draft.id, texts: editing.texts.map((t, j) => (j === i ? e.target.value : t)) })}
                      className={`${FIELD} w-full`}
                    />
                  </label>
                ))}
              </div>
            ) : draft.bodyMd ? (
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border border-white/10 bg-black p-3 leading-relaxed text-gray-200">{draft.bodyMd}</pre>
            ) : (
              <ol className="space-y-1 text-gray-400">{draft.segments.map((s, i) => <li key={i}><span className="text-gray-500">{s.part}:</span> {s.text}</li>)}</ol>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {editing?.id === draft.id ? (
                <>
                  <button type="button" disabled={busy} className={BTN} onClick={async () => {
                    setBusy(true);
                    const result = await updateDraft(draft.id, { texts: editing.texts });
                    setBusy(false);
                    if (result.draft) replace(result.draft);
                    setNote(result.ok ? null : result.error);
                    if (result.ok) setEditing(null);
                  }}>Save edit</button>
                  <button type="button" className={BTN} onClick={() => setEditing(null)}>Cancel</button>
                </>
              ) : (
                <button type="button" className={BTN} onClick={() => setEditing({ id: draft.id, texts: draft.segments.map((s) => s.text) })}>Edit</button>
              )}
              <button type="button" disabled={!draft.bodyMd || draft.checkStatus === 'blocked'} className={BTN} onClick={() => copyDraft(draft)}>Copy</button>
              <button type="button" disabled={busy || draft.checkStatus === 'blocked'} className={BTN} onClick={() => exportDraft(draft)}>Export markdown</button>
            </div>
            <p className="mt-2 text-[10px] font-mono text-gray-500">Written by {draft.provenance.model} ({draft.provenance.promptVersion}). Check it before you post it.</p>
          </li>
        ))}
      </ul>
    </section>
  );
};
