import React, { useRef, useState } from 'react';
import { apiBase, workerFetchWithAuthRetry } from '../../services/apiClient';
import type { CrewMember } from '../../services/chat/crew';

type Profile = {
  memory: string;
  task: string;
  cap: number;
  cadence: string;
  used: number;
  runs: { started: number; state: string; result: string }[];
};

async function jpeg(file: File) {
  if (file.size > 8_000_000) throw Error('Choose an image under 8 MB.');
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw Error('Image conversion unavailable.');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  } finally {
    bitmap.close();
  }
}

export function CrewControls({ bot, attach }: { bot: CrewMember; attach: (value: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [profile, set] = useState<Profile>();
  const [busy, lock] = useState(false);
  const [notice, report] = useState('');
  const [file, choose] = useState<File>();
  const [description, review] = useState('');
  const field = 'block w-full p-3 mt-1 rounded-lg border border-white/20 bg-black text-white';
  async function request(method: string, body?: unknown) {
    const response = await workerFetchWithAuthRetry(apiBase() + '/api/crew/' + bot.id, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Crew unavailable.');
    return data;
  }
  async function update(action: 'refresh' | 'save' | 'run' | 'image' | 'clear') {
    lock(true);
    report('');
    try {
      if (action === 'clear') {
        await request('DELETE');
        review('');
        choose(undefined);
      }
      if (profile && (action === 'save' || action === 'run' || action === 'image')) {
        const { memory, task, cadence, cap } = profile;
        await request('PUT', { memory, task, cadence, cap });
        report('Saved');
        if (action === 'run') {
          await request('POST', {});
          report('Started. Refresh to see the draft.');
        }
        if (action === 'image' && file) {
          review((await request('POST', { image: await jpeg(file) })).text);
          report('Review the description before attaching it.');
        }
      }
      set(await request('GET'));
    } catch (e) {
      report(e instanceof Error ? e.message : 'Could not reach your crew.');
    } finally {
      lock(false);
    }
  }
  function attachText(value: string) {
    attach(value);
    dialog.current?.close();
  }
  return <>
    <button type="button" className="py-3" disabled={busy} onClick={() => {
      set(undefined);
      dialog.current?.showModal();
      void update('refresh');
    }}>Routines & images</button>
    <dialog ref={dialog} aria-label={bot.name + ' routines'} onClose={() => { choose(undefined); review(''); set(undefined); }}
      className="m-auto w-[min(94vw,30rem)] rounded-2xl border border-gold-light/30 bg-neutral-950 p-5 text-sm text-white backdrop:bg-black/75">
      <header className="flex items-center justify-between">
        <h2 className="text-lg text-gold-light">{bot.name} routines</h2>
        <button className="p-3" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <p role="status" className="text-gold-light">{busy ? 'Working…' : notice}</p>
      {profile && <fieldset disabled={busy} className="space-y-4 disabled:opacity-70">
        <label className="block">Account notes · synced across devices
          <textarea className={field} maxLength={1200} value={profile.memory} onChange={e => set({ ...profile, memory: e.target.value })} />
        </label>
        {profile.memory && <button className="text-gold-light" onClick={() => attachText(profile.memory)}>Attach notes to chat</button>}
        <label className="block">Task · drafts only
          <textarea className={field} maxLength={800} placeholder="Draft a weekly brief from my notes" value={profile.task} onChange={e => set({ ...profile, task: e.target.value })} />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label>Schedule
            <select className={field} value={profile.cadence} onChange={e => set({ ...profile, cadence: e.target.value })}>
              <option value="off">Off</option><option value="daily">Daily</option><option value="weekly">Mondays</option>
            </select>
          </label>
          <label>Monthly cents
            <input type="number" min={0} max={500} className={field} value={profile.cap} onChange={e => set({ ...profile, cap: Number(e.target.value) })} />
          </label>
        </div>
        <p className="text-white/70">Runs at 08:00 UTC. {profile.used}¢ reserved this month for {bot.name}. Each attempt reserves 1¢ including images. Separate from chat and billing.</p>
        <div className="flex items-center gap-5 text-gold-light">
          <button className="rounded-lg bg-gold-light px-5 py-3 text-black" onClick={() => update('save')}>Save</button>
          <button disabled={!profile.task.trim() || profile.cap <= profile.used} className="disabled:opacity-50" onClick={() => update('run')}>Save & run</button>
          <button onClick={() => update('refresh')}>Refresh</button>
        </div>
        <label className="block">Analyze a screenshot with Cloudflare AI
          <input type="file" className={field} accept="image/jpeg,image/png,image/webp" onChange={e => { choose(e.target.files?.[0]); review(''); }} />
        </label>
        {file && <button className="text-gold-light" onClick={() => update('image')}>Save & analyze image</button>}
        {description && <><p>{description}</p><button className="text-gold-light" onClick={() => attachText(description)}>Attach description</button></>}
        {profile.runs.map((run, i) => <article key={i} className="border-t border-white/15 pt-3">
          <small className="text-gold-light">{new Date(run.started).toLocaleString()} · {run.state}</small>
          <p className="whitespace-pre-wrap break-words">{run.result}</p>
          {run.result && <button className="py-2 text-gold-light" onClick={() => attachText(run.result)}>Attach draft</button>}
        </article>)}
        <button onClick={() => { if (window.confirm('Erase notes and drafts and stop this schedule? Usage counts remain.')) void update('clear'); }}>Erase routine and drafts</button>
      </fieldset>}
    </dialog>
  </>;
}
