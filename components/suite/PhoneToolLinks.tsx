import React from 'react';
import { ICONS } from '../../constants';
import { AppView } from '../../types';

const ROW = 'w-full text-left px-3 py-2.5 min-h-11 rounded-xl text-xs hover:text-white hover:bg-gold/10 transition-colors flex items-center gap-2 outline-none focus-visible:ring-2 focus-visible:ring-gold';

const TOOLS = [
  [AppView.ORACLE_AGENT, 'Ask'],
  [AppView.INSTANT_AUDIT, 'Instant Audit'],
] as const;

/** Ask, Instant Audit, and Jump to a tool. Shown in the menu below the widths where the header shows them. */
export function PhoneToolLinks({ onOpen, onJump }: { onOpen: (view: AppView) => void; onJump: () => void }) {
  return (
    <>
      {TOOLS.map(([next, label]) => (
        <button key={label} type="button" onClick={() => onOpen(next)} className={`xl:hidden text-gray-300 ${ROW}`}>
          {label}
        </button>
      ))}
      <button
        type="button"
        onClick={onJump}
        aria-label="Jump to a tool"
        className={`lg:hidden text-gold-light border-t border-white/5 mt-1 pt-2 ${ROW}`}
      >
        <ICONS.Search className="w-3.5 h-3.5 text-gold-light" />
        <span className="truncate">Jump to a tool</span>
      </button>
    </>
  );
}
