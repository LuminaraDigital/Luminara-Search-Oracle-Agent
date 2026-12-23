import React, { useState } from 'react';
import { CREW, type CrewMember } from '../../services/chat/crew';

export function CrewHome({ choose, audit, domain, disabled }: {
  choose: (member: CrewMember) => void;
  audit: () => void;
  domain: string;
  disabled: boolean;
}) {
  const [bot, select] = useState<CrewMember>(CREW[0]);
  return (
    <section aria-label="Your crew" className="mb-6 rounded-3xl border border-gold/25 overflow-hidden bg-black text-white">
      <div className="grid items-center sm:grid-cols-[1fr_38%] bg-gradient-to-bl from-gold/15 via-transparent to-transparent">
        <img src={'/crew/' + bot.id + '.webp'} width="360" height="360" alt=""
          className="mx-auto w-40 sm:w-full sm:order-last object-contain" />
        <div className="min-w-0 px-5 pb-6 sm:p-9 text-center sm:text-left">
          <p className="text-gold-light text-xs uppercase tracking-[0.16em] truncate">{domain || 'Your AI visibility'}</p>
          <div aria-live="polite" aria-atomic="true">
            <h1 className="mt-3 font-display text-4xl sm:text-5xl lg:text-6xl tracking-tight">Ask {bot.name}</h1>
            <p className="mt-3 text-gray-300 leading-relaxed max-w-md mx-auto sm:mx-0">{bot.task}</p>
          </div>
          <div className="mt-6 flex flex-wrap justify-center sm:justify-start gap-3">
            <button disabled={disabled} onClick={() => choose(bot)} className="mkt-cta-primary disabled:opacity-50">Chat with {bot.name}</button>
            <button onClick={audit} className="mkt-cta-secondary">{domain ? 'Run another audit' : 'Start Instant Audit'}</button>
          </div>
        </div>
      </div>
      <div className="grid grid-cols-3 sm:grid-cols-6 border-t border-gold/20 gap-1 p-2 sm:p-3">
        {CREW.map(member => (
          <button key={member.id} aria-pressed={member.id === bot.id} onClick={() => select(member)}
            className="flex flex-col lg:flex-row items-center justify-center gap-1 py-2 rounded-2xl text-sm text-gray-300 border border-transparent hover:bg-white/5 aria-pressed:bg-gold/10 aria-pressed:border-gold/40 aria-pressed:text-gold-light">
            <img src={'/crew/' + member.id + '.webp'} width="48" height="48" alt="" />
            {member.name}
          </button>
        ))}
      </div>
    </section>
  );
}
