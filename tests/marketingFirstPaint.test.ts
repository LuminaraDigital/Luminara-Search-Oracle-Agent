import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindFirstPaintDismissal, dismissFirstPaint } from '../services/marketing/releaseFirstPaint';
import { MARKETING_SHELL_BY_PATH } from '../services/marketing/pageMeta';
import { HOME_HERO, METHODOLOGY_HERO, PRICING_HERO } from '../services/marketing/marketingHeroCopy';
import { applyMarketingDocument, deferRenderBlockingCss } from '../worker/marketingShell';

const SHELL = `<!DOCTYPE html><html lang="en"><head>
  <title>Old</title>
  <meta name="description" content="old">
  <link rel="stylesheet" crossorigin href="/assets/index-abc.css">
</head><body>
  <div id="boot-splash"><img src="/boot-mark.webp" alt=""></div>
  <div id="root"></div>
</body></html>`;

describe('marketing first paint', () => {
  it('paints the pricing lede before JS and stops the splash and the CSS from blocking', () => {
    const out = applyMarketingDocument(SHELL, MARKETING_SHELL_BY_PATH['/pricing']);
    expect(out).toContain('class="lx-fp-live lx-skip-splash"');
    expect(out).toContain('id="lx-first-paint"');
    expect(out).toContain(`<p class="lx-lede">${PRICING_HERO.lede}</p>`);
    expect(out).not.toContain('boot-mark.webp');
    expect(out).toContain('rel="preload" as="style" href="/assets/index-abc.css" data-defer-css crossorigin');
    expect(out).toContain('<noscript><link rel="stylesheet" href="/assets/index-abc.css" crossorigin></noscript>');
    expect(out).toContain('luminara-crawler-body');
  });

  it('paints the methodology lede before JS', () => {
    const out = applyMarketingDocument(SHELL, MARKETING_SHELL_BY_PATH['/methodology']);
    expect(out).toContain('id="lx-first-paint"');
    expect(out).toContain('data-path="/methodology"');
    expect(out).toContain(METHODOLOGY_HERO.titleLead);
    expect(out).toContain(METHODOLOGY_HERO.lede);
  });

  it('paints the home hero and leaves other marketing pages on the splash', () => {
    const home = applyMarketingDocument(SHELL, MARKETING_SHELL_BY_PATH['/']);
    expect(home).toContain(HOME_HERO.titleLead);
    expect(home).toContain(HOME_HERO.titleEm);
    expect(home).toContain('data-path="/"');
    const how = applyMarketingDocument(SHELL, MARKETING_SHELL_BY_PATH['/how-it-works']);
    expect(how).not.toContain('id="lx-first-paint"');
    expect(how).toContain('rel="stylesheet"');
  });

  it('removes the first-paint node after mount', () => {
    const removed: string[] = [];
    const classes = new Set(['lx-fp-live']);
    vi.stubGlobal('document', {
      getElementById: (id: string) => (id === 'lx-first-paint' ? { remove: () => removed.push(id) } : null),
      documentElement: { classList: { remove: (name: string) => classes.delete(name) } },
    });
    dismissFirstPaint();
    expect(removed).toEqual(['lx-first-paint']);
    expect(classes.has('lx-fp-live')).toBe(false);
    const boot = readFileSync('index.tsx', 'utf8');
    expect(boot).toContain('dismissFirstPaint()');
    vi.unstubAllGlobals();
  });

  it('does not rewrite a Google Fonts stylesheet', () => {
    const html = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Outfit">';
    expect(deferRenderBlockingCss(html)).toBe(html);
  });

  it('keeps the public shell off Google Fonts and the Telegram bridge', () => {
    const html = readFileSync('index.html', 'utf8');
    expect(html).not.toContain('fonts.googleapis.com');
    expect(html).not.toContain('telegram-web-app.js');
    expect(html).toContain('/fonts/outfit-latin.woff2');
    expect(html).toContain('font-display: swap');
    expect(html).toContain('html.lx-fp-live .lx-fp-text { visibility: hidden; }');
  });
});

/** Home hero node the worker injects for `/`. The server never receives the hash. */
function stubHomeHero(pathname: string, hash: string) {
  let alive = true;
  const classes = new Set(['lx-fp-live']);
  const listeners = new Map<string, Set<() => void>>();
  const location = { pathname, hash };
  const pushState = vi.fn();
  const replaceState = vi.fn();
  const history = { pushState, replaceState };
  vi.stubGlobal('document', {
    getElementById: (id: string) => {
      if (id !== 'lx-first-paint' || !alive) return null;
      return {
        getAttribute: (name: string) => (name === 'data-path' ? '/' : null),
        remove: () => {
          alive = false;
        },
      };
    },
    documentElement: {
      classList: { remove: (name: string) => classes.delete(name) },
    },
  });
  vi.stubGlobal('location', location);
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: () => void) => {
      const set = listeners.get(type) ?? new Set<() => void>();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, fn: () => void) => {
      listeners.get(type)?.delete(fn);
    },
  });
  vi.stubGlobal('history', history);
  return {
    classes,
    location,
    history,
    alive: () => alive,
    fire: (type: string) => {
      for (const fn of [...(listeners.get(type) ?? [])]) fn();
    },
  };
}

describe('bindFirstPaintDismissal hash routes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('removes the home hero on bind for /#dashboard', () => {
    const page = stubHomeHero('/', '#dashboard');
    bindFirstPaintDismissal();
    expect(page.alive()).toBe(false);
    expect(page.classes.has('lx-fp-live')).toBe(false);
  });

  it('removes the home hero on bind for /#instant_audit/abc', () => {
    const page = stubHomeHero('/', '#instant_audit/abc');
    bindFirstPaintDismissal();
    expect(page.alive()).toBe(false);
    expect(page.classes.has('lx-fp-live')).toBe(false);
  });

  it('leaves the home hero in place on a plain / load', () => {
    const page = stubHomeHero('/', '');
    bindFirstPaintDismissal();
    expect(page.alive()).toBe(true);
    expect(page.classes.has('lx-fp-live')).toBe(true);
  });

  it('leaves the home hero for a key modal hash and a marketing hash', () => {
    for (const hash of ['#keys', '#pricing']) {
      const page = stubHomeHero('/', hash);
      bindFirstPaintDismissal();
      expect(page.alive(), hash).toBe(true);
      expect(page.classes.has('lx-fp-live'), hash).toBe(true);
      vi.unstubAllGlobals();
    }
  });

  it('removes the home hero when the hash changes to #dashboard', () => {
    const page = stubHomeHero('/', '');
    bindFirstPaintDismissal();
    expect(page.alive()).toBe(true);
    page.location.hash = '#dashboard';
    page.fire('hashchange');
    expect(page.alive()).toBe(false);
    expect(page.classes.has('lx-fp-live')).toBe(false);
  });

  it('leaves the home hero when the hash changes to pricing or keys', () => {
    const page = stubHomeHero('/', '');
    bindFirstPaintDismissal();
    page.location.hash = '#pricing';
    page.fire('hashchange');
    expect(page.alive()).toBe(true);
    page.location.hash = '#keys';
    page.fire('hashchange');
    expect(page.alive()).toBe(true);
    expect(page.classes.has('lx-fp-live')).toBe(true);
  });

  it('still removes the home hero when the path leaves /', () => {
    const page = stubHomeHero('/', '');
    bindFirstPaintDismissal();
    page.location.pathname = '/pricing';
    page.history.pushState(null, '', '/pricing');
    expect(page.alive()).toBe(false);
    expect(page.classes.has('lx-fp-live')).toBe(false);
  });
});
