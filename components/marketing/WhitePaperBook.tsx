import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AuditHandoff } from '../../services/activation/auditHandoff';
import { MARKETING_ORIGIN } from '../../services/marketing/pageMeta';
import {
  collectSourceIds,
  WHITE_PAPER_PATH,
  WHITE_PAPER_PDF_PATH,
  WHITE_PAPER_PRODUCT_LINKS,
  type WhitePaperSection,
} from '../../services/marketing/whitePaper';
import { WHITE_PAPER_SECTIONS } from '../../services/marketing/whitePaperSections';
import { whitePaperSource } from '../../services/marketing/whitePaperSources';
import { DomainCheck } from './DomainCheck';
import { MARKETING_BODY } from './MarketingPageShell';
import { countUp, EASE_OUT, EASE_TURN, prefersReducedMotionNow, segment, usePlayOnce, type Easing } from './motion/frame';
import { CitedSpan, openSource } from './whitePaperCite';
import { AgencyBrief, BlockView, SourceAppendix } from './whitePaperRender';
import './whitePaper.css';

const CANONICAL = `${MARKETING_ORIGIN}${WHITE_PAPER_PATH}`;
export const BOOK_CHECK_INPUT_ID = 'white-paper-domain';
const TURN_MS = 950;

/* ------------------------------------------------------------- page model */

export type BookPage =
  | { kind: 'brief'; id: 'short-read' }
  | { kind: 'cover'; id: 'cover' }
  | { kind: 'opener'; id: string; section: WhitePaperSection; chapter: number }
  | { kind: 'body'; id: string; section: WhitePaperSection; chapter: number }
  | { kind: 'check'; id: 'white-paper-check' }
  | { kind: 'back'; id: 'back-cover' };

/** Book order: each spread is [left, right]. A chapter is its opener on the left and its text on the right. */
export function bookPages(sections: readonly WhitePaperSection[] = WHITE_PAPER_SECTIONS): BookPage[] {
  const pages: BookPage[] = [
    { kind: 'brief', id: 'short-read' },
    { kind: 'cover', id: 'cover' },
  ];
  sections.forEach((section, index) => {
    pages.push({ kind: 'opener', id: `${section.id}-opener`, section, chapter: index + 1 });
    pages.push({ kind: 'body', id: section.id, section, chapter: index + 1 });
  });
  pages.push({ kind: 'check', id: 'white-paper-check' }, { kind: 'back', id: 'back-cover' });
  return pages;
}

/** On a phone the cover comes first, then the short read. */
export function phoneOrder(pages: readonly BookPage[]): BookPage[] {
  return [pages[1], pages[0], ...pages.slice(2)];
}

/** Next view index for a key, or the same index when the key does not turn a page. */
export function bookIndexAfterKey(index: number, key: string, count: number): number {
  if (count <= 0) return 0;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowRight' || key === 'PageDown') return Math.min(count - 1, index + 1);
  if (key === 'ArrowLeft' || key === 'PageUp') return Math.max(0, index - 1);
  return index;
}

/** Positive dx moves back. A small or mostly vertical move stays put. */
export function bookIndexAfterSwipe(index: number, dx: number, dy: number, count: number): number {
  if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy)) return index;
  return bookIndexAfterKey(index, dx < 0 ? 'ArrowRight' : 'ArrowLeft', count);
}

/** Where a page sits during a frame: which slot, how far it has turned, how much shadow falls on it. */
export interface Placement {
  slot: 'L' | 'R' | 'S';
  z: number;
  rotate: number;
  origin: 'left' | 'right';
  shade: number;
  opacity: number;
}

export interface Turn {
  dir: 1 | -1;
  from: number;
  to: number;
  progress: number;
}

