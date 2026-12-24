import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AuditHistoryEntry } from '../services/audit/auditHistoryService';
import { changedChecks, fixBrief, RecentWork } from '../components/orbit/ResultsDesk';

function review(at: number, status: 'pass' | 'fail' | 'not_measured') {
  return {
    domain: 'example.com', focus: 'AEO', measuredAt: at, clientId: 'one',
    savedView: {
      topFix: 'Correct crawler rules',
      evidenceUsed: 'Read robots.txt',
      crawlerChecks: [{ id: 'cite_paths', status, label: 'Crawl access' }],
    },
  } as AuditHistoryEntry;
}

describe('returning to an audit', () => {
  it('compares only the last matching client, domain and focus, ignoring unmeasured checks', () => {
    const current = review(3, 'pass');
    const prior = review(2, 'fail');
    expect(changedChecks(current, [prior])).toEqual(current.savedView?.crawlerChecks);
    for (const other of [{ clientId: 'two' }, { domain: 'other.com' }, { focus: 'SEO' }, { measuredAt: 4 }]) {
      expect(changedChecks(current, [{ ...prior, ...other }])).toEqual([]);
    }
    expect(changedChecks(current, [review(2, 'not_measured'), prior])).toEqual([]);
    expect(changedChecks(review(3, 'not_measured'), [prior])).toEqual([]);
    expect(changedChecks(current, [review(2, 'pass')])).toEqual([]);
  });

  it('keeps the report and fix actions ahead of lengthy supporting evidence', () => {
    const latest = review(3, 'pass');
    const evidence = 'Read robots.txt. '.repeat(80);
    latest.savedView!.evidenceUsed = evidence;
    const html = renderToStaticMarkup(createElement(RecentWork, {
      entries: [latest, review(2, 'fail')],
      draft: () => {}, review: () => {}, recheck: () => {},
    }));
    expect(html).toContain('Draft with Fixer');
    expect(html).toContain('Open report');
    expect(html.indexOf('Open report')).toBeLessThan(html.indexOf(evidence));
    expect(html.indexOf('Draft with Fixer')).toBeLessThan(html.indexOf('Since the previous review'));
  });

  it('carries one concrete finding and its evidence into a reviewable draft', () => {
    const text = fixBrief(review(2, 'fail'));
    expect(text).toContain('example.com');
    expect(text).toContain('Correct crawler rules');
    expect(text).toContain('Read robots.txt');
    expect(text).toContain('verify');
  });
});
