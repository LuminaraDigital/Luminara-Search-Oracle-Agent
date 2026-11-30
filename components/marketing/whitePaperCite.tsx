import React from 'react';
import type { Cited, ClaimLabel } from '../../services/marketing/whitePaper';

const CHIP: Record<ClaimLabel, string> = {
  Fact: 'border-[var(--color-accent)] text-[var(--gold-light)]',
  Estimate: 'border-[var(--color-accent)] text-[var(--color-ink)]',
  Speculation: 'border-dashed border-[var(--color-ink)] text-[var(--color-ink)]',
};

export function openSource(id: string) {
  const el = document.getElementById(`src-${id}`);
  if (el instanceof HTMLDetailsElement) el.open = true;
}

export const CitedSpan: React.FC<{ cited: Cited }> = ({ cited }) => (
  <>
    {cited.text ? <span>{cited.text} </span> : null}
    <span className="mx-0.5 inline-flex max-w-full flex-wrap items-baseline gap-x-1.5 gap-y-1 align-baseline">
      <span className={`lx-claim inline-flex items-baseline gap-1 rounded-full border px-2 py-0.5 font-semibold uppercase tracking-[0.08em] ${CHIP[cited.label]}`}>
        {cited.label}
        {cited.note ? <span className="font-normal normal-case tracking-normal">{cited.note}</span> : null}
      </span>
      {cited.sources.map((id) => (
        <a key={id} href={`#src-${id}`} className="lx-link text-[13px]" onClick={() => openSource(id)}>
          {id}
        </a>
      ))}
    </span>
  </>
);
