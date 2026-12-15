/**
 * The Orbit report screen (stage only): the finished audit in Orbit's own design, built only from
 * what the audit handed over. The classic engine stays mounted and hidden; nothing classic is drawn.
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardFinding } from '../services/audit/findingBoardService';
import { engineHidden, reportClosesAt } from '../components/orbit/orbitLayout';
import { NOT_MEASURED, TOP_FINDINGS, reportModel, type ReportOutcome } from '../components/orbit/orbitReport';
import { crewStates } from '../components/orbit/orbitActivity';
import { weekTiles } from '../components/orbit/orbitStage';

vi.mock('../components/orbit/useActionRequests', () => ({
  useActionRequests: () => ({ open: [], state: 'ready', refresh: async () => {} }),
  isOpen: () => true,
}));

const read = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

function finding(id: string, over: Partial<BoardFinding> = {}): BoardFinding {
  return {
    id, domain: 'acme.com', stableKey: id, category: 'technical', severity: 'medium', title: `Title ${id}`,
    description: `Fix for ${id}.`, status: 'open',
    evidence: { evidenceSource: 'Tags read from the pages in this run', howWeKnowItFailed: `Read 3 pages for ${id}.`, leadingIndicator: '', criticVerified: true, source: 'instant_audit_crew' },
    ...over,
  };
}

const REPORT: ReportOutcome = {
  kind: 'report',
  url: 'https://www.acme.com/',
  markdownText: '# Report\n\nYour score is 97 out of 100.',
  sources: [
    { uri: 'https://www.acme.com/about', title: 'About Acme' },
    { uri: 'javascript:alert(1)', title: 'acme.com bad link' },
    { uri: 'https://other.example.org/page', title: 'A page about something else' },
  ],
  pagesRead: 3,
  checkedAt: '2026-12-01T10:00:00.000Z',
  findings: [
    finding('finding-low', { severity: 'low' }),
    finding('finding-done', { severity: 'critical', status: 'done' }),
    finding('finding-high', { severity: 'high' }),
    finding('finding-guess-unmeasured', { title: 'Reviews', description: 'Not measured. The evidence check did not support this finding.' }),
  ],
  measured: [
    { label: 'Citation rate', status: 'measured', value: 'mentioned in 2 of 10 web results' },
    { label: 'Page health', status: 'not_measured', value: '0 of 4 checks passed' },
  ],
  crawlerChecks: [],
};

async function renderReport(report: ReportOutcome, inTelegram = false) {
  const { ReportView } = await import('../components/orbit/ReportView');
  return renderToStaticMarkup(createElement(ReportView, { report, inTelegram, onBack: () => {}, onDraftFix: () => {} }));
}

describe('what the report says comes only from what the audit handed over', () => {
  it('a badge the run did not measure reads "not measured" and carries no value; pages read 0 is not measured', () => {
    const model = reportModel(REPORT);
    expect(model.host).toBe('acme.com');
    expect(model.facts).toEqual([
      { label: 'Citation rate', value: 'mentioned in 2 of 10 web results', measured: true },
      { label: 'Page health', value: NOT_MEASURED, measured: false },
      { label: 'Pages read', value: '3', measured: true },
    ]);
    const bare = reportModel({ ...REPORT, measured: [{ label: 'Citation rate', status: 'estimated', value: 'about 2 of 10' }, { label: 'Page health', status: 'measured' }], pagesRead: 0 });
    expect(bare.facts.map((f) => f.value)).toEqual(['about 2 of 10 (estimated)', NOT_MEASURED, NOT_MEASURED]);
    expect(NOT_MEASURED).toBe('not measured');
  });

  it('findings: the next open fix first by severity, the unsupported one left out and named as not measured', () => {
    const model = reportModel(REPORT);
    // Every row is one this run reported, so the one the board has as done was found again: it is open here.
    expect(model.findings.map((f) => f.id)).toEqual(['finding-done', 'finding-high', 'finding-low']);
    expect(model.findings.map((f) => f.next)).toEqual([true, false, false]);
    expect(model.findings.map((f) => f.kind === 'finding' && f.foundAgain)).toEqual([true, false, false]);
    expect(model.findingsRead).toBe(true);
    // The evidence sentence and where it came from are the finding's own.
    expect(model.findings[1].why).toBe('Read 3 pages for finding-high.');
    expect(model.findings[1].fix).toBe('Fix for finding-high.');
    expect(model.findings[1].evidenceSource).toBe('Tags read from the pages in this run');
    expect(model.unmeasured).toBe('Not measured: Reviews.');
    expect(reportModel({ ...REPORT, findings: [finding('a', { evidence: undefined })] }).findings[0]).toMatchObject({ why: 'Fix for a.', evidenceSource: null });
  });

  it('a source listed twice is drawn twice, each with its own key', async () => {
    const twice = [{ uri: 'https://www.acme.com/about', title: 'About Acme' }, { uri: 'https://www.acme.com/about', title: 'About Acme, again' }];
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const html = await renderReport({ ...REPORT, sources: twice });
    expect(html.match(/href="https:\/\/www\.acme\.com\/about"/g)).toHaveLength(2);
    expect(errors.mock.calls.filter((call) => String(call[0]).includes('same key'))).toEqual([]);
    errors.mockRestore();
    expect(read('components/orbit/ReportView.tsx')).toContain('<li key={`${index}-${source.uri}`}>');
  });

  it('a finding the owner set aside is listed last with its own tag, never as a priority or the next fix', async () => {
    const findings = [finding('aside', { severity: 'critical', status: 'wont_fix' }), finding('open-low', { severity: 'low' })];
    const model = reportModel({ ...REPORT, findings });
    expect(model.findings.map((f) => [f.id, f.kind === 'finding' && f.setAside, f.kind === 'finding' && f.next])).toEqual([['open-low', false, true], ['aside', true, false]]);
    const html = await renderReport({ ...REPORT, findings });
    const aside = html.slice(html.indexOf('Title aside'));
    expect(aside).toContain('<span class="ob-finding-tag">set aside, not being fixed</span>');
    expect(html).not.toContain('critical priority');
    expect(html).toContain('<span class="ob-finding-tag">low priority</span>');
    // Set aside is the only fix: there is no next fix at all.
    expect(reportModel({ ...REPORT, findings: [findings[0]] }).findings.map((f) => f.kind === 'finding' && f.next)).toEqual([false]);
  });

  describe('only what this run found, never the board\'s older rows', () => {
    afterEach(() => { vi.unstubAllGlobals(); });
    const crew = (title: string, over: Record<string, unknown> = {}) => ({
      id: `crew-${title}`, category: 'content', severity: 'high', title, description: `Fix ${title}.`, status: 'open',
      evidenceSource: 'Pages read in this run', howWeKnowItFailed: `Saw ${title}.`, leadingIndicator: '', criticVerified: true, ...over,
    });
    async function board() {
      const store = new Map<string, string>();
      const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
      vi.stubGlobal('sessionStorage', storage);
      vi.stubGlobal('localStorage', storage);
      return import('../services/audit/findingBoardService');
    }

    it('a finding from an older audit that this run did not report is not in the report', async () => {
      const { ingestCrewFindings, boardRowsForRun } = await board();
      await ingestCrewFindings({ domain: 'acme.com', findings: [crew('Thin content'), crew('Missing schema')] as never, syncRemote: false });
      const december = [crew('Missing schema')];
      const wholeBoard = await ingestCrewFindings({ domain: 'https://www.acme.com/', findings: december as never, syncRemote: false });
      // The board keeps the older row, as the classic view expects.
      expect(wholeBoard.map((row) => row.title).sort()).toEqual(['Missing schema', 'Thin content']);
      const rows = boardRowsForRun(wholeBoard, december, 'https://www.acme.com/');
      expect(rows.map((row) => row.title)).toEqual(['Missing schema']);
      const html = await renderReport({ ...REPORT, findings: rows });
      expect(html).toContain('Missing schema');
      expect(html).not.toContain('Thin content');
      // A run that reported nothing hands over nothing, whatever the board holds.
      expect(boardRowsForRun(wholeBoard, [], 'acme.com')).toEqual([]);
    });

    it('a fix marked done before that this run found again is open here and says so', async () => {
      const { ingestCrewFindings, boardRowsForRun, setFindingStatusLocal } = await board();
      const first = await ingestCrewFindings({ domain: 'acme.com', findings: [crew('Missing schema')] as never, syncRemote: false });
      setFindingStatusLocal('acme.com', first, first[0].id, 'done');
      const again = [crew('Missing schema'), crew('Slow pages', { severity: 'low' })];
      const wholeBoard = await ingestCrewFindings({ domain: 'acme.com', findings: again as never, syncRemote: false });
      const rows = boardRowsForRun(wholeBoard, again, 'acme.com');
      // The board keeps the owner's tick; the report still shows what this run found.
      expect(rows.find((row) => row.title === 'Missing schema')?.status).toBe('done');
      const model = reportModel({ ...REPORT, findings: rows });
      expect(model.findings[0]).toMatchObject({ title: 'Missing schema', foundAgain: true, next: true });
      const html = await renderReport({ ...REPORT, findings: rows });
      expect(html).toContain('<span class="ob-finding-tag">marked done before, found again</span>');
      expect(html).not.toContain('>marked done<');
    });

    it('findings that could not be read say "not measured", never that none were recorded', async () => {
      const model = reportModel({ ...REPORT, findings: null });
      expect(model.findingsRead).toBe(false);
      expect(model.findings).toEqual([]);
      const html = await renderReport({ ...REPORT, findings: null });
      expect(html).toContain('<p class="ob-muted">Findings: not measured. This audit&#x27;s findings could not be read.</p>');
      expect(html).not.toContain('No fixes were recorded');
      // The crawler file fixes are the run's own checks, so they still show.
      const withCrawler = await renderReport({ ...REPORT, findings: null, crawlerChecks: [{ id: 'llms_txt', status: 'fail' }] as ReportOutcome['crawlerChecks'] });
      expect(withCrawler).toContain('Findings: not measured.');
      expect(withCrawler).toContain('ob-finding-tag');
      // The audit hands over null for a degraded run or a board that could not be read, and this run's rows otherwise.
      const view = read('components/audit/InstantAuditView.tsx');
      expect(view).toContain('let runRows: BoardFinding[] | null = null;');
      expect(view).toMatch(/if \(degraded\) \{\s*setBoardFindings\(\[\]\);\s*\} else \{/);
      expect(view).toContain("runRows = boardRowsForRun(board, crewResult.findings || [], formattedUrl);");
      expect(view).toMatch(/\} catch \{\s*setBoardFindings\(\[\]\);\s*\}/);
      expect(view).toContain('findings: runRows,');
    });
  });

  it('a failed AI crawler file check is a fix here too, in the classic report\'s words, after the board\'s findings', async () => {
    const { crawlerFixes } = await import('../services/audit/crawlerFixes');
    const crawlerChecks = [{ id: 'llms_txt', status: 'fail' }, { id: 'ai_txt', status: 'fail' }] as ReportOutcome['crawlerChecks'];
    const classic = crawlerFixes(crawlerChecks);
    expect(classic.length).toBeGreaterThan(0);
    const model = reportModel({ ...REPORT, crawlerChecks });
    expect(model.findings.slice(0, 3).every((f) => f.kind === 'finding')).toBe(true);
    expect(model.findings.slice(3)).toEqual(classic.map((fix) => ({ kind: 'crawler', id: fix.id, title: fix.title, detail: fix.detail, optional: fix.optional })));
    // A run whose only fixes are crawler files does not say it recorded none.
    const html = await renderReport({ ...REPORT, findings: [], crawlerChecks });
    expect(html).not.toContain('No fixes were recorded');
    expect(html).toContain(classic[0].title);
    expect(html).toContain(classic[0].detail);
    expect(reportModel({ ...REPORT, crawlerChecks: [{ id: 'llms_txt', status: 'pass' }] as ReportOutcome['crawlerChecks'] }).findings.every((f) => f.kind === 'finding')).toBe(true);
  });

  it('sources: only web links that name the audited site', () => {
    expect(reportModel(REPORT).sources).toEqual([{ uri: 'https://www.acme.com/about', title: 'About Acme' }]);
  });
});

describe('the report screen', () => {
  it('leads with what was measured, then the findings with evidence, then the sources', async () => {
    const html = await renderReport(REPORT);
    const at = (piece: string) => { const i = html.indexOf(piece); expect(i, piece).toBeGreaterThan(-1); return i; };
    expect(at('What was measured')).toBeLessThan(at('Top findings'));
    expect(at('Top findings')).toBeLessThan(at('>Sources</h2>'));
    expect(html).toContain('<h1 id="ob-report-title" class="ob-serif" tabindex="-1">What Auditor found on acme.com</h1>');
    expect(html).toContain('<dt>Page health</dt><dd>not measured</dd>');
    expect(html).toContain('<dt>Citation rate</dt><dd>mentioned in 2 of 10 web results</dd>');
    expect(html).toContain('Your next fix');
    expect(html).toContain('Read 3 pages for finding-high.');
    expect(html).toContain('Evidence: Tags read from the pages in this run.');
    expect(html).toContain('Not measured: Reviews.');
    expect(html).toContain('<a href="https://www.acme.com/about" target="_blank" rel="noopener noreferrer">About Acme</a>');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('other.example.org');
  });

  it('never shows a verdict or number the audit did not hand over as data', async () => {
    // The model's written text is not drawn: a score that exists only in its prose stays off the screen.
    const html = await renderReport(REPORT);
    expect(html).not.toContain('97');
    expect(html).not.toMatch(/score|out of 100|grade|%/i);
    // Nothing measured, nothing found: every value says so, and no digit appears in the measured block.
    const empty = await renderReport({ ...REPORT, measured: [{ label: 'Citation rate', status: 'not_measured' }, { label: 'Page health', status: 'not_measured' }], pagesRead: 0, findings: [], sources: [] });
    const measured = empty.slice(empty.indexOf('What was measured'), empty.indexOf('Top findings'));
    expect(measured.match(/not measured/g)).toHaveLength(3);
    expect(measured.replace(/<[^>]+>/g, '')).not.toMatch(/\d/);
    expect(empty).toContain('No fixes were recorded for this audit.');
    expect(empty).toContain('Sources: not measured. No source naming this site was listed.');
  });

  it('more than the top findings sit behind one native control', async () => {
    const many = Array.from({ length: TOP_FINDINGS + 2 }, (_, i) => finding(`f${i}`));
    const html = await renderReport({ ...REPORT, findings: many });
    expect(html).toContain('<summary>Show 2 more findings</summary>');
    expect(html.match(/class="ob-finding[ "]/g)).toHaveLength(TOP_FINDINGS + 2);
    expect(await renderReport(REPORT)).not.toContain('<details');
  });

  it('"Draft a fix" is one button that says it leaves Orbit, and Telegram opens sources through the SDK', async () => {
    const html = await renderReport(REPORT);
    expect(html.match(/Draft a fix in the classic workspace/g)).toHaveLength(1);
    expect(html).toContain('Drafting a fix leaves Orbit and opens the classic workspace.');
    expect(html.match(/>Back to Home<\/button>/g)).toHaveLength(2);
    const view = read('components/orbit/ReportView.tsx');
    expect(view).toContain("inTelegram ? { onClick: (e: React.MouseEvent) => { e.preventDefault(); openExternalLink(source.uri); } } : {}");
  });

  it('is Orbit-styled only: ob- classes, its own stylesheet with tokens and no motion, no classic component', async () => {
    const html = await renderReport(REPORT);
    const classes = [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/));
    expect(classes.length).toBeGreaterThan(10);
    expect(classes.filter((c) => !c.startsWith('ob-'))).toEqual([]);
    const css = read('components/orbit/orbitReport.css');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/animation|transition|@keyframes/);
    for (const file of ['components/orbit/ReportView.tsx', 'components/orbit/orbitReport.ts']) {
      const runtimeImports = read(file).split('\n').filter((line) => /^import /.test(line) && !/^import type /.test(line));
      expect(runtimeImports.filter((line) => /components\/audit|\.\.\/audit\//.test(line)), file).toEqual([]);
    }
  });
});

describe('the classic report is never shown inside Orbit with the stage on', () => {
  it('the engine wrapper is hidden in every state with the stage on; without it, TM1 is unchanged', () => {
    for (const onHome of [true, false]) for (const shown of [true, false]) expect(engineHidden(true, onHome, shown)).toBe(true);
    expect(engineHidden(false, true, true)).toBe(false);
    expect(engineHidden(false, true, false)).toBe(true);
    expect(engineHidden(false, false, true)).toBe(true);
  });

  it('the engine is mounted in one place, inside the data-classic wrapper that the rule hides', () => {
    const shell = read('components/orbit/OrbitShell.tsx');
    expect(shell.match(/<InstantAuditView\b/g)).toHaveLength(1);
    expect(shell).toMatch(/<div className="ob-classic-audit" data-classic="engine" hidden=\{engineHidden\(stage, place === 'home', reportShown\)\}>\s*<InstantAuditView\b/);
    expect(shell.match(/data-classic=/g)).toHaveLength(1);
    // The report screen is the stage's way to read the result.
    expect(shell).toContain("const report = stage && place === 'home' && reportShown && audit?.outcome?.kind === 'report' ? audit.outcome : null;");
    expect(shell).toContain("{place === 'home' && !report && (");
  });

  it('leaving Home closes the report, so coming back shows Home with the receipt', () => {
    expect(reportClosesAt(true, 'inbox')).toBe(true);
    expect(reportClosesAt(true, 'teammates')).toBe(true);
    expect(reportClosesAt(true, 'home')).toBe(false);
    // Without the stage the classic report stays as it was left, on every place.
    for (const place of ['home', 'teammates', 'inbox'] as const) expect(reportClosesAt(false, place)).toBe(false);
    const shell = read('components/orbit/OrbitShell.tsx');
    expect(shell).toMatch(/useEffect\(\(\) => \{\s*if \(reportClosesAt\(stage, place\)\) setReportShown\(false\);\s*\}, \[stage, place\]\);/);
  });

  it('Home with the stage on: the receipt opens the report screen (nothing to expand) and "See what happened" opens the Work panel', async () => {
    const { Home } = await import('../components/orbit/OrbitShell');
    const base = {
      events: [], inbox: { open: [], state: 'ready', refresh: async () => {} } as never, inTelegram: false, reportShown: false,
      onShowMe: () => {}, onStart: () => {}, onShowReport: () => {}, onReset: () => {}, onInbox: () => {}, onWatch: () => {},
    };
    const stage = { animate: false, tiles: weekTiles({ audits: [], board: {}, now: Date.now() }), sync: 'ready' as const };
    const withReceipt = (on: boolean) => renderToStaticMarkup(createElement(Home, {
      ...base, audit: { key: 1, url: 'acme.com', events: [], phase: 'report', outcome: REPORT }, phase: 'report', states: crewStates([], 'report'), stage: on ? stage : undefined,
    }));
    // The button is named for the screen it opens ("What Auditor found on ..."). That screen does not draw
    // the written report, so nothing with the stage on promises a full report.
    expect(withReceipt(true)).toContain('<button type="button" id="ob-read-report" class="ob-btn">See what Auditor found</button>');
    expect(withReceipt(true)).toContain('<p class="ob-muted">What Auditor measured and found is ready.</p>');
    expect(withReceipt(true)).not.toMatch(/full report/i);
    expect(await renderReport(REPORT)).not.toMatch(/full report/i);
    expect(await renderReport(REPORT)).toContain('What Auditor found on acme.com</h1>');
    expect(withReceipt(false)).toContain('<p class="ob-muted">The full report is ready.</p>');
    expect(withReceipt(false)).toContain('<button type="button" id="ob-read-report" class="ob-btn" aria-expanded="false">Read the full report</button>');
    const noReport = (on: boolean) => renderToStaticMarkup(createElement(Home, {
      ...base, audit: { key: 1, url: 'acme.com', events: [], phase: 'no_report', outcome: { kind: 'no_report' } }, phase: 'no_report', states: crewStates([], 'no_report'), stage: on ? stage : undefined,
    }));
    expect(noReport(true)).toContain('<button type="button" class="ob-btn">See what happened</button>');
    expect(noReport(false)).toContain('<button type="button" class="ob-btn" aria-expanded="false">See what happened</button>');
    expect(read('components/orbit/OrbitShell.tsx')).toContain('<button type="button" className="ob-btn" onClick={onWatch}>See what happened</button>');
  });
});
