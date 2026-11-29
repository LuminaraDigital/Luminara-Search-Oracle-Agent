import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import SampleReportPage from '../components/SampleReportPage';
import { LIVE_SAMPLE_SNAPSHOT } from '../services/marketing/liveSampleSnapshot';

describe('sample report label', () => {
  it('calls the dated snapshot an example, not a live crawl', () => {
    expect(LIVE_SAMPLE_SNAPSHOT.label).toBe('Illustrative example');
    const html = renderToStaticMarkup(createElement(SampleReportPage, {
      onOpenAudit: () => {},
      onNavigatePricing: () => {},
      onNavigateMethodology: () => {},
    }));
    expect(html).toContain('Illustrative example');
    expect(html).toContain('example-agency.com.au');
    expect(html).not.toContain('Live crawl');
    expect(html.split('Live answers from specific AI products stay Not measured').length - 1).toBe(1);
    expect(html).not.toMatch(/ChatGPT|Perplexity/);
  });
});

describe('instant audit top bar on a narrow screen', () => {
  it('keeps phone tools in the menu and shows Quick and Thorough from 1280px', () => {
    const app = readFileSync(resolve(__dirname, '..', 'App.tsx'), 'utf8');
    const headerAt = app.indexOf('data-testid="app-header"');
    const header = app.slice(headerAt, headerAt + 500);
    expect(header).toContain('flex-nowrap');
    expect(header).not.toContain('flex-wrap');

    const navAt = app.indexOf('aria-label="Primary tools"');
    const nav = app.slice(navAt - 240, navAt);
    expect(nav).not.toContain('mask-image');
    expect(nav).not.toContain('order-last');
    expect(app).toContain('aria-label="Menu"');
    const searchAt = app.indexOf('data-testid="header-search"');
    expect(app.slice(searchAt, searchAt + 520)).toContain('hidden lg:inline-flex');
    expect(app.slice(searchAt, searchAt + 520)).toContain('aria-label="Jump to a tool"');

    const phone = readFileSync(resolve(__dirname, '..', 'components/suite/PhoneToolLinks.tsx'), 'utf8');
    expect(phone).toContain('Ask');
    expect(phone).toContain('Instant Audit');
    expect(phone).toContain('xl:hidden');
    expect(phone).toContain('lg:hidden');
    expect(phone).toContain('aria-label="Jump to a tool"');

    const memoryAt = app.indexOf('aria-pressed={view === AppView.BRAND_MEMORY}');
    const memory = app.slice(memoryAt, memoryAt + 240);
    expect(memory).toContain('hidden 2xl:inline-flex');
    expect(memory).toContain('min-h-11');

    const studioAt = app.indexOf('aria-pressed={view === AppView.NOTEBOOK}');
    const studio = app.slice(studioAt, studioAt + 240);
    expect(studio).toContain('hidden 2xl:inline-flex');
    expect(studio).toContain('min-h-11');

    const modeAt = app.indexOf('aria-label="Answer mode"');
    const modeOpen = app.slice(modeAt - 160, modeAt);
    expect(modeOpen).toContain('hidden xl:flex');
    expect(modeOpen).not.toContain('max-lg:flex');
    const mode = app.slice(modeAt, modeAt + 1600);
    expect(mode).toContain('min-h-11');
    expect(mode).toContain('Quick');
    expect(mode).toContain('Thorough');
    expect(app).toContain('Quick answers');
    expect(app).toContain('Thorough answers');

    const pillAt = app.indexOf('data-testid="add-business-pill"');
    const pill = app.slice(pillAt, pillAt + 420);
    expect(pill).toContain('hidden lg:inline-flex');
    expect(pill).toContain('whitespace-nowrap');
    expect(pill).not.toContain('max-w-[90px]');
  });
});
