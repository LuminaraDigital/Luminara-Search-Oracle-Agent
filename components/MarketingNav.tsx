import React, { useEffect, useId, useRef, useState } from 'react';
import { ICONS } from '../constants';
import './marketing/space.css';

export interface MarketingNavLink {
  label: string;
  onClick: () => void;
  /** Real URL so the item can open in a new tab. Plain click still runs onClick. */
  href?: string;
  desktopHidden?: boolean;
  /** Marks the page the visitor is on. */
  current?: boolean;
}

function followClick(event: React.MouseEvent, onClick: () => void) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  onClick();
}

function NavItem({
  href,
  onClick,
  className,
  current,
  children,
}: {
  href?: string;
  onClick: () => void;
  className: string;
  current?: boolean;
  children: React.ReactNode;
}) {
  if (!href) {
    return (
      <button type="button" onClick={onClick} className={className} aria-current={current ? 'page' : undefined}>
        {children}
      </button>
    );
  }
  return (
    <a
      href={href}
      className={className}
      aria-current={current ? 'page' : undefined}
      onClick={(event) => followClick(event, onClick)}
    >
      {children}
    </a>
  );
}

interface MarketingNavProps {
  brandLabel: string;
  onBrandClick: () => void;
  links: MarketingNavLink[];
  primaryCta: { label: string; onClick: () => void; href?: string };
  secondaryCta?: { label: string; onClick: () => void; href?: string };
  /** Present only when signed in. */
  onSignOut?: () => void;
  trailing?: React.ReactNode;
}

/**
 * Fixed marketing nav: transparent over the space hero, a dark blurred bar once scrolled.
 */
