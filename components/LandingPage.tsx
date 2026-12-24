/* Luminara landing: one cinematic space story, one call to action.
 * 1. Hero over a sunrise horizon, with the live domain check
 * 2. Statement: AI gives one answer (the globe pulls back to the full planet)
 * 3. How it works: four chapters beside the globe (crawl, engines, evidence, fix)
 * 4. What you get: an illustrative report
 * 5. Evidence labels: Measured, Estimated, Not measured
 * 6. Jobs an agency would otherwise do by hand
 * 7. Kim W. Fulwood, who visits agencies
 * 8. Where to use it: web, Telegram Mini App, Google Play
 * 9. Why Luminara: three value props
 * 10. Use Suite from your AI (free MCP)
 * 11. FAQ (1:1 with FAQPage JSON-LD)
 * 12. Trust strip, then the closing call to action and the footer
 */
import { dismissFirstPaint } from '../services/marketing/releaseFirstPaint';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import './marketing/space.css';
import { MarketingNav } from './MarketingNav';
import { MarketingFooter } from './marketing/MarketingFooter';
import { MarketingCompareTable } from './marketing/MarketingCompareTable';
import { MarketingFaq } from './marketing/MarketingFaq';
import { TrustStrip } from './marketing/TrustStrip';
import { PlatformHeroLinks, PlatformSurfaces } from './marketing/PlatformSurfaces';
import { SpaceStage } from './marketing/SpaceStage';
import { CursorTrail } from './marketing/CursorTrail';
import { DomainCheck } from './marketing/DomainCheck';
import { EvidenceGlyph } from './marketing/EvidenceGlyph';
import { useMarketingChrome } from './marketing/marketingChrome';
import { prefersReducedMotion } from './marketing/deviceCapability';
import {
  ENGINES,
  EVIDENCE_LEGEND,
  GLOBE_NOTICE,
  STORY_CHAPTERS,
  type EvidenceState,
} from './marketing/earth/globeStory';
import type { AuditHandoff } from '../services/activation/auditHandoff';
import { heroNote, reportNote } from '../services/audit/hostedScoutRail';
import { productTelemetry } from '../services/analytics/productTelemetry';
import { LIVE_ANSWER_CHECKS } from '../services/marketing/engineCoverage';
import { claimHeroExposure, HERO_EXPOSURE_STORAGE_KEY } from '../services/marketing/heroExperiment';
import { heroExperimentOn, heroVariantInBrowser } from '../services/marketing/heroExperimentClient';
import { homeHeroForVariant } from '../services/marketing/marketingHeroCopy';
import {
  MCP_BODY,
  MCP_DOCS_PATH,
  MCP_HEADING,
  PRACTITIONER,
  PROOF_BODY,
  PROOF_HEADING,
  STACK_HEADING,
  STACK_INTRO,
  STACK_ROWS,
} from '../services/marketing/marketingPositioning';
import { checkHostFromPath } from '../services/marketing/homepageSnippet';

interface LandingPageProps {
  onNavigateAudit: (handoff?: AuditHandoff) => void;
  onNavigatePricing: () => void;
  onNavigateMethodology: () => void;
  onNavigateSampleReport: () => void;
  isAuthenticated?: boolean;
  onSignUpClick: (handoff?: AuditHandoff) => void;
}

const MCP_COMMAND =
  'claude mcp add --transport http luminara https://www.luminarasuite.com/api/mcp --header "Authorization: Bearer lm_live_YOUR_KEY"';

import { CREW } from '../services/chat/crew';

function CrewPreview() {
  const [selected, setSelected] = useState(0);
  const bot = CREW[selected];
  return (
    <aside className="lx-crew" aria-label="Meet the Luminara crew">
      <img className="lx-crew-portrait" src={`/crew/${bot.id}.webp`} alt="" width="440" height="440" fetchPriority="high" />
      <div className="lx-crew-picker">
        <div className="lx-crew-options">
          {CREW.map(({ id, name }, index) => (
            <button type="button" key={id} onClick={() => setSelected(index)} aria-pressed={selected === index}>
              <img src={`/crew/${id}.webp`} width="44" height="44" alt="" />
              {name}
            </button>
          ))}
        </div>
        <p aria-live="polite" aria-atomic="true"><span className="sr-only">{bot.name}. </span>{bot.task}</p>
      </div>
    </aside>
  );
}

