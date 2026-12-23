import { JSDOM } from 'jsdom';

export function parseGoogleSerpHtml(html) {
  const doc = JSDOM.fragment(html);
  const all = selector => doc.querySelectorAll(selector);
  const content = element => element?.textContent.trim() || "";

  const titleText = content(doc.querySelector('title')).toLowerCase();
  const isBlocked =
    titleText.includes('sorry...') ||
    titleText.includes('unusual traffic') ||
    all('form#captcha-form').length > 0 ||
    all('div#recaptcha, div.g-recaptcha').length > 0;

  if (isBlocked) {
    return { blocked: true, results: [], peopleAlsoAsk: [] };
  }

  // Extract Featured Snippet / AI Overview
  let featuredSnippet = null;
  const fsEl = doc.querySelector('div.kp-blk, div.xpdopen, [data-attrid="wa:/description"]');
  if (fsEl) {
    const fsText =
      content(fsEl?.querySelector('.hgKElc, [data-attrid="wa:/description"], .LGOjdf, .VwiC3b, .BNeawe'));
    const fsLink = fsEl?.querySelector('a[href^="http"], a[href^="/url?q="]');
    let fsUrl = fsLink?.getAttribute('href') || '';
    if (fsUrl.includes('/url?q=')) {
      const m = fsUrl.match(/\/url\?q=([^&]+)/);
      if (m) fsUrl = decodeURIComponent(m[1]);
    }
    const fsTitle = content(fsEl?.querySelector('h3, .vvjwJb')) || content(fsLink);
    if (fsText) {
      featuredSnippet = { title: fsTitle, snippet: fsText, url: fsUrl };
    }
  }

  // Extract People Also Ask (PAA)
  const peopleAlsoAsk = [];
  all('div.related-question-pair, [data-q], div[jsname="yE30J"], div.s75Fgc').forEach(el => {
    const q =
      el?.getAttribute('data-q') ||
      content(el?.querySelector('div[role="button"]')) ||
      content(el?.querySelector('span'));
    if (q && q.length > 5 && !peopleAlsoAsk.includes(q)) {
      peopleAlsoAsk.push(q);
    }
  });

  // Extract Organic Results
  const results = [];
  const seenUrls = new Set();

  // Strategy 1: Desktop Hydrated H3 elements (Patchright Stealth mode)
  all('h3').forEach(el => {
    const $h3 = el;
    const title = content($h3);
    if (!title || title.length < 2) return;

    const container = $h3.closest('div.MjjYud, div.g, div[data-hveid], div.tF2Cxc');

    // Resolve URL from cite tag or anchor tag
    let url = '';
    const citeText = content(container?.querySelector('cite'));
    if (citeText) {
      const firstToken = citeText.split(/\s+/)[0];
      if (firstToken.startsWith('http')) {
        url = firstToken.replace(/[›>»].*$/, '').trim();
      } else if (firstToken.includes('.')) {
        url = `https://${firstToken.replace(/[›>»].*$/, '').trim()}`;
      }
    }

    if (!url) {
      const linkEl = $h3.closest('a') ?? container?.querySelector('a');
      let rawHref = linkEl?.getAttribute('href') || '';
      if (rawHref.includes('/url?q=')) {
        const match = rawHref.match(/\/url\?q=([^&]+)/);
        if (match) url = decodeURIComponent(match[1]);
      } else if (rawHref.startsWith('http') && !rawHref.includes('google.com')) {
        url = rawHref;
      } else if (rawHref.startsWith('/goto?')) {
        url = `https://www.google.com${rawHref}`;
      }
    }

    if (!url || seenUrls.has(url)) return;

    let snippet = '';
    if (container) {
      snippet = content(container?.querySelector('.VwiC3b, div[data-sncf], .yXK7lf, .IsZvec, .MUxGbd, .BNeawe'));
    }
    if (!snippet) {
      snippet = content($h3.parentElement?.parentElement).replace(title, '').trim();
    }

    seenUrls.add(url);
    results.push({
      rank: results.length + 1,
      title,
      url,
      snippet: (snippet.slice(0, 320) || title).replace(/\s+/g, ' ').trim(),
    });
  });

  // Strategy 2: Fast HTTP Classic / Mobile HTML layout (div.kCrYT, .BNeawe)
  if (results.length === 0) {
    all('div.kCrYT, div.egMi0').forEach(el => {
      const $el = el;
      const linkEl = $el?.querySelector('a[href*="/url?q="], a[href^="http"]');
      let url = linkEl?.getAttribute('href') || '';
      if (url.includes('/url?q=')) {
        const m = url.match(/\/url\?q=([^&]+)/);
        if (m) url = decodeURIComponent(m[1]);
      }
      if (!url || !url.startsWith('http') || url.includes('google.com') || seenUrls.has(url)) {
        return;
      }

      const title = content($el?.querySelector('.BNeawe.vvjwJb, h3')) || content(linkEl);
      if (!title) return;

      const nextEl = $el.nextElementSibling?.matches('.kCrYT') ? $el.nextElementSibling : null;
      const snippet = content(nextEl?.querySelector('.BNeawe.s3v9rd')) || '';

      seenUrls.add(url);
      results.push({
        rank: results.length + 1,
        title,
        url,
        snippet: (snippet.slice(0, 320) || title).replace(/\s+/g, ' ').trim(),
      });
    });
  }

  return {
    blocked: false,
    results,
    featuredSnippet,
    peopleAlsoAsk: peopleAlsoAsk.slice(0, 6),
  };
}
