import React, { useEffect, useRef } from 'react';
import './space.css';
import { MarketingNav } from '../MarketingNav';
import { MarketingAtmosphere } from './MarketingAtmosphere';
import { CursorTrail } from './CursorTrail';
import { MarketingFooter } from './MarketingFooter';
import { useMarketingChrome } from './marketingChrome';
import { prefersReducedMotion } from './deviceCapability';
import type { EvidenceState } from './earth/globeStory';

interface MarketingAction {
  label: string;
  onClick: () => void;
}

/** Inner-page section rule and body text, shared by hub and free tool pages. */
export const MARKETING_SECTION = 'mt-16 border-t pt-16 lx-hairline';
export const MARKETING_BODY = 'text-[15px] leading-relaxed text-[var(--color-ink-2)]';

/** Closing call to action over the horizon, directly above the footer. */
export interface MarketingClosing {
  eyebrow: string;
  title: React.ReactNode;
  body?: React.ReactNode;
  /** A gold button, or `form` (such as the domain check) in its place. */
  cta?: MarketingAction;
  form?: React.ReactNode;
  links?: MarketingAction[];
}

interface MarketingPageShellProps {
  footerStatement?: string;
  children: React.ReactNode;
  /** Wider main for tables / grids */
  wide?: boolean;
  closing?: MarketingClosing;
  /** First focusable control, before the nav. */
  skipLink?: boolean;
  rootClassName?: string;
}

/** Evidence label glyphs, the same marks as the landing legend: filled, half, dashed. */
export const EvidenceGlyph: React.FC<{ state: EvidenceState; large?: boolean }> = ({ state, large = false }) => {
  const size = large ? 'h-3.5 w-3.5' : 'h-2.5 w-2.5';
  if (state === 'Measured') {
    return <span aria-hidden className={`inline-block ${size} shrink-0 rounded-full bg-[var(--color-accent)]`} />;
  }
  if (state === 'Estimated') {
    return (
      <span
        aria-hidden
        className={`inline-block ${size} shrink-0 rounded-full border border-[var(--color-accent)] bg-[linear-gradient(90deg,var(--color-accent)_50%,transparent_50%)]`}
      />
    );
  }
  return <span aria-hidden className={`inline-block ${size} shrink-0 rounded-full border border-dashed border-[var(--color-ink-2)]`} />;
};

/** Centered page hero in the landing's type: eyebrow, serif headline, gold rule, lede. */
export const MarketingPageHeader: React.FC<{
  eyebrow: string;
  title: React.ReactNode;
  lede?: React.ReactNode;
  children?: React.ReactNode;
}> = ({ eyebrow, title, lede, children }) => (
  <header className="relative mx-auto max-w-4xl text-center">
    <p className="lx-eyebrow lx-enter-rise lx-d1 lx-fp-text">{eyebrow}</p>
    <h1 className="lx-display lx-h2 lx-enter-rise lx-d2 mt-6 [overflow-wrap:anywhere] lx-fp-text">{title}</h1>
    <span aria-hidden className="lx-rule lx-enter-draw lx-d3 mx-auto mt-8 lx-fp-text" />
    {lede && <p className="lx-lede lx-enter-rise lx-d3 mx-auto mt-7 max-w-2xl lx-fp-text">{lede}</p>}
    {children && (
      <div className="lx-enter-rise lx-d4 mt-9 flex flex-wrap items-center justify-center gap-x-7 gap-y-4">
        {children}
      </div>
    )}
  </header>
);

/** Shared marketing chrome: starfield backdrop, the one nav, a closing horizon and the one footer. */
export const MarketingPageShell: React.FC<MarketingPageShellProps> = ({
  footerStatement,
  children,
  wide = false,
  closing,
  skipLink = false,
  rootClassName = '',
}) => {
  const chrome = useMarketingChrome();
  const rootRef = useRef<HTMLDivElement>(null);

  // Scroll reveal: armed only when it can run, so content never hides without it.
  useEffect(() => {
    const root = rootRef.current;
    if (
      !root ||
      typeof IntersectionObserver === 'undefined' ||
      prefersReducedMotion() ||
      document.visibilityState !== 'visible'
    ) {
      return;
    }
    root.classList.add('lx-armed');
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.setAttribute('data-in', '');
            io.unobserve(entry.target);
          }
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.12 },
    );
    root.querySelectorAll('[data-reveal]').forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  return (
    <div
      ref={rootRef}
      className={`lx-root isolate relative min-h-[100dvh] overflow-x-clip font-sans antialiased selection:bg-gold selection:text-black ${rootClassName}`}
    >
      {skipLink ? (
        <a href="#main" className="lx-skip">
          Skip to content
        </a>
      ) : null}
      <MarketingAtmosphere intensity="page" />
      <CursorTrail />
      <MarketingNav
        brandLabel="Luminara Suite"
        onBrandClick={chrome.onHome}
        links={chrome.links}
        primaryCta={chrome.primaryCta}
        secondaryCta={chrome.secondaryCta}
        onSignOut={chrome.onSignOut}
      />
      <main
        id="main"
        tabIndex={-1}
        className={`relative z-10 mx-auto px-5 pb-24 pt-32 sm:px-8 sm:pb-32 sm:pt-44 outline-none ${wide ? 'max-w-6xl' : 'max-w-5xl'}`}
      >
        {children}
      </main>
      {closing ? (
        // clip, not hidden: the horizon is wider than the page, and a hidden box can still be
        // scrolled sideways by a centring scroll (scroll-to-text links), shifting the closing.
        <div className="relative overflow-clip border-t lx-hairline">
          <section aria-labelledby="closing-heading" className="relative z-10 px-5 pb-12 pt-24 text-center sm:px-8 sm:pt-32">
            <div data-reveal>
              <p className="lx-eyebrow">{closing.eyebrow}</p>
              <h2 id="closing-heading" className="lx-display lx-h2 mx-auto mt-6 max-w-4xl [overflow-wrap:anywhere]">
                {closing.title}
              </h2>
              {closing.body && <p className="lx-lede mx-auto mt-6 max-w-xl">{closing.body}</p>}
            </div>
            {closing.form && <div className="mt-10">{closing.form}</div>}
            {(closing.cta || (closing.links?.length ?? 0) > 0) && (
              <div className="mt-10 flex flex-wrap items-center justify-center gap-x-7 gap-y-4">
                {closing.cta && (
                  <button type="button" onClick={closing.cta.onClick} className="lx-btn lx-btn-gold">
                    {closing.cta.label}
                  </button>
                )}
                {closing.links?.map((link) => (
                  <button key={link.label} type="button" onClick={link.onClick} className="lx-link text-sm">
                    {link.label}
                  </button>
                ))}
              </div>
            )}
          </section>
          {/* The horizon hangs from the footer, so it clears the closing copy at any length. */}
          <div className="relative pt-36 sm:pt-44">
            <div aria-hidden className="lx-horizon top-14 sm:top-16" />
            <div className="relative z-10">
              <MarketingFooter statement={footerStatement} divider={false} />
            </div>
          </div>
        </div>
      ) : (
        <MarketingFooter statement={footerStatement} />
      )}
    </div>
  );
};