/** Pure: page placements for a spread (desktop) or a single page (phone) at one turn progress. */
export function placements(pages: readonly BookPage[], spread: boolean, at: number, turn: Turn | null): Map<string, Placement> {
  const out = new Map<string, Placement>();
  const put = (page: BookPage | undefined, placement: Placement) => {
    if (page) out.set(page.id, placement);
  };
  const flat = (slot: Placement['slot'], shade = 0): Placement => ({ slot, z: 1, rotate: 0, origin: 'left', shade, opacity: 1 });
  if (spread) {
    if (!turn) {
      put(pages[at * 2], flat('L'));
      put(pages[at * 2 + 1], flat('R'));
      return out;
    }
    const p = turn.progress;
    const angle = 180 * p;
    const lift = Math.sin(Math.PI * p);
    if (turn.dir === 1) {
      put(pages[turn.from * 2], flat('L', 0.55 * segment(p, 0.5, 1, (t) => 1 - t)));
      put(pages[turn.to * 2 + 1], flat('R', 0.6 * (1 - p)));
      put(pages[turn.from * 2 + 1], { slot: 'R', z: 3, rotate: -angle, origin: 'left', shade: 0.55 * lift, opacity: 1 });
      put(pages[turn.to * 2], { slot: 'L', z: 3, rotate: 180 - angle, origin: 'right', shade: 0.55 * lift, opacity: 1 });
    } else {
      put(pages[turn.to * 2], flat('L', 0.6 * (1 - p)));
      put(pages[turn.from * 2 + 1], flat('R', 0.55 * segment(p, 0.5, 1, (t) => 1 - t)));
      put(pages[turn.from * 2], { slot: 'L', z: 3, rotate: angle, origin: 'right', shade: 0.55 * lift, opacity: 1 });
      put(pages[turn.to * 2 + 1], { slot: 'R', z: 3, rotate: angle - 180, origin: 'left', shade: 0.55 * lift, opacity: 1 });
    }
    return out;
  }
  if (!turn) {
    put(pages[at], flat('S'));
    return out;
  }
  const p = turn.progress;
  if (turn.dir === 1) {
    put(pages[turn.to], flat('S', 0.5 * (1 - p)));
    put(pages[turn.from], { slot: 'S', z: 3, rotate: -180 * p, origin: 'left', shade: 0.5 * p, opacity: 1 });
  } else {
    put(pages[turn.from], flat('S', 0.5 * p));
    put(pages[turn.to], { slot: 'S', z: 3, rotate: -180 * (1 - p), origin: 'left', shade: 0.5 * (1 - p), opacity: 1 });
  }
  return out;
}

/* ------------------------------------------------------------ page bodies */

const Orbit: React.FC<{ play: number; size?: number }> = ({ play, size = 220 }) => (
  <svg width={size} height={size} viewBox="0 0 220 220" aria-hidden className="wp-orbit">
    <defs>
      <radialGradient id="wp-orb" cx="38%" cy="34%" r="70%">
        <stop offset="0%" stopColor="var(--gold-light)" />
        <stop offset="45%" stopColor="var(--gold)" />
        <stop offset="100%" stopColor="var(--surface-1)" />
      </radialGradient>
    </defs>
    {[96, 74, 52].map((r, i) => (
      <circle
        key={r}
        cx={110}
        cy={110}
        r={r}
        fill="none"
        stroke="var(--color-accent)"
        strokeOpacity={0.5 - i * 0.1}
        strokeWidth={1}
        pathLength={1}
        strokeDasharray="1 1"
        strokeDashoffset={1 - segment(play, i * 0.12, 0.7 + i * 0.1)}
      />
    ))}
    <circle cx={110} cy={110} r={26 * segment(play, 0.2, 0.8)} fill="url(#wp-orb)" />
    {[0, 1, 2].map((i) => {
      const a = (-90 + i * 125 + 220 * segment(play, 0, 1)) * (Math.PI / 180);
      const r = [96, 74, 52][i];
      return <circle key={i} cx={110 + r * Math.cos(a)} cy={110 + r * Math.sin(a)} r={3} fill="var(--gold-light)" opacity={segment(play, 0.3 + i * 0.1, 0.8)} />;
    })}
  </svg>
);

const RunningHead: React.FC<{ left: string; right?: string }> = ({ left, right }) => (
  <p className="wp-running-head flex items-center justify-between gap-4 text-[11px] font-semibold uppercase tracking-[0.2em]">
    <span className="whitespace-nowrap">{left}</span>
    {right ? <span className="hidden truncate sm:inline">{right}</span> : null}
  </p>
);