const PAGE_LEAKS = [
  {
    step: 'Leak 01',
    title: 'Slogan-first suburb pages',
    body: 'Most agency pages open with a vague tagline instead of a direct 50-word answer to "who sells homes in [suburb]", leaving AI assistants nothing concrete to quote.',
  },
  {
    step: 'Leak 02',
    title: 'Hidden reviews and sales proof',
    body: 'Google reviews, suburb sales facts, and agent credentials sit buried in sliders or unlinked PDFs where crawlers and sellers cannot verify them quickly.',
  },
  {
    step: 'Leak 03',
    title: 'Buried appraisal and callback paths',
    body: 'Even when a vendor lands on your page, generic contact forms and slow follow-up lose the appraisal request before an agent ever speaks to them.',
  },
] as const;

const VALUE_PROPS = [
  {
    title: 'Honest by design',
    body: 'Every result says how it was measured. When something was not measured, the report says so instead of guessing.',
  },
  {
    title: 'One fix that wins the enquiry',
    body: 'One prioritized change at a time, with direct answer copy, review funnel packs, and schema ready to paste. Not a 40-page backlog of warnings.',
  },
  {
    title: 'From AI answer to booked appraisal',
    body: 'Fix the page leak, qualify incoming vendor and buyer leads in the Enquiry Desk, and pull tasks into Cursor, Claude, Windows, or Telegram.',
  },
] as const;

/** Illustrative report rows. Not a customer and not a measurement. Labeled on the page. */
const EXAMPLE_REPORT_ROWS: ReadonlyArray<{ label: string; state: EvidenceState; note: string }> = [
  { label: 'Crawl access', state: 'Measured', note: 'Example: robots.txt and llms.txt found.' },
  { label: 'Web search', state: 'Not measured', note: 'Example: not measured in this illustration.' },
  { label: 'AI answers', state: 'Not measured', note: 'Example: not measured in this illustration.' },
];