export const MarketingNav: React.FC<MarketingNavProps> = ({
  brandLabel,
  onBrandClick,
  links,
  primaryCta,
  secondaryCta,
  onSignOut,
  trailing,
}) => {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const panelId = useId();
  const burgerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        burgerRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    // Lock the root, not body: html has overflow-x: clip, so a body lock would not stop
    // scrolling and would turn body into a scroll container that breaks sticky stages.
    const root = document.documentElement;
    const prev = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      root.style.overflow = prev;
    };
  }, [open]);

  const run = (fn: () => void) => {
    setOpen(false);
    fn();
  };

  return (
    <nav
      data-solid={scrolled || open}
      className="lx-nav fixed z-50 left-0 right-0 top-0 border-b border-transparent"
      style={{
        paddingTop: 'max(0px, env(safe-area-inset-top, 0px))',
        paddingLeft: 'max(0px, env(safe-area-inset-left, 0px))',
        paddingRight: 'max(0px, env(safe-area-inset-right, 0px))',
      }}
    >
      <div className="flex items-center justify-between gap-3 px-4 sm:px-6 md:px-8 py-3 min-h-[4.25rem] max-w-7xl mx-auto">
        <button
          type="button"
          className="flex items-center gap-2.5 group cursor-pointer text-left min-w-0 focus-visible:ring-2 focus-visible:ring-[var(--color-focus)] focus-visible:outline-none rounded"
          onClick={onBrandClick}
          aria-label="Luminara Suite home"
        >
          <ICONS.LuminaraLogo className="w-7 h-7 shrink-0" />
          <span className="font-serif text-xl tracking-tight text-[var(--color-ink)] truncate">
            {brandLabel}
          </span>
        </button>

        <div className="flex items-center gap-2 sm:gap-4 shrink-0">
          <div className="hidden xl:flex items-center gap-4 mr-2">
            {links
              .filter((l) => !l.desktopHidden)
              .map((link) => (
                <NavItem
                  key={link.label}
                  href={link.href}
                  onClick={link.onClick}
                  current={link.current}
                  className={`inline-flex items-center justify-center whitespace-nowrap text-sm hover:text-[var(--color-ink)] transition-colors focus-visible:ring-2 focus-visible:ring-[var(--color-focus)] focus-visible:outline-none rounded min-h-6 min-w-6 px-1.5 py-1 ${
                    link.current ? 'text-[var(--gold-light)]' : 'text-ink/75'
                  }`}
                >
                  {link.label}
                </NavItem>
              ))}
          </div>

          {secondaryCta && (
            <NavItem
              href={secondaryCta.href}
              onClick={secondaryCta.onClick}
              className="hidden sm:inline-flex whitespace-nowrap text-sm text-ink/75 hover:text-[var(--color-ink)] transition-colors min-h-11 items-center px-2 focus-visible:ring-2 focus-visible:ring-[var(--color-focus)] focus-visible:outline-none rounded"
            >
              {secondaryCta.label}
            </NavItem>
          )}

          {onSignOut && (
            <button
              type="button"
              onClick={onSignOut}
              className="hidden sm:inline-flex whitespace-nowrap text-sm text-ink/75 hover:text-[var(--color-ink)] transition-colors min-h-11 items-center px-2 focus-visible:ring-2 focus-visible:ring-[var(--color-focus)] focus-visible:outline-none rounded"
            >
              Sign out
            </button>
          )}

          <NavItem
            href={primaryCta.href}
            onClick={primaryCta.onClick}
            className="hidden sm:inline-flex lx-btn lx-btn-gold !min-h-10 !py-2 !px-5 text-sm"
          >
            {primaryCta.label}
          </NavItem>

          {trailing}

          <button
            ref={burgerRef}
            type="button"
            className="xl:hidden inline-flex items-center justify-center w-11 h-11 rounded-full border border-[var(--color-rule)] bg-black/40 text-[var(--color-ink)] focus-visible:ring-2 focus-visible:ring-[var(--color-focus)] focus-visible:outline-none"
            aria-expanded={open}
            aria-controls={panelId}
            aria-label={open ? 'Close menu' : 'Open menu'}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <ICONS.Close className="w-5 h-5" /> : <ICONS.List className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {open && (
        <div
          id={panelId}
          className="xl:hidden border-t border-[var(--color-rule)] bg-black/95"
          style={{
            maxHeight: 'min(70dvh, 28rem)',
            overflowY: 'auto',
            paddingBottom: 'max(1rem, env(safe-area-inset-bottom, 0px))',
          }}
        >
          <div className="flex flex-col p-2 max-w-7xl mx-auto">
            {links.map((link) => (
              <NavItem
                key={`m-${link.label}`}
                href={link.href}
                onClick={() => run(link.onClick)}
                current={link.current}
                className={`w-full text-left whitespace-nowrap px-4 py-3.5 min-h-12 text-sm focus-visible:ring-2 focus-visible:ring-[var(--color-focus)] focus-visible:outline-none ${
                  link.current
                    ? 'text-[var(--color-ink)] border-l-2 border-[var(--color-accent)]'
                    : 'text-[var(--color-ink-2)] border-l-2 border-transparent'
                }`}
              >
                {link.label}
              </NavItem>
            ))}
            {secondaryCta && (
              <NavItem
                href={secondaryCta.href}
                onClick={() => run(secondaryCta.onClick)}
                className="w-full text-left whitespace-nowrap px-4 py-3.5 min-h-12 text-sm text-[var(--color-ink)] focus-visible:ring-2 focus-visible:ring-[var(--color-focus)] focus-visible:outline-none"
              >
                {secondaryCta.label}
              </NavItem>
            )}
            {onSignOut && (
              <button
                type="button"
                onClick={() => run(onSignOut)}
                className="w-full text-left whitespace-nowrap px-4 py-3.5 min-h-12 text-sm text-[var(--color-ink-2)] focus-visible:ring-2 focus-visible:ring-[var(--color-focus)] focus-visible:outline-none"
              >
                Sign out
              </button>
            )}
            <div className="px-2 pt-2 pb-3">
              <NavItem href={primaryCta.href} onClick={() => run(primaryCta.onClick)} className="lx-btn lx-btn-gold w-full">
                {primaryCta.label}
              </NavItem>
            </div>
          </div>
        </div>
      )}
    </nav>
  );
};

export default MarketingNav;