const CoverPage: React.FC<{ visible: boolean }> = ({ visible }) => {
  const play = usePlayOnce(visible, 1800);
  const figures = ['executive-summary', 'problem', 'evidence'].flatMap((id) => {
    const figure = WHITE_PAPER_SECTIONS.find((section) => section.id === id)?.opener?.figure;
    return figure ? [figure] : [];
  });
  return (
    <div className="flex h-full flex-col">
      <RunningHead left="Luminara Suite" right="November 2026 edition" />
      <div className="flex flex-1 flex-col items-center justify-center text-center">
        <Orbit play={play} size={180} />
        <p className="mt-6 text-[12px] font-semibold uppercase tracking-[0.3em] text-[var(--gold-light)]" style={{ opacity: segment(play, 0.2, 0.6) }}>
          White paper
        </p>
        <h1 className="lx-display mt-3 text-[clamp(2.2rem,4.2vw,3.4rem)] leading-[1.02]" style={{ opacity: segment(play, 0.3, 0.75), translate: `0 ${(1 - segment(play, 0.3, 0.75)) * 14}px` }}>
          Product and <span className="italic lx-gold-text pr-[0.08em]">methodology.</span>
        </h1>
        <p className={`mx-auto mt-4 max-w-sm ${MARKETING_BODY}`} style={{ opacity: segment(play, 0.45, 0.9) }}>
          For independent real estate agencies in Australia, Oceania and South-East Asia. Every number is labeled and sourced.
        </p>
        <ul className="mt-8 grid w-full max-w-md grid-cols-3 gap-2">
          {figures.map((figure, index) => {
            const enter = segment(play, 0.5 + index * 0.1, 1);
            return (
              <li key={figure.value} className="wp-tile rounded-2xl px-2 py-3" style={{ opacity: 0.2 + 0.8 * enter }}>
                <p className="lx-display text-[1.6rem] leading-none text-[var(--gold-light)] tabular-nums">{countUp(figure.value, enter)}</p>
                <p className="mt-2 text-[11px] leading-snug text-[var(--color-ink-2)]">{figure.label}</p>
              </li>
            );
          })}
        </ul>
      </div>
      <p className="text-center text-[12px] text-[var(--color-ink-2)]">Drag the page corner, swipe, or use the arrow keys.</p>
    </div>
  );
};

const LabelKey: React.FC = () => (
  <dl className="mt-6 grid gap-3 text-[14px]">
    {[
      ['Fact', 'Stated or measured by the named source.'],
      ['Estimate', 'A published model or projection. Directional.'],
      ['Speculation', 'Reasoning in this paper. Not a measurement.'],
    ].map(([term, meaning]) => (
      <div key={term} className="flex items-baseline gap-3">
        <dt className={`lx-claim inline-flex shrink-0 rounded-full border px-2 py-0.5 font-semibold uppercase tracking-[0.08em] ${term === 'Speculation' ? 'border-dashed border-[var(--color-ink)]' : 'border-[var(--color-accent)] text-[var(--gold-light)]'}`}>
          {term}
        </dt>
        <dd className={MARKETING_BODY}>{meaning}</dd>
      </div>
    ))}
  </dl>
);

const BriefPage: React.FC = () => (
  <div className="flex h-full flex-col">
    <RunningHead left="Before you start" />
    <div className="wp-scroll -mx-2 mt-4 flex-1 overflow-y-auto px-2">
      <AgencyBrief />
      <h2 className="lx-display mt-8 text-[1.3rem]">How to read the labels</h2>
      <LabelKey />
    </div>
  </div>
);

