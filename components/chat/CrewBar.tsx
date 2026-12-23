import React, { useState } from 'react';
import type { Message } from '../../types';
import { CREW, inThread, type CrewMember } from '../../services/chat/crew';

export function CrewBar({ current, messages, choose, disabled, home, activity, account, active }: {
  current: CrewMember;
  messages: Message[];
  choose: (member: CrewMember) => void;
  disabled: boolean;
  home: () => void;
  activity: () => void;
  account: () => void;
  active?: 'home' | 'chats' | 'activity';
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rows = CREW.map(member => {
    const turns = messages.filter(m => inThread(m, member));
    const last = turns.at(-1);
    const match = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase());
    const found = turns.slice().reverse().find(m => match(m.displayContent ?? m.content));
    return { member, last, found, visible: found || match(member.name + ' ' + member.task) };
  }).filter(row => row.visible).sort((a, b) => (b.last?.timestamp ?? 0) - (a.last?.timestamp ?? 0));
  const close = () => { setOpen(false); setQuery(''); };
  return (
    <div data-searching={open || undefined} className="workspace-nav relative z-40 shrink-0 border-b border-gold/15 bg-black" onKeyDown={e => { if (e.key === 'Escape') close(); }}>
      <nav aria-label="Workspace" className="flex items-center justify-evenly max-w-3xl mx-auto text-xs sm:text-sm text-gray-300 [&>button]:min-h-12 [&>button]:px-2 sm:[&>button]:px-5 [&>button[aria-current]]:text-gold-light [&>button[aria-current]]:shadow-[inset_0_-2px_var(--gold)] [&>button:hover]:text-gold-light">
        <button aria-current={active === 'home' ? 'page' : undefined} onClick={() => { close(); home(); }}>Home</button>
        <button disabled={disabled} aria-current={active === 'chats' ? 'page' : undefined} onClick={() => { close(); choose(current); }}>Chats</button>
        <button aria-expanded={open} className="flex items-center gap-1 text-gold-light" onClick={() => open ? close() : setOpen(true)}>
          <img src={'/crew/' + current.id + '.webp'} width="32" height="32" alt="" />Crew ▾
        </button>
        <button aria-current={active === 'activity' ? 'page' : undefined} onClick={() => { close(); activity(); }}>Activity</button>
        <button onClick={() => { close(); account(); }}>Account</button>
      </nav>
      <div className="workspace-agents">
        <h2>Agents</h2>
        {CREW.map(member => (
          <button key={member.id} type="button" disabled={disabled}
            aria-current={active === 'chats' && current.id === member.id ? 'page' : undefined}
            onClick={() => { close(); choose(member); }}>
            <img src={'/crew/' + member.id + '.webp'} width="32" height="32" alt="" />
            {member.name}
          </button>
        ))}
      </div>
      {open && (
        <section aria-label="Crew chats" className="absolute top-full inset-x-0 mx-auto w-full max-w-md max-h-[65dvh] overflow-y-auto rounded-b-3xl border border-gold/25 bg-surface-2 p-3 shadow-2xl">
          <button type="button" className="w-full text-left min-h-11 text-sm text-gray-300" onClick={close}>Back to workspace</button>
          <input autoFocus type="search" aria-label="Search assistants and chats" placeholder="Search assistants and chats" value={query} onChange={e => setQuery(e.target.value)} className="w-full rounded-xl bg-white/5 p-3 text-sm text-white" />
          {rows.length === 0 && <p className="p-4">No matching chats</p>}
          {rows.map(({ member, found, last }) => (
            <button key={member.id} disabled={disabled} onClick={() => { choose(member); close(); }} className="flex items-center gap-3 p-2 w-full rounded-xl hover:bg-white/5 text-left disabled:opacity-50">
              <img width="52" height="52" alt="" src={'/crew/' + member.id + '.webp'} />
              <span className="min-w-0"><strong className="text-gold-light">{member.name}</strong>
                <span className="block truncate text-sm text-gray-300">{found?.displayContent || found?.content || last?.content || member.task}</span>
              </span>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}
