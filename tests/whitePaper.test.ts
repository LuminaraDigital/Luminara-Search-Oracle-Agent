import { existsSync, readFileSync, statSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import WhitePaperPage from '../components/marketing/WhitePaperPage';
import WhitePaperBook, { bookIndexAfterKey, bookIndexAfterSwipe, bookPages, phoneOrder, placements } from '../components/marketing/WhitePaperBook';
import { countUp, EASE_OUT, interpolate } from '../components/marketing/motion/frame';
import { PAID_PLAN_PRICES } from '../components/paywall/planPrices';
import { PUBLIC_APP_VIEWS } from '../services/auth/useAppAuth';
import { canonicalHrefForPage, resolveCanonicalHref } from '../services/marketing/documentMeta';
import { MARKETING_SHELL_BY_PATH, marketingShellKey } from '../services/marketing/pageMeta';
import { WHITE_PAPER_DESCRIPTION, WHITE_PAPER_H1, WHITE_PAPER_PATH, WHITE_PAPER_SECTION_IDS, WHITE_PAPER_SHOTS } from '../services/marketing/whitePaper';
import { DECK_SIZE } from '../services/marketing/whitePaperDeck';
import { whitePaperDeckSlides, whitePaperPdfBytes } from '../services/marketing/whitePaperPdf';
import { PLAN_ENTITLEMENTS } from '../services/plans/planEntitlements';
import { uncitedDigitSpans, whitePaperCrawlerHtml } from '../services/marketing/whitePaperPublish';
import { chartTable } from '../services/marketing/whitePaperCharts';
import { WHITE_PAPER_SECTIONS } from '../services/marketing/whitePaperSections';
import { compareSourceIds, WHITE_PAPER_SOURCES } from '../services/marketing/whitePaperSources';
import { AppView } from '../types';
import { resolveAppView } from '../utils/marketingRoutes';
import { LLMS_TXT, SITEMAP_XML } from '../worker/crawlDocuments';
import { injectMarketingMeta, marketingDocumentForPath } from '../worker/marketingShell';

const COPY_FILES = [
  'services/marketing/whitePaper.ts',
  'services/marketing/whitePaperSections.ts',
  'services/marketing/whitePaperPublish.ts',
  'services/marketing/whitePaperSources.ts',
  'services/marketing/whitePaperPdf.ts',
  'components/marketing/WhitePaperPage.tsx',
  'components/marketing/whitePaperRender.tsx',
  'components/marketing/WhitePaperBook.tsx',
  'components/marketing/WhitePaperChart.tsx',
  'components/marketing/whitePaperCite.tsx',
  'services/marketing/whitePaperCharts.ts',
  'services/marketing/whitePaperDeck.ts',
];

describe('white paper', () => {
  it('routes /white-paper and lists it for crawlers', () => {
    expect(resolveAppView('/white-paper', '')).toBe(AppView.WHITE_PAPER);
    expect(resolveAppView('/whitepaper', '')).toBe(AppView.WHITE_PAPER);
    expect(PUBLIC_APP_VIEWS.has(AppView.WHITE_PAPER)).toBe(true);
    expect(marketingShellKey('/whitepaper')).toBe(WHITE_PAPER_PATH);
    expect(MARKETING_SHELL_BY_PATH[WHITE_PAPER_PATH].title).toBe('White paper | Luminara Suite');
    expect(SITEMAP_XML).toContain('https://www.luminarasuite.com/white-paper');
    expect(LLMS_TXT).toContain('https://www.luminarasuite.com/white-paper');
  });

  it('keeps every number inside a cited span', () => {
    expect(uncitedDigitSpans()).toEqual([]);
    expect(compareSourceIds('S19', 'S19b')).toBeLessThan(0);
    expect(compareSourceIds('S19b', 'S20')).toBeLessThan(0);
    expect(WHITE_PAPER_SHOTS['web-product.png'].illustrative).toBe(true);
    expect(WHITE_PAPER_SHOTS['web-product.png'].caption).toContain('Illustrative example, not a measurement');
    for (const [file, shot] of Object.entries(WHITE_PAPER_SHOTS)) {
      if (file !== 'web-product.png') expect(shot.illustrative, file).toBe(false);
    }
  });

  it('does not recommend a token or publish traction and security posture', () => {
    const blob = COPY_FILES.map((file) => readFileSync(file, 'utf8')).join('\n');
    expect(blob).not.toMatch(/[\u2013\u2014]/);
    expect(blob.toLowerCase()).not.toContain('firestore');
    expect(blob.toLowerCase()).not.toContain('app check');
    expect(blob.toLowerCase()).not.toContain('deny-all');
    expect(blob.toLowerCase()).not.toContain('deny all');
    expect(blob.toLowerCase()).not.toContain('install band');
    expect(blob.toLowerCase()).not.toMatch(/\bdownloads\b/);
    expect(blob.toLowerCase()).not.toMatch(/\brevenue\b/);
    expect(blob.toLowerCase()).not.toMatch(/\bvaluation\b/);
    expect(blob).toContain('does not recommend issuing a token');
    expect(blob.toLowerCase()).not.toMatch(/we recommend (issuing|a token)/);
    expect(blob).toContain('Traction: Unknown');
    expect(blob).toContain('Market size: Unknown');
    expect(blob).toContain(PAID_PLAN_PRICES.starter.audLabel);
    expect(blob).toContain(PAID_PLAN_PRICES.growth.audLabel);
    expect(blob).toContain(PAID_PLAN_PRICES.agency.audLabel);
    expect(blob).toContain(PAID_PLAN_PRICES.starter.starsLabel);
    expect(blob).toContain(PAID_PLAN_PRICES.agency.starsLabel);
  });

  it('renders the outline, source links, illustrative shot, and the domain check', () => {
    const html = renderToStaticMarkup(createElement(WhitePaperPage, { onFullAudit: () => {} }));
    for (const id of WHITE_PAPER_SECTION_IDS) {
      expect(html, id).toContain(`id="${id}"`);
    }
    expect(html).toContain('aria-label="White paper sections"');
    expect(html).toContain('Illustrative example, not a measurement');
    expect(html).toContain(WHITE_PAPER_SHOTS['web-product.png'].src);
    expect(html).toContain('srcSet=');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('What this means for your agency');
    expect(html).toContain('Skip to content');
    expect(html).toContain('lx-claim');
    expect(html).toContain('lx-wp-stack');
    expect(html).not.toContain('min-w-[40rem]');
    expect(html).toContain('href="/pricing"');
    expect(html).toContain('>Sign up<');
    expect(html).toContain('Download PDF');
    expect(html).toContain('Read as one page');
    expect(html).toContain('data-layout="spread"');
    expect(html).toContain('href="#src-S3"');
    expect(html).toContain('https://www.pewresearch.org/short-reads/2025/07/22/google-users-are-less-likely-to-click-on-links-when-an-ai-summary-appears-in-the-results/');
    expect(html).toContain('https://t.me/LuminaraSuiteBot/app');
    expect(html).toContain('https://t.me/LuminaraSuiteBot');
    expect(html).toContain('https://play.google.com/store/apps/details?id=com.luminarasuite.app');
    expect(html).toContain('id="white-paper-domain"');
    expect(html).toContain('does not recommend issuing a token');
    const shell = MARKETING_SHELL_BY_PATH[WHITE_PAPER_PATH].crawlerBody;
    expect(shell).toContain('does not recommend issuing a token');
    expect(shell).toContain(`<h1>${WHITE_PAPER_H1}</h1>`);
    expect(shell).toContain('href="/">Free check');
    expect(shell).toContain('href="/pricing">Sign up');
    expect(shell).not.toContain('GEO-bench');
    const crawler = marketingDocumentForPath('/white-paper')?.crawlerBody ?? '';
    expect(crawler).toBe(whitePaperCrawlerHtml());
    expect(crawler).toContain(`<h1>${WHITE_PAPER_H1}</h1>`);
    expect(html).toContain('methodology.</span>');
    expect(crawler).toContain('Illustrative example, not a measurement');
    expect(crawler).toContain('GEO-bench');
    for (const source of WHITE_PAPER_SOURCES) {
      expect(crawler, source.id).toContain(source.urls[0]);
    }
  });

  it('keeps measurement and the competitive map ahead of the appendix', () => {
    const html = renderToStaticMarkup(createElement(WhitePaperPage, { onFullAudit: () => {} }));
    const at = (id: string) => html.indexOf(`id="${id}"`);
    expect(at('executive-summary')).toBeLessThan(at('how-measurement-works'));
    expect(at('how-measurement-works')).toBeLessThan(at('competitive-map'));
    expect(at('competitive-map')).toBeLessThan(at('appendix'));
    expect(at('appendix')).toBeLessThan(at('stars-payout'));
    expect(at('stars-payout')).toBeLessThan(at('onchain-telegram-adjacency'));
    expect(at('onchain-telegram-adjacency')).toBeLessThan(at('architecture'));
    expect(at('architecture')).toBeLessThan(at('sources'));
    const shots = WHITE_PAPER_SECTIONS.flatMap((section) =>
      section.blocks.flatMap((block) => (block.kind === 'shots' ? [...block.files] : [])),
    );
    expect(new Set(shots).size).toBe(shots.length);
    expect(shots).toHaveLength(Object.keys(WHITE_PAPER_SHOTS).length);
    expect(readFileSync('services/marketing/whitePaperSections.ts', 'utf8')).toContain('horizon has nearly closed');
    expect(readFileSync('services/marketing/whitePaperSections.ts', 'utf8')).toContain('no measured outcome');
  });

  it('publishes TechArticle JSON-LD, the agency description, and a paper OG image', () => {
    const page = MARKETING_SHELL_BY_PATH[WHITE_PAPER_PATH];
    expect(page.description).toBe(WHITE_PAPER_DESCRIPTION);
    expect(page.description).toContain('independent real estate agencies');
    expect(page.description).toContain('Fact, Estimate, or Speculation');
    expect(page.description.length).toBeGreaterThanOrEqual(120);
    expect(page.description.length).toBeLessThanOrEqual(160);
    const json = JSON.stringify(page.jsonLd);
    expect(json).toContain('"@type":"TechArticle"');
    expect(json).toContain('"datePublished":"2026-11-02"');
    expect(json).toContain('"dateModified":"2026-11-30"');
    expect(json).toContain('LUMINARA DIGITAL PTY LTD');
    expect(json).toContain(WHITE_PAPER_SOURCES[0].urls[0]);
    expect(page.ogImage).toContain('/marketing/white-paper/og.');
    expect(existsSync(`public${page.ogImage?.replace('https://www.luminarasuite.com', '')}`)).toBe(true);
    const shell = readFileSync('index.html', 'utf8');
    const html = injectMarketingMeta(shell, page);
    expect(html).toContain(`property="og:image" content="${page.ogImage}"`);
    expect(html).toContain('property="og:type" content="article"');
    expect(html).toContain(`name="twitter:description" content="${page.description}"`);
    expect(html).toContain(`name="twitter:image" content="${page.ogImage}"`);
    expect(resolveCanonicalHref('/white-paper', AppView.WHITE_PAPER)).toBe(canonicalHrefForPage(page));
    expect(canonicalHrefForPage(page)).toBe('https://www.luminarasuite.com/white-paper');
    for (const shot of Object.values(WHITE_PAPER_SHOTS)) {
      const file = `public${shot.src}`;
      expect(existsSync(file), shot.src).toBe(true);
      expect(statSync(file).size, shot.src).toBeLessThan(80_000);
    }
  });

  it('exports the paper as a 16:9 deck plus a reading edition, built from the same data', async () => {
    const bytes = await whitePaperPdfBytes();
    const head = Buffer.from(bytes.subarray(0, 8)).toString('latin1');
    expect(head.startsWith('%PDF-')).toBe(true);
    // The committed file must be the build output, so a content change cannot ship a stale PDF.
    expect(Buffer.from(readFileSync('public/white-paper.pdf')).equals(Buffer.from(bytes))).toBe(true);
    expect(DECK_SIZE).toEqual({ width: 960, height: 540 });

    const slides = whitePaperDeckSlides();
    const deck = slides.filter((slide) => slide.id !== 'reading-edition');
    const reading = slides.find((slide) => slide.id === 'reading-edition');
    expect(deck.length).toBeGreaterThanOrEqual(20);
    expect(deck[0].id).toBe('cover');
    expect(deck[deck.length - 1].id).toBe('closing');
    const all = slides.flatMap((slide) => slide.texts).join('\n');
    expect(all).toContain('does not recommend issuing a token');
    expect(all).toContain('Traction: Unknown');
    expect(all).toContain('Market size: Unknown');
    expect(all).toContain('horizon has nearly closed');
    expect(reading?.texts.join('\n')).toContain('Chart. Google AI products, monthly users.');
    expect(reading?.texts.join('\n')).toContain('Jan to Apr 2026  |  68.01%');

    // Every chart in the paper gets its own slide, and every slide names its sources.
    const charts = WHITE_PAPER_SECTIONS.flatMap((section) => section.blocks.flatMap((block) => (block.kind === 'chart' ? [block.id] : [])));
    for (const id of charts) expect(deck.some((slide) => slide.id === `chart-${id}`), id).toBe(true);
    for (const slide of deck.filter((s) => s.id.startsWith('chart-'))) {
      expect(slide.texts.some((text) => text.startsWith('Sources: S')), slide.id).toBe(true);
    }

    // Prices come from the checkout catalogue, and plan limits from the entitlements.
    const pricing = deck.find((slide) => slide.id === 'pricing')?.texts.join('\n') ?? '';
    for (const plan of Object.values(PAID_PLAN_PRICES)) {
      expect(pricing).toContain(plan.audLabel);
      expect(pricing).toContain(plan.starsLabel);
    }
    expect(pricing).toContain(`${PLAN_ENTITLEMENTS.agency.domainLimit} monitored domains`);

    // Text extractors split letter-spaced capitals and garble non-ASCII glyphs, so the deck avoids both.
    expect(all).not.toMatch(/[^\x20-\x7e\n]/);
  });

  it('draws every chart from cited rows that crawlers and agents can read as a table', () => {
    const charts = WHITE_PAPER_SECTIONS.flatMap((section) => section.blocks.flatMap((block) => (block.kind === 'chart' ? [block] : [])));
    expect(charts.length).toBeGreaterThanOrEqual(10);
    expect(new Set(charts.map((chart) => chart.id)).size).toBe(charts.length);
    const ids = new Set<string>(WHITE_PAPER_SOURCES.map((source) => source.id));
    const crawler = whitePaperCrawlerHtml();
    for (const chart of charts) {
      for (const id of chart.cited.sources) expect(ids.has(id), `${chart.id} ${id}`).toBe(true);
      const table = chartTable(chart.spec);
      expect(table.rows.length, chart.id).toBeGreaterThan(0);
      for (const row of table.rows) expect(row).toHaveLength(table.columns.length);
      expect(crawler, chart.id).toContain(`id="chart-${chart.id}"`);
      if (chart.spec.form === 'bars') {
        for (const row of chart.spec.rows) expect(row.value, `${chart.id} ${row.label}`).toBeLessThanOrEqual(chart.spec.max);
      }
      if (chart.spec.form === 'paired') {
        for (const row of chart.spec.rows) expect(Math.max(row.before.value, row.after.value)).toBeLessThanOrEqual(chart.spec.max);
      }
      if (chart.spec.form === 'line') {
        for (const series of chart.spec.series) {
          for (const point of series.points) expect(point.value, `${chart.id} ${point.t}`).toBeLessThanOrEqual(chart.spec.max);
        }
      }
    }
    const find = (id: string) => {
      const chart = charts.find((item) => item.id === id);
      if (!chart) throw new Error(id);
      return chartTable(chart.spec);
    };
    expect(find('seer-ctr').rows[0]).toEqual(['Jan 2025', '3.19%', '2.75%']);
    expect(find('seer-ctr').rows[11]).toEqual(['Dec 2025', '1.31%', '3.16%']);
    expect(find('google-ai-users').rows.find((row) => row[0] === 'Jul 2025')).toEqual([
      'Jul 2025',
      '2B (secondary report)',
      'Not reported',
      'Not reported',
    ]);
    for (const source of WHITE_PAPER_SOURCES.filter((item) => Number(item.id.replace(/\D/g, '')) >= 48)) {
      expect(source.accessed, source.id).toBe('2026-11-30');
    }
    expect(crawler).toContain('Accessed 30 November 2026.');
    expect(crawler).toContain('Accessed 2 November 2026.');
  });

  it('lays the paper out as a book with real page turns', () => {
    const pages = bookPages();
    expect(pages).toHaveLength(WHITE_PAPER_SECTIONS.length * 2 + 4);
    expect(pages[1].kind).toBe('cover');
    expect(phoneOrder(pages)[0].kind).toBe('cover');
    for (let i = 2; i < pages.length - 2; i += 2) {
      expect(pages[i].kind, pages[i].id).toBe('opener');
      expect(pages[i + 1].kind, pages[i + 1].id).toBe('body');
    }

    const idle = placements(pages, true, 2, null);
    expect([...idle.keys()]).toEqual([pages[4].id, pages[5].id]);
    expect(idle.get(pages[4].id)?.slot).toBe('L');
    expect(idle.get(pages[5].id)?.slot).toBe('R');

    const forward = placements(pages, true, 2, { dir: 1, from: 2, to: 3, progress: 0.5 });
    expect(forward.size).toBe(4);
    expect(forward.get(pages[5].id)).toMatchObject({ slot: 'R', z: 3, rotate: -90, origin: 'left' });
    expect(forward.get(pages[6].id)).toMatchObject({ slot: 'L', z: 3, rotate: 90, origin: 'right' });
    expect(forward.get(pages[7].id)).toMatchObject({ slot: 'R', z: 1 });
    expect(forward.get(pages[4].id)).toMatchObject({ slot: 'L', z: 1 });
    expect(placements(pages, true, 2, { dir: 1, from: 2, to: 3, progress: 1 }).get(pages[6].id)?.rotate).toBe(0);

    const back = placements(pages, true, 3, { dir: -1, from: 3, to: 1, progress: 0.25 });
    expect(back.get(pages[6].id)).toMatchObject({ slot: 'L', z: 3, rotate: 45, origin: 'right' });
    expect(back.get(pages[3].id)).toMatchObject({ slot: 'R', z: 3, rotate: -135, origin: 'left' });
    expect(back.get(pages[2].id)).toMatchObject({ slot: 'L', z: 1 });

    const phone = phoneOrder(pages);
    const single = placements(phone, false, 4, { dir: 1, from: 4, to: 5, progress: 0.5 });
    expect(single.get(phone[4].id)).toMatchObject({ slot: 'S', z: 3, rotate: -90 });
    expect(single.get(phone[5].id)).toMatchObject({ slot: 'S', z: 1 });

    expect(bookIndexAfterKey(0, 'ArrowRight', 14)).toBe(1);
    expect(bookIndexAfterKey(0, 'ArrowLeft', 14)).toBe(0);
    expect(bookIndexAfterKey(4, 'Home', 14)).toBe(0);
    expect(bookIndexAfterKey(4, 'End', 14)).toBe(13);
    expect(bookIndexAfterKey(13, 'PageDown', 14)).toBe(13);
    expect(bookIndexAfterKey(5, 'ArrowDown', 14)).toBe(5);
    expect(bookIndexAfterSwipe(2, -80, 4, 14)).toBe(3);
    expect(bookIndexAfterSwipe(2, 80, 4, 14)).toBe(1);
    expect(bookIndexAfterSwipe(2, 10, 40, 14)).toBe(2);

    expect(interpolate(0.5, [0, 1], [0, 10])).toBe(5);
    expect(interpolate(2, [0, 1], [0, 10])).toBe(10);
    expect(EASE_OUT(0)).toBe(0);
    expect(EASE_OUT(1)).toBe(1);
    expect(EASE_OUT(0.5)).toBeGreaterThan(0.8);
    expect(countUp('12.7M', 0.5)).toBe('6.4M');
    expect(countUp('A$79', 1)).toBe('A$79');
    expect(countUp('60.45%', 0)).toBe('0.00%');

    const phoneHtml = renderToStaticMarkup(createElement(WhitePaperBook, { onFullAudit: () => {}, onOnePage: () => {}, layout: 'single' }));
    expect(phoneHtml).toContain('data-layout="single"');
    expect(phoneHtml).toContain('rel="canonical" href="https://www.luminarasuite.com/white-paper"');
    expect(phoneHtml).toContain('aria-live="polite"');
    expect(phoneHtml).toContain('id="evidence"');
    expect(phoneHtml).toContain('id="chart-seer-ctr"');
    expect(readFileSync('components/marketing/whitePaper.css', 'utf8')).toContain('prefers-reduced-motion');
    expect(readFileSync('package.json', 'utf8')).not.toMatch(/remotion/i);
  });
});