const LandingPage: React.FC<LandingPageProps> = ({
  onNavigateAudit,
  onNavigatePricing,
  onNavigateMethodology,
  onNavigateSampleReport,
  isAuthenticated,
  onSignUpClick,
}) => {
  const chrome = useMarketingChrome();
  // The centered server hero cannot remain over the interactive crew grid.
  useLayoutEffect(dismissFirstPaint, []);
  // A /check/<host> link opens the landing with the check already running on that host.
  const [sharedCheckHost] = useState(() =>
    typeof window === 'undefined' ? undefined : checkHostFromPath(window.location.pathname) ?? undefined,
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const anchorsRef = useRef<Array<HTMLElement | null>>([]);
  const [chapter, setChapter] = useState(-1);
  const [copied, setCopied] = useState(false);
  const [heroVariant] = useState(() => heroVariantInBrowser());
  const hero = homeHeroForVariant(heroVariant);

  useEffect(() => {
    let seen: string | null = null;
    try {
      seen = localStorage.getItem(HERO_EXPOSURE_STORAGE_KEY);
    } catch {
      seen = null;
    }
    const variant = claimHeroExposure({ experimentOn: heroExperimentOn(), variant: heroVariant, seen });
    if (!variant) return;
    try {
      localStorage.setItem(HERO_EXPOSURE_STORAGE_KEY, variant);
    } catch {
      // A blocked store can record this exposure again on the next load.
    }
    productTelemetry.track('hero_exposed', { variant });
    void productTelemetry.flushToServer();
  }, [heroVariant]);

  // Stable callback refs (hero, statement, one per chapter) so anchors never detach on re-render.
  const anchorRefs = useMemo(
    () =>
      Array.from({ length: 2 + STORY_CHAPTERS.length }, (_, i) => (el: HTMLElement | null) => {
        anchorsRef.current[i] = el;
      }),
    [],
  );

  const fullAudit = (handoff?: AuditHandoff) => {
    if (isAuthenticated) onNavigateAudit(handoff);
    else onSignUpClick(handoff);
  };

  const focusHeroInput = () => {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    window.setTimeout(() => {
      (document.getElementById('hero-domain') as HTMLInputElement | null)?.focus({ preventScroll: true });
    }, 500);
  };

  const copyMcp = () => {
    if (!navigator.clipboard) return;
    navigator.clipboard
      .writeText(MCP_COMMAND)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => setCopied(false));
  };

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
      className="lx-root relative min-h-[100dvh] overflow-x-clip font-sans antialiased selection:bg-gold selection:text-black"
    >
      <CursorTrail />
      <MarketingNav
        brandLabel="Luminara Suite"
        onBrandClick={() => window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })}
        links={chrome.links}
        secondaryCta={chrome.secondaryCta}
        primaryCta={chrome.primaryCta}
        onSignOut={chrome.onSignOut}
      />

      <main id="main" tabIndex={-1} className="outline-none">
      {/* Story sequence: the sticky globe stage sits behind hero, statement and chapters. */}
      <div className="relative">
        <SpaceStage anchors={anchorsRef} onChapterChange={setChapter} />

        <section
          ref={anchorRefs[0]}
          aria-labelledby="hero-heading"
          className="lx-crew-hero relative z-10"
        >
          <div className="lx-crew-grid">
            <div className="lx-crew-copy">
            <p className="lx-eyebrow lx-enter-rise lx-d1 lx-fp-text">{hero.eyebrow}</p>
            <h1 id="hero-heading" className="lx-display lx-h1 mt-6 max-w-5xl lx-fp-text">
              <span className="lx-enter-mask">
                <span className="lx-enter-line lx-d2">{hero.titleLead}</span>
              </span>{' '}
              <span className="lx-enter-mask">
                <span className="lx-enter-line lx-d3 italic lx-gold-text pr-[0.08em]">{hero.titleEm}</span>
              </span>
            </h1>
            <span aria-hidden className="lx-rule lx-enter-draw lx-d4 mt-8 lx-fp-text" />
            <p className="lx-lede lx-enter-rise lx-d4 mt-7 max-w-2xl lx-fp-text">
              {hero.lede}
            </p>
            <div className="lx-enter-rise lx-d5 mt-9 w-full">
              <DomainCheck
                inputId="hero-domain"
                isAuthenticated={isAuthenticated}
                onFullAudit={fullAudit}
                autoRunHost={sharedCheckHost}
              />
            </div>
            {/* As wide as the field above, so it wraps clear of the planet's bright edge. */}
            <p className="lx-enter-rise lx-d6 mx-auto mt-5 max-w-2xl text-sm text-[var(--color-ink-2)] [text-shadow:0_1px_10px_rgb(0_0_0/0.9)]">
              {heroNote(Boolean(isAuthenticated))}{' '}
              <button type="button" onClick={onNavigateSampleReport} className="lx-link">
                See a sample report
              </button>
            </p>
            <PlatformHeroLinks className="lx-enter-rise lx-d6 mt-5" />
            </div>
          <CrewPreview />
          </div>

          <a
            href="#how-it-works"
            aria-label="Scroll to how it works"
            className="lx-enter-rise lx-d6 absolute bottom-[5svh] left-1/2 -translate-x-1/2 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--gold-light)]"
          >
            <span className="lx-scroll-cue flex h-14 w-14 items-center justify-center rounded-full border border-[var(--color-rule)] bg-black/55 backdrop-blur-md">
              <svg viewBox="0 0 16 20" width="14" height="18" fill="none" aria-hidden="true">
                <path d="M8 1v17M1.5 11.5 8 18l6.5-6.5" stroke="currentColor" strokeWidth="1.6" className="text-[var(--gold-light)]" />
              </svg>
            </span>
          </a>
        </section>

        <section
          ref={anchorRefs[1]}
          aria-labelledby="shift-heading"
          className="relative z-10 flex items-center justify-center px-5 py-16 text-center sm:px-8 sm:py-20"
        >
          <div className="relative max-w-4xl" data-reveal>
            <div
              aria-hidden
              className="absolute -inset-x-16 -inset-y-20 -z-10 bg-[radial-gradient(ellipse_at_center,rgb(0_0_0/0.78)_0%,rgb(0_0_0/0.45)_45%,transparent_72%)]"
            />
            <p className="lx-eyebrow">The shift</p>
            <h2 id="shift-heading" className="lx-display lx-h2 mt-6">
              Search gave buyers ten links.{' '}
              <span className="block italic lx-gold-text">AI gives them one answer.</span>
            </h2>
            <p className="lx-lede mx-auto mt-8 max-w-2xl">
              When a vendor asks an AI assistant who to list with in their suburb, there is no second page. The answer names your agency, or it names a rival and they get the appraisal call. Luminara checks your site and live web search, spots the page leaks costing you enquiries, and gives you one fix to ship.
            </p>
          </div>
        </section>

        <section id="how-it-works" aria-labelledby="how-heading" className="relative z-10 pb-[10svh]">
          {STORY_CHAPTERS.map((c, i) => (
            <div
              key={c.id}
              ref={anchorRefs[2 + i]}
              className="flex items-center px-5 py-12 sm:px-8 lg:px-0 lg:py-16"
            >
              <article
                className="lx-chapter w-full max-w-xl rounded-3xl bg-black/75 p-6 lg:ml-[6vw] lg:max-w-[min(34rem,40vw)] lg:bg-transparent lg:p-0 xl:ml-[8vw]"
                data-active={chapter === -1 || chapter === i ? 'true' : 'false'}
              >
                {i === 0 && (
                  <h2 id="how-heading" className="lx-eyebrow mb-8">
                    How it works
                  </h2>
                )}
                <p className="flex items-center gap-4 text-[var(--gold-light)]">
                  <span className="font-serif text-3xl leading-none">{c.step}</span>
                  <span aria-hidden className="h-px w-10 bg-gold/60" />
                  <span className="text-[11px] uppercase tracking-[0.26em]">{c.stage}</span>
                </p>
                <h3 className="lx-display lx-h3 mt-6">{c.title}</h3>
                <p className="lx-lede mt-5">{c.body}</p>

                {c.id === 'ask' && (
                  <ul className="m-0 mt-7 flex list-none flex-wrap gap-2 p-0">
                    {ENGINES.map((name) => (
                      <li
                        key={name}
                        className="rounded-full border border-[var(--color-rule)] bg-black/40 px-3.5 py-1.5 text-sm text-[var(--color-ink)]"
                      >
                        {name}
                      </li>
                    ))}
                  </ul>
                )}

                {c.id === 'prove' && (
                  <>
                  <ul className="m-0 mt-7 list-none space-y-3 p-0">
                    {EVIDENCE_LEGEND.map((row) => (
                      <li key={row.state} className="flex items-baseline gap-3">
                        <span className="inline-flex translate-y-[1px]">
                          <EvidenceGlyph state={row.state} />
                        </span>
                        <p className="text-[15px] leading-snug text-[var(--color-ink-2)]">
                          <span className="font-medium text-[var(--color-ink)]">{row.state}.</span> {row.meaning}
                        </p>
                      </li>
                    ))}
                  </ul>
                  <button type="button" onClick={onNavigateMethodology} className="lx-link mt-6 text-sm">
                    How we measure
                  </button>
                  </>
                )}

                {i === 0 && <p className="mt-6 text-xs text-[var(--color-ink-2)]">{GLOBE_NOTICE}</p>}
              </article>
            </div>
          ))}
        </section>
      </div>

      <section
        id="report"
        aria-labelledby="report-heading"
        className="relative z-10 overflow-hidden border-t lx-hairline px-5 py-16 sm:px-8 sm:py-20"
      >
        <div
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-0 h-[36rem] w-[min(1100px,140vw)] -translate-x-1/2 bg-[radial-gradient(ellipse_at_top,color-mix(in_srgb,var(--gold)_16%,transparent),transparent_65%)]"
        />
        <div className="relative mx-auto grid max-w-6xl items-center gap-14 lg:grid-cols-12">
          <div className="lg:col-span-5" data-reveal>
            <p className="lx-eyebrow">What you get</p>
            <h2 id="report-heading" className="lx-display lx-h2 mt-6">
              <span className="block">One verdict.</span>{' '}
              <span className="block">One fix.</span>{' '}
              <span className="block italic lx-gold-text">Ready to ship.</span>
            </h2>
            <p className="lx-lede mt-7">
              {reportNote(Boolean(isAuthenticated))}
            </p>
            <div className="mt-9 flex flex-wrap items-center gap-6">
              <button type="button" onClick={focusHeroInput} className="lx-btn lx-btn-gold">
                Check my site free
              </button>
              <button type="button" onClick={onNavigateSampleReport} className="lx-link text-sm">
                Open the sample report
              </button>
            </div>
          </div>

          <figure className="lx-glass m-0 rounded-3xl p-6 sm:p-8 lg:col-span-7" data-reveal>
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs uppercase tracking-[0.22em] text-[var(--color-ink-2)]">Illustrative example, not a real agency</p>
                <p className="mt-2 font-serif text-2xl text-[var(--color-ink)] sm:text-3xl">An independent agency</p>
              </div>
            </div>

            <ul className="m-0 mt-6 list-none divide-y divide-[var(--color-rule)] border-y border-[var(--color-rule)] p-0">
              {EXAMPLE_REPORT_ROWS.map((row) => (
                <li key={row.label} className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,7.5rem)_1fr] items-center gap-3 py-3 max-sm:grid-cols-2">
                  <span className="text-sm text-[var(--color-ink)]">{row.label}</span>
                  <span className="flex items-center gap-2 text-[13px] text-[var(--gold-light)]">
                    <EvidenceGlyph state={row.state} />
                    {row.state}
                  </span>
                  <span className="text-[13px] leading-snug text-[var(--color-ink-2)] max-sm:col-span-2">{row.note}</span>
                </li>
              ))}
            </ul>

            <p className="mt-6 text-[15px] leading-relaxed text-[var(--color-ink-2)]">
              <span className="text-[var(--color-ink)]">Verdict. </span>
              Example: the suburb page opens with a slogan, so an answer engine has no direct sentence to quote for &apos;best real estate agent in [suburb]&apos;.
            </p>

            <div className="mt-6 rounded-2xl border border-gold/45 bg-gold/10 p-5">
              <p className="text-[11px] uppercase tracking-[0.26em] text-[var(--gold-light)]">Your next fix</p>
              <p className="mt-2 font-serif text-xl leading-snug text-[var(--color-ink)] sm:text-2xl">
                {"Add a 50-word direct answer to 'Who sells homes in [suburb]?' on your suburb page, with FAQ schema for your top three vendor questions."}
              </p>
              <p className="mt-3 text-xs text-[var(--color-ink-2)]">Copy and schema included, ready to paste.</p>
            </div>
            <figcaption className="mt-5 text-xs text-[var(--color-ink-2)]">
              Illustrative example, not a real agency. These rows show the report shape. They are not a measurement.
            </figcaption>
          </figure>
        </div>
      </section>

      <section
        id="evidence"
        aria-labelledby="evidence-heading"
        className="relative z-10 border-t lx-hairline px-5 py-16 sm:px-8 sm:py-20"
      >
        <div className="mx-auto max-w-3xl" data-reveal>
          <p className="lx-eyebrow">How a result is labeled</p>
          <h2 id="evidence-heading" className="lx-display lx-h2 mt-6">
            {PROOF_HEADING}
          </h2>
          <p className="lx-lede mt-7">{PROOF_BODY}</p>
          <ul className="m-0 mt-8 list-none space-y-3 p-0">
            {EVIDENCE_LEGEND.map((row) => (
              <li key={row.state} className="flex items-baseline gap-3">
                <span className="inline-flex translate-y-[1px]">
                  <EvidenceGlyph state={row.state} />
                </span>
                <p className="text-[15px] leading-snug text-[var(--color-ink-2)]">
                  <span className="font-medium text-[var(--color-ink)]">{row.state}.</span> {row.meaning}
                </p>
              </li>
            ))}
          </ul>
          <p className="mt-8 leading-relaxed text-[var(--color-ink-2)]">{LIVE_ANSWER_CHECKS}</p>
          <button type="button" onClick={onNavigateMethodology} className="lx-link mt-6 text-sm">
            How we measure
          </button>
        </div>
      </section>

      <section
        id="stack"
        aria-labelledby="stack-heading"
        className="relative z-10 border-t lx-hairline px-5 py-16 sm:px-8 sm:py-20"
      >
        <div className="mx-auto max-w-6xl">
          <div className="max-w-3xl" data-reveal>
            <p className="lx-eyebrow">One plan</p>
            <h2 id="stack-heading" className="lx-display lx-h2 mt-6">
              {STACK_HEADING}
            </h2>
            <p className="lx-lede mt-7">{STACK_INTRO}</p>
          </div>
          <MarketingCompareTable themLabel="By hand" usLabel="One Suite plan" labelHeading="Job" rows={STACK_ROWS} />
        </div>
      </section>

      <section
        id="practitioners"
        aria-labelledby="practitioners-heading"
        className="relative z-10 border-t lx-hairline px-5 py-16 sm:px-8 sm:py-20"
      >
        <div className="mx-auto max-w-3xl" data-reveal>
          <p className="lx-eyebrow">{PRACTITIONER.eyebrow}</p>
          <h2 id="practitioners-heading" className="lx-display lx-h2 mt-6">
            {PRACTITIONER.heading}
          </h2>
          <p className="mt-8 font-serif text-3xl text-[var(--color-ink)]">{PRACTITIONER.name}</p>
          <p className="mt-2 text-sm text-[var(--gold-light)]">{PRACTITIONER.role}</p>
          <p className="lx-lede mt-6">{PRACTITIONER.body}</p>
        </div>
      </section>

      <PlatformSurfaces onCheckSite={focusHeroInput} />

      <section
        id="why"
        aria-labelledby="why-heading"
        className="relative z-10 border-t lx-hairline px-5 py-16 sm:px-8 sm:py-20"
      >
        <div className="mx-auto max-w-6xl">
          <div className="max-w-3xl" data-reveal>
            <p className="lx-eyebrow">Where agencies lose the call</p>
            <h2 className="lx-display lx-h3 mt-5">
              Three page leaks that send <span className="italic lx-gold-text">vendors to a rival.</span>
            </h2>
            <p className="mt-4 max-w-2xl leading-relaxed text-[var(--color-ink-2)]">
              Owners do not need another 40-page technical PDF. They need to know why AI skipped their suburb page and why visitors leave without booking an appraisal.
            </p>
          </div>

          <div className="mt-12 grid gap-6 md:grid-cols-3">
            {PAGE_LEAKS.map((leak, i) => (
              <div
                key={leak.step}
                className="lx-glass rounded-2xl p-6"
                data-reveal
                style={{ transitionDelay: `${i * 80}ms` }}
              >
                <p className="text-[11px] font-mono uppercase tracking-[0.24em] text-[var(--gold-light)]">{leak.step}</p>
                <h3 className="mt-3 text-lg font-medium text-[var(--color-ink)]">{leak.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-[var(--color-ink-2)]">{leak.body}</p>
              </div>
            ))}
          </div>

          <div className="mt-20 max-w-3xl" data-reveal>
            <p className="lx-eyebrow">Why Luminara</p>
            <h2 id="why-heading" className="lx-display lx-h2 mt-6">
              Built to be trusted, <span className="italic lx-gold-text">not to impress.</span>
            </h2>
          </div>

          <div className="mt-16 grid gap-12 md:grid-cols-3 md:gap-10">
            {VALUE_PROPS.map((v, i) => (
              <div key={v.title} data-reveal style={{ transitionDelay: `${i * 90}ms` }}>
                <span className="font-serif text-5xl leading-none lx-gold-text">{`0${i + 1}`}</span>
                <div aria-hidden className="mt-6 h-px w-full bg-gradient-to-r from-gold/60 to-transparent" />
                <h3 className="mt-6 text-xl font-medium text-[var(--color-ink)]">{v.title}</h3>
                <p className="mt-3 leading-relaxed text-[var(--color-ink-2)]">{v.body}</p>
              </div>
            ))}
          </div>

          <p className="mx-auto mt-14 max-w-2xl text-center leading-relaxed text-[var(--color-ink-2)]" data-reveal>
            For owners who want a straight answer, marketers who need the exact page to fix, and agencies who
            share proof with clients.{' '}
            <button type="button" onClick={onNavigatePricing} className="lx-link">
              See plans
            </button>
          </p>
        </div>
      </section>

      <section
        id="use-from-ai"
        aria-labelledby="mcp-heading"
        className="relative z-10 border-t lx-hairline px-5 py-16 sm:px-8 sm:py-20"
      >
        <div className="mx-auto max-w-6xl">
          <div className="max-w-3xl" data-reveal>
            <p className="lx-eyebrow">For your own assistant</p>
            <h2 id="mcp-heading" className="lx-display lx-h2 mt-6">
              {MCP_HEADING}
            </h2>
            <p className="lx-lede mt-7">
              {MCP_BODY}{' '}
              <a href={MCP_DOCS_PATH} className="lx-link">
                Setup guide
              </a>
            </p>
          </div>
          <div
            className="mt-10 flex min-w-0 w-full max-w-3xl items-center gap-2 rounded-2xl border border-[var(--color-rule)] bg-black/50 py-1.5 pl-4 pr-1.5"
            data-reveal
          >
            <code tabIndex={0} className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded font-mono text-xs text-[var(--color-ink)] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gold-light)]">{MCP_COMMAND}</code>
            <button type="button" onClick={copyMcp} className="lx-btn lx-btn-ghost !min-h-8 shrink-0 !px-3.5 !py-1.5 text-xs">
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      </section>

      <MarketingFaq className="relative z-10" />
      </main>

      {/* clip, not hidden: see MarketingPageShell. A hidden box can be scrolled sideways. */}
      <div className="relative overflow-clip border-t lx-hairline">
        <div aria-hidden className="lx-stars absolute inset-0 opacity-80" />
        <div aria-hidden className="lx-horizon top-[34rem] sm:top-[33rem]" />
        <section aria-labelledby="closing-heading" className="relative z-10 px-5 pb-16 pt-28 text-center sm:px-8 sm:pt-36">
          <div data-reveal>
            <p className="lx-eyebrow">Start free</p>
            <h2 id="closing-heading" className="lx-display lx-h2 mx-auto mt-6 max-w-4xl">
              See what AI says <span className="italic lx-gold-text">about you.</span>
            </h2>
            <p className="lx-lede mx-auto mt-6 max-w-xl">
              {isAuthenticated
                ? 'Run the free check now for your first fix. Then run the full audit, with every engine row labeled by how it was measured.'
                : 'Run the free check now for your first fix. Create a free account to run the full audit, with every engine row labeled by how it was measured.'}
            </p>
          </div>
          <TrustStrip className="mx-auto mt-12 max-w-4xl" />
          <div className="mt-10">
            <DomainCheck inputId="closing-domain" isAuthenticated={isAuthenticated} onFullAudit={fullAudit} />
          </div>
        </section>
        <div className="relative z-10 pt-40 sm:pt-48">
          <MarketingFooter divider={false} />
        </div>
      </div>
    </div>
  );
};

export default LandingPage;
