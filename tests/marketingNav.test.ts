import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarketingNav } from '../components/MarketingNav';

describe('marketing nav links', () => {
  it('uses real hrefs so a link can open in a new tab', () => {
    const html = renderToStaticMarkup(createElement(MarketingNav, {
      brandLabel: 'Luminara Suite',
      onBrandClick: () => {},
      links: [
        { label: 'Why', href: '/why', onClick: () => {} },
        { label: 'Pricing', href: '/pricing', onClick: () => {}, current: true },
      ],
      primaryCta: { label: 'New audit', href: '/#instant_audit', onClick: () => {} },
      secondaryCta: { label: 'Dashboard', href: '/#dashboard', onClick: () => {} },
    }));
    expect(html).toContain('href="/why"');
    expect(html).toContain('href="/pricing"');
    expect(html).toContain('href="/#instant_audit"');
    expect(html).toContain('href="/#dashboard"');
    expect(html).toContain('aria-current="page"');
  });
});
