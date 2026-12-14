import React, { useEffect, useRef, useState } from 'react';

/**
 * The account actions behind one button, so the phone's top bar is a single row. Beside the
 * page (the side rail) the button is hidden and the actions are simply listed, as before.
 * A plain show-and-hide region, not a menu role: the Calm switch inside stays a real switch.
 */
export const AccountMenu: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    const onPress = (e: PointerEvent) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPress);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPress);
    };
  }, [open]);

  return (
    <div
      className="ob-account-menu"
      ref={root}
      // Tabbing on past the list closes it. A press that moves focus nowhere is left to the handler above.
      onBlur={(e) => { if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
    >
      <button
        ref={button}
        type="button"
        className="ob-btn ob-account-btn"
        aria-expanded={open}
        aria-controls="ob-account-actions"
        onClick={() => setOpen((v) => !v)}
      >
        Account
      </button>
      <div id="ob-account-actions" className={`ob-account-actions${open ? ' ob-account-actions--open' : ''}`}>
        {children}
      </div>
    </div>
  );
};