const OpenerPage: React.FC<{ section: WhitePaperSection; chapter: number; visible: boolean }> = ({ section, chapter, visible }) => {
  const play = usePlayOnce(visible, 1600);
  const figure = section.opener?.figure;
  const charts = section.blocks.flatMap((block) => (block.kind === 'chart' ? [block.title] : []));
  return (
    <div className="flex h-full flex-col">
      <RunningHead left={`Chapter ${chapter}`} />
      <div className="relative flex flex-1 flex-col justify-center">
        <div className="pointer-events-none absolute -right-10 top-1/2 -translate-y-1/2 opacity-60">
          <Orbit play={play} size={260} />
        </div>
        <p aria-hidden className="wp-numeral lx-display leading-none" style={{ opacity: segment(play, 0, 0.5) }}>
          {String(chapter).padStart(2, '0')}
        </p>
        <p className="mt-4 text-[12px] font-semibold uppercase tracking-[0.28em] text-[var(--gold-light)]">{section.opener?.kicker ?? section.nav}</p>
        <p className="lx-display mt-3 max-w-md text-[clamp(1.7rem,2.8vw,2.4rem)] leading-[1.08] text-[var(--color-ink)]" style={{ opacity: segment(play, 0.15, 0.6), translate: `0 ${(1 - segment(play, 0.15, 0.6)) * 12}px` }}>
          {section.title}
        </p>
        {figure ? (
          <div className="mt-8 max-w-md" style={{ opacity: segment(play, 0.35, 0.8) }}>
            <p className="lx-display text-[clamp(3rem,6vw,4.6rem)] leading-none text-[var(--gold-light)] tabular-nums">{countUp(figure.value, segment(play, 0.35, 1))}</p>
            <p className={`mt-3 ${MARKETING_BODY}`}>
              {figure.label} <CitedSpan cited={figure.cited} />
            </p>
          </div>
        ) : null}
        {charts.length > 0 ? (
          <div className="mt-8 max-w-md" style={{ opacity: segment(play, 0.5, 1) }}>
            <p className="text-[12px] font-semibold uppercase tracking-[0.2em] text-[var(--color-ink-2)]">In this chapter</p>
            <ul className="mt-3 space-y-1.5 text-[14px] text-[var(--color-ink)]">
              {charts.slice(0, 3).map((title) => (
                <li key={title} className="flex gap-2">
                  <span aria-hidden className="mt-[0.6em] h-1 w-1 shrink-0 rounded-full bg-[var(--color-accent)]" />
                  {title}
                </li>
              ))}
            </ul>
            {charts.length > 3 ? <p className="mt-2 text-[13px] text-[var(--color-ink-2)]">{`and ${charts.length - 3} more`}</p> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
};

const BodyPage: React.FC<{ section: WhitePaperSection; chapter: number }> = ({ section, chapter }) => {
  const sourceIds = collectSourceIds(section);
  return (
    <div className="flex h-full flex-col">
      <RunningHead left={`${String(chapter).padStart(2, '0')} · ${section.nav}`} right="Luminara Suite white paper" />
      <div className="wp-scroll -mx-2 mt-4 flex-1 overflow-y-auto px-2 pb-6" data-scroll>
        <h2 id={`${section.id}-heading`} className="lx-display lx-h3">
          {section.title}
        </h2>
        {section.blocks.map((block, index) => (
          <BlockView key={`${section.id}-${index}`} block={block} />
        ))}
        {section.id === 'sources' ? <SourceAppendix /> : null}
        {sourceIds.length > 0 && section.id !== 'sources' ? (
          <details className="lx-faq mt-8 border-t pt-2 lx-hairline">
            <summary className="flex items-center justify-between gap-4 py-3 text-sm text-[var(--color-ink)]">
              <span>Sources in this chapter</span>
              <span aria-hidden className="lx-faq-icon inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--color-rule)] text-lg leading-none text-[var(--gold-light)]">
                +
              </span>
            </summary>
            <ul className="space-y-2 pb-4">
              {sourceIds.map((id) => (
                <li key={id} className={`text-sm ${MARKETING_BODY}`}>
                  <a href={`#src-${id}`} className="lx-link" onClick={() => openSource(id)}>
                    {id}
                  </a>
                  {` ${whitePaperSource(id).title}`}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </div>
  );
};

const CheckPage: React.FC<{ isAuthenticated?: boolean; onFullAudit: (handoff?: AuditHandoff) => void }> = ({ isAuthenticated, onFullAudit }) => (
  <div className="flex h-full flex-col">
    <RunningHead left="Try it" />
    <div className="wp-scroll -mx-2 mt-4 flex-1 overflow-y-auto px-2">
      <h2 id="white-paper-check-heading" className="lx-display lx-h3">
        Check a domain
      </h2>
      <p className={`mt-5 ${MARKETING_BODY}`}>The free check reads a homepage title and description, robots.txt, and llms.txt. No card.</p>
      <div className="mt-8">
        <DomainCheck inputId={BOOK_CHECK_INPUT_ID} isAuthenticated={isAuthenticated} onFullAudit={onFullAudit} surface="white_paper" />
      </div>
      <p className={`mt-6 ${MARKETING_BODY}`}>
        <a href="/" className="lx-link">Free check</a>
        {' · '}
        <a href="/pricing" className="lx-link">Sign up</a>
      </p>
    </div>
  </div>
);

const BackPage: React.FC<{ onOnePage: (event: React.MouseEvent<HTMLAnchorElement>) => void }> = ({ onOnePage }) => (
  <div className="flex h-full flex-col items-center justify-center text-center">
    <Orbit play={1} size={120} />
    <p className="lx-display mt-6 text-[1.8rem] leading-tight">
      Measure when we can. <span className="italic lx-gold-text">Label when we cannot.</span>
    </p>
    <ul className="mt-8 flex flex-wrap justify-center gap-x-6 gap-y-2">
      {WHITE_PAPER_PRODUCT_LINKS.map((link) => {
        const external = link.href.startsWith('http');
        return (
          <li key={link.href}>
            <a href={link.href} className="lx-link inline-flex min-h-11 items-center text-sm" {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
              {link.label}
              {external ? <span className="sr-only"> (opens in a new tab)</span> : null}
            </a>
          </li>
        );
      })}
    </ul>
    <p className="mt-4 flex flex-wrap justify-center gap-x-6 text-sm">
      <a href={WHITE_PAPER_PDF_PATH} className="lx-link inline-flex min-h-11 items-center">Download PDF</a>
      <a href={`${WHITE_PAPER_PATH}?view=page`} className="lx-link inline-flex min-h-11 items-center" onClick={onOnePage}>Read as one page</a>
    </p>
    <p className="mt-6 text-[12px] text-[var(--color-ink-2)]">LUMINARA DIGITAL PTY LTD. Not legal, financial, or investment advice.</p>
  </div>
);

interface ContentProps {
  page: BookPage;
  visible: boolean;
  isAuthenticated?: boolean;
  onFullAudit: (handoff?: AuditHandoff) => void;
  onOnePage: (event: React.MouseEvent<HTMLAnchorElement>) => void;
}

const PageContent = memo(function PageContent({ page, visible, isAuthenticated, onFullAudit, onOnePage }: ContentProps) {
  if (page.kind === 'cover') return <CoverPage visible={visible} />;
  if (page.kind === 'brief') return <BriefPage />;
  if (page.kind === 'opener') return <OpenerPage section={page.section} chapter={page.chapter} visible={visible} />;
  if (page.kind === 'body') return <BodyPage section={page.section} chapter={page.chapter} />;
  if (page.kind === 'check') return <CheckPage isAuthenticated={isAuthenticated} onFullAudit={onFullAudit} />;
  return <BackPage onOnePage={onOnePage} />;
});

/* ------------------------------------------------------------------- book */

function useWideScreen(): boolean {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)');
    const apply = () => setWide(media.matches);
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, []);
  return wide;
}

function anchorFromHash(pages: readonly BookPage[]): string | null {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash.replace(/^#/, '');
  if (!hash) return null;
  if (hash.startsWith('src-')) return 'sources';
  return pages.some((page) => page.id === hash) ? hash : null;
}

interface WhitePaperBookProps {
  isAuthenticated?: boolean;
  onFullAudit: (handoff?: AuditHandoff) => void;
  onOnePage: () => void;
  /** Tests pass a fixed layout; the browser follows the screen width. */
  layout?: 'spread' | 'single';
}

/** The white paper as a book: drag or swipe a page, or use the keys. Every chapter is real HTML in the page. */
const WhitePaperBook: React.FC<WhitePaperBookProps> = ({ isAuthenticated, onFullAudit, onOnePage, layout }) => {
  const pages = useMemo(() => bookPages(), []);
  const phone = useMemo(() => phoneOrder(pages), [pages]);
  const wideScreen = useWideScreen();
  const spread = layout ? layout === 'spread' : wideScreen;
  const [anchor, setAnchor] = useState<string>(() => anchorFromHash(pages) ?? 'cover');
  const [turn, setTurn] = useState<Turn | null>(null);
  const [tocOpen, setTocOpen] = useState(false);
  const bookRef = useRef<HTMLDivElement>(null);
  const turnRef = useRef<Turn | null>(null);
  const raf = useRef(0);
  const drag = useRef<{ id: number; x: number; y: number; t: number; dir: 1 | -1 | 0; width: number; touch: boolean } | null>(null);
  const pendingSource = useRef<string | null>(null);
  turnRef.current = turn;

  const viewCount = spread ? pages.length / 2 : phone.length;
  const viewOf = useCallback(
    (id: string) => {
      if (spread) return Math.floor(Math.max(0, pages.findIndex((page) => page.id === id)) / 2);
      const index = phone.findIndex((page) => page.id === id);
      if (index >= 0) return index;
      return 0;
    },
    [pages, phone, spread],
  );
  const anchorOf = useCallback((view: number) => (spread ? pages[view * 2 + 1].id : phone[view].id), [pages, phone, spread]);
  const at = viewOf(anchor);
  const placed = placements(spread ? pages : phone, spread, at, turn);

  const settle = useCallback((target: 0 | 1, easing: Easing, ms: number) => {
    cancelAnimationFrame(raf.current);
    const startTurn = turnRef.current;
    if (!startTurn) return;
    const from = startTurn.progress;
    const begin = performance.now();
    const duration = Math.max(160, ms * Math.abs(target - from));
    const tick = (now: number) => {
      const t = Math.min(1, (now - begin) / duration);
      const progress = from + (target - from) * easing(t);
      if (t < 1) {
        setTurn({ ...startTurn, progress });
        raf.current = requestAnimationFrame(tick);
        return;
      }
      setTurn(null);
      if (target === 1) setAnchor(anchorOf(startTurn.to));
    };
    raf.current = requestAnimationFrame(tick);
  }, [anchorOf]);

  const goTo = useCallback(
    (view: number) => {
      const current = turnRef.current;
      const base = current ? (current.progress > 0.5 ? current.to : current.from) : at;
      const next = Math.min(viewCount - 1, Math.max(0, view));
      if (next === base) return;
      cancelAnimationFrame(raf.current);
      if (prefersReducedMotionNow()) {
        setTurn(null);
        setAnchor(anchorOf(next));
        return;
      }
      const fresh: Turn = { dir: next > base ? 1 : -1, from: base, to: next, progress: 0 };
      turnRef.current = fresh;
      setTurn(fresh);
      settle(1, EASE_TURN, TURN_MS);
    },
    [anchorOf, at, settle, viewCount],
  );

  const goToPage = useCallback(
    (id: string) => {
      if (!spread) {
        const opener = phone.findIndex((page) => page.id === `${id}-opener`);
        if (opener >= 0) return goTo(opener);
      }
      goTo(viewOf(id));
    },
    [goTo, phone, spread, viewOf],
  );

  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  /* Keys turn pages unless the reader is typing. */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'Escape') setTocOpen(false);
      const next = bookIndexAfterKey(at, event.key, viewCount);
      if (next === at) return;
      event.preventDefault();
      goTo(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [at, goTo, viewCount]);

  /* Source links and chapter links in the address bar. */
  const followHash = () => {
    const hash = window.location.hash.replace(/^#/, '');
    if (hash.startsWith('src-')) {
      pendingSource.current = hash.slice(4);
      goToPage('sources');
      if (viewOf('sources') === at && !turnRef.current) revealSource();
      return;
    }
    if (pages.some((page) => page.id === hash)) goToPage(hash);
  };

  useEffect(() => {
    window.addEventListener('hashchange', followHash);
    return () => window.removeEventListener('hashchange', followHash);
  });

  /* In-book links turn pages instead of letting the browser jump the window to a hidden anchor. */
  const onLinkCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const link = (event.target as Element).closest?.('a[href^="#"]');
    const href = link?.getAttribute('href');
    if (!href || href === '#' || link?.closest('nav')) return;
    event.preventDefault();
    window.history.pushState({}, '', `${window.location.pathname}${window.location.search}${href}`);
    followHash();
  };

  const revealSource = () => {
    const id = pendingSource.current;
    if (!id) return;
    pendingSource.current = null;
    openSource(id);
    window.requestAnimationFrame(() => {
      const target = document.getElementById(`src-${id}`);
      const scroller = target?.closest<HTMLElement>('[data-scroll]');
      if (!target || !scroller) return;
      const offset = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTop += offset - scroller.clientHeight / 3;
    });
  };

  /* Keep the address bar on the chapter being read, without adding history entries. */
  const anchorPage = (spread ? pages[at * 2 + 1] : phone[at]) ?? pages[1];
  const chapterId = anchorPage.kind === 'opener' || anchorPage.kind === 'body' ? anchorPage.section.id : anchorPage.id;
  useEffect(() => {
    if (turn) return;
    if (pendingSource.current) {
      revealSource();
      return;
    }
    const url = new URL(window.location.href);
    if (url.hash.startsWith('#src-')) return;
    url.searchParams.delete('view');
    url.hash = chapterId === 'cover' ? '' : chapterId;
    const next = `${url.pathname}${url.search}${url.hash}`;
    if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== next) window.history.replaceState({}, '', next);
  });

  /* Drag a page corner (mouse) or swipe anywhere (touch) to turn. */
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (turnRef.current || event.button !== 0) return;
    const book = bookRef.current?.getBoundingClientRect();
    if (!book) return;
    const touch = event.pointerType !== 'mouse';
    const pageW = spread ? book.width / 2 : book.width;
    const fromLeft = event.clientX - book.left;
    const zone = 64;
    let dir: 1 | -1 | 0 = 0;
    if (!touch) {
      if (fromLeft > book.width - zone) dir = 1;
      else if (spread && fromLeft < zone) dir = -1;
      else if (!spread && fromLeft < zone) dir = -1;
      if (dir === 0) return;
      event.preventDefault();
    }
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, t: performance.now(), dir, width: pageW, touch };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    const dx = event.clientX - d.x;
    const dy = event.clientY - d.y;
    if (!turnRef.current) {
      if (d.touch) {
        if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.2) {
          if (Math.abs(dy) > 16) drag.current = null;
          return;
        }
        d.dir = dx < 0 ? 1 : -1;
      }
      const to = at + d.dir;
      if (d.dir === 0 || to < 0 || to >= viewCount) return;
      if (prefersReducedMotionNow()) return;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic or already-released pointers cannot be captured; the drag still works.
      }
      const fresh: Turn = { dir: d.dir as 1 | -1, from: at, to, progress: 0 };
      turnRef.current = fresh;
      setTurn(fresh);
    }
    const current = turnRef.current;
    if (!current) return;
    const travel = spread ? d.width * 2 : d.width;
    const progress = Math.min(0.98, Math.max(0, (current.dir === 1 ? -dx : dx) / travel));
    setTurn({ ...current, progress });
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.id !== event.pointerId) return;
    const current = turnRef.current;
    if (!current) {
      if (!d.touch && d.dir !== 0 && Math.abs(event.clientX - d.x) < 6) goTo(at + d.dir);
      if (d.touch && prefersReducedMotionNow()) goTo(bookIndexAfterSwipe(at, event.clientX - d.x, event.clientY - d.y, viewCount));
      return;
    }
    const elapsed = Math.max(1, performance.now() - d.t);
    const speed = Math.abs(event.clientX - d.x) / elapsed;
    settle(current.progress > 0.3 || speed > 0.6 ? 1 : 0, EASE_OUT, 700);
  };

  /* Move focus to the new page after a keyboard or toolbar turn, for screen readers. */
  const lastAt = useRef(at);
  useEffect(() => {
    if (lastAt.current === at) return;
    lastAt.current = at;
    const active = document.activeElement;
    if (active && bookRef.current?.parentElement?.contains(active) && active.tagName !== 'INPUT') {
      const main = bookRef.current.querySelector<HTMLElement>(`[data-page="${anchorPage.id}"]`);
      main?.focus({ preventScroll: true });
    }
  }, [anchorPage.id, at]);

  /* Stable handlers keep the memoised pages from re-rendering on every animation frame. */
  const handlers = useRef({ onOnePage, onFullAudit });
  handlers.current = { onOnePage, onFullAudit };
  const openOnePage = useCallback((event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    handlers.current.onOnePage();
  }, []);
  const fullAudit = useCallback((handoff?: AuditHandoff) => handlers.current.onFullAudit(handoff), []);

  const order = spread ? pages : phone;
  const pageNumber = (id: string) => pages.findIndex((page) => page.id === id) + 1;
  const chapterLabel = anchorPage.kind === 'opener' || anchorPage.kind === 'body' ? `Chapter ${anchorPage.chapter} of ${WHITE_PAPER_SECTIONS.length}: ${anchorPage.section.title}` : anchorPage.kind === 'cover' ? 'Cover' : 'Check a domain';
  const progressShare = viewCount > 1 ? at / (viewCount - 1) : 1;

  return (
    <div className="wp-book-wrap" data-layout={spread ? 'spread' : 'single'} onClickCapture={onLinkCapture}>
      <link rel="canonical" href={CANONICAL} />
      <nav aria-label="White paper sections" className="wp-toolbar relative z-30 mb-4 flex flex-wrap items-center gap-2">
        <button type="button" className="wp-tool" aria-expanded={tocOpen} aria-controls="wp-toc" onClick={() => setTocOpen((open) => !open)}>
          Contents
        </button>
        <div id="wp-toc" hidden={!tocOpen} className="wp-toc absolute left-0 top-full mt-2 max-h-[70vh] w-[min(26rem,calc(100vw-2.5rem))] overflow-y-auto rounded-2xl p-2">
          <ol>
            {WHITE_PAPER_SECTIONS.map((section, index) => (
              <li key={section.id}>
                <a
                  href={`#${section.id}`}
                  aria-current={chapterId === section.id ? 'true' : undefined}
                  className="wp-toc-item flex min-h-11 items-center gap-3 rounded-xl px-3 text-[14px]"
                  onClick={(event) => {
                    event.preventDefault();
                    setTocOpen(false);
                    goToPage(section.id);
                  }}
                >
                  <span className="w-6 shrink-0 text-[var(--gold-light)] tabular-nums">{String(index + 1).padStart(2, '0')}</span>
                  {section.title}
                </a>
              </li>
            ))}
            <li>
              <a href="#white-paper-check" className="wp-toc-item flex min-h-11 items-center gap-3 rounded-xl px-3 text-[14px]" onClick={(event) => { event.preventDefault(); setTocOpen(false); goToPage('white-paper-check'); }}>
                <span className="w-6 shrink-0" />
                Check a domain
              </a>
            </li>
          </ol>
        </div>
        <button type="button" className="wp-tool" onClick={() => goTo(at - 1)} disabled={at === 0} aria-label="Previous page">
          <span aria-hidden>←</span>
        </button>
        <button type="button" className="wp-tool" onClick={() => goTo(at + 1)} disabled={at === viewCount - 1} aria-label="Next page">
          <span aria-hidden>→</span>
        </button>
        <p aria-live="polite" className="order-last w-full truncate px-1 text-[13px] text-[var(--color-ink-2)] sm:order-none sm:w-auto sm:min-w-0 sm:flex-1 sm:px-2">
          {chapterLabel}
        </p>
        <a href={`${WHITE_PAPER_PATH}?view=page`} className="wp-tool" onClick={openOnePage}>
          <span className="sm:hidden">One page</span>
          <span className="hidden sm:inline">Read as one page</span>
        </a>
        <a href={WHITE_PAPER_PDF_PATH} className="wp-tool wp-tool-wide">
          PDF
        </a>
        <span aria-hidden className="wp-progress absolute -bottom-2 left-0 h-px w-full">
          <span className="block h-full" style={{ width: `${progressShare * 100}%` }} />
        </span>
      </nav>

      <div
        ref={bookRef}
        className="wp-book relative mx-auto select-none"
        data-turning={turn ? 'true' : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {spread ? <div aria-hidden className="wp-spine" /> : null}
        {order.map((page) => {
          const p = placed.get(page.id);
          const visible = Boolean(p);
          const style: React.CSSProperties | undefined = p
            ? {
                zIndex: p.z,
                transformOrigin: `${p.origin} center`,
                transform: p.rotate ? `rotateY(${p.rotate}deg)` : undefined,
                opacity: p.opacity,
              }
            : undefined;
          return (
            <section
              key={page.id}
              data-page={page.id}
              data-slot={p?.slot}
              data-kind={page.kind}
              id={page.kind === 'body' ? page.section.id : page.kind === 'check' ? 'white-paper-check' : page.id}
              aria-labelledby={page.kind === 'body' ? `${page.section.id}-heading` : page.kind === 'check' ? 'white-paper-check-heading' : undefined}
              aria-label={page.kind === 'opener' ? `Chapter ${page.chapter} opener` : page.kind === 'cover' ? 'Cover' : page.kind === 'brief' ? 'Short read' : page.kind === 'back' ? 'Back cover' : undefined}
              tabIndex={-1}
              hidden={!visible}
              inert={p && p.z > 1 ? true : undefined}
              className="wp-page"
              style={style}
            >
              <div className="wp-page-inner">
                <PageContent page={page} visible={visible} isAuthenticated={isAuthenticated} onFullAudit={fullAudit} onOnePage={openOnePage} />
              </div>
              <span aria-hidden className="wp-folio">{pageNumber(page.id)}</span>
              {p && p.shade > 0.01 ? <span aria-hidden className="wp-shade" style={{ opacity: p.shade }} /> : null}
              {p && !turn && (p.slot === 'R' || p.slot === 'S') && at < viewCount - 1 ? <span aria-hidden className="wp-corner wp-corner-next" /> : null}
              {p && !turn && (p.slot === 'L' || p.slot === 'S') && at > 0 ? <span aria-hidden className="wp-corner wp-corner-prev" /> : null}
            </section>
          );
        })}
      </div>
    </div>
  );
};

export default WhitePaperBook;
