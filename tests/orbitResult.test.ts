/**
 * Orbit Home when an audit runs and settles (stage only): the week tiles are drawn once, Home has
 * one "audit is running" line, and a settled result is brought into view with focus on its heading.
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentActivityEvent } from '../services/agentCore/types';
import type { InstantAuditOutcome } from '../components/audit/InstantAuditView';
import { NARROW_QUERY } from '../components/orbit/orbitLayout';
import { RESULT_TITLE, resultDue, resultMove, showResult, tryShowResult } from '../components/orbit/orbitResultFocus';
import { crewStates, type AuditPhase } from '../components/orbit/orbitActivity';
import { weekTiles } from '../components/orbit/orbitStage';

vi.mock('../components/orbit/useActionRequests', () => ({
  useActionRequests: () => ({ open: [], state: 'ready', refresh: async () => {} }),
  isOpen: () => true,
}));
afterEach(() => { vi.unstubAllGlobals(); });

const read = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const count = (html: string, piece: string) => html.split(piece).length - 1;

let seq = 0;
function ev(agentRole: AgentActivityEvent['agentRole'], message: string): AgentActivityEvent {
  seq += 1;
  return { id: `e${seq}`, timestamp: 1_700_000_000_000 + seq * 1000, agentRole, agentName: agentRole, phase: 'executing', message, status: 'completed' };
}

const REPORT: InstantAuditOutcome = {
  kind: 'report', url: 'acme.com', markdownText: '# Report', sources: [], pagesRead: 3, checkedAt: '2026-12-01T10:00:00.000Z', findings: [], measured: [], crawlerChecks: [],
};

async function renderHome(opts: { stage: boolean; phase: Exclude<AuditPhase, 'idle'>; outcome?: InstantAuditOutcome | null }) {
  const { Home } = await import('../components/orbit/OrbitShell');
  const events = [ev('scout', 'Reading your site')];
  return renderToStaticMarkup(createElement(Home, {
    audit: { key: 1, url: 'acme.com', events, phase: opts.phase, outcome: opts.outcome ?? null },
    events,
    phase: opts.phase,
    states: crewStates(events, opts.phase),
    inbox: { open: [], state: 'ready', refresh: async () => {} } as never,
    inTelegram: false,
    reportShown: false,
    stage: opts.stage ? { animate: false, tiles: weekTiles({ audits: [], board: {}, now: Date.now() }), sync: 'ready' } : undefined,
    onShowMe: () => {}, onStart: () => {}, onShowReport: () => {}, onReset: () => {}, onInbox: () => {}, onWatch: () => {},
  }));
}

async function renderShell(narrow: boolean) {
  vi.stubGlobal('window', {
    matchMedia: (query: string) => ({ matches: query === NARROW_QUERY && narrow, addEventListener() {}, removeEventListener() {} }),
  });
  const { OrbitShell } = await import('../components/orbit/OrbitShell');
  return renderToStaticMarkup(createElement(OrbitShell, {
    dna: null, accountLabel: null, onOpenClassic: () => {}, onLeaveOrbit: () => {}, onSignOut: () => {}, stage: true,
  }));
}

describe('the week tiles are drawn once', () => {
  it('on a wide screen and below it, "This week, together" is on the page exactly once', async () => {
    expect(count(await renderShell(false), 'This week, together')).toBe(1);
    expect(count(await renderShell(true), 'This week, together')).toBe(1);
  });

  it('they are Home\'s: the Work panel does not draw them and nothing hides them by width', async () => {
    const { WorkBody } = await import('../components/orbit/WorkPanel');
    const html = renderToStaticMarkup(createElement(WorkBody, { events: [ev('scout', 'a')], phase: 'running', url: 'acme.com', stage: { animate: false } }));
    expect(html).not.toContain('ob-week');
    expect(read('components/orbit/WorkPanel.tsx')).not.toContain('WeekTiles');
    expect(read('components/orbit/orbitStage.css')).not.toMatch(/\.ob-week-home \{/);
    expect(await renderHome({ stage: true, phase: 'running' })).toContain('<div class="ob-week-home">');
  });
});

describe('one "audit is running" line on Home', () => {
  it('with the stage on, the working teammate says the step once; no status card and no step count', async () => {
    const html = await renderHome({ stage: true, phase: 'running' });
    expect(count(html, 'Reading your site')).toBe(1);
    expect(html).toContain('<span class="ob-bubble">Reading your site</span>');
    expect(html).not.toContain('Auditor is on');
    expect(html).not.toContain('of 4 steps');
    expect(html).not.toContain('ob-stage-numeral');
    // The result region is empty while the audit runs, and is not a second live region next to the stage's.
    expect(html).toContain('<div class="ob-result"></div>');
    expect(count(html, 'role="status"')).toBe(1);
  });

  it('with the stage off the status card is unchanged', async () => {
    const html = await renderHome({ stage: false, phase: 'running' });
    expect(html).toContain('Auditor is on acme.com');
    expect(html).toContain('Every step shows in Watch it work as it happens.');
  });
});

describe('a settled result comes into view', () => {
  it('the receipt heading and the "no report" heading can take focus, with the stage on only', async () => {
    const receipt = await renderHome({ stage: true, phase: 'report', outcome: REPORT });
    expect(receipt).toContain('<h2 id="ob-receipt-title" class="ob-serif" tabindex="-1">Auditor checked acme.com</h2>');
    const none = await renderHome({ stage: true, phase: 'no_report', outcome: { kind: 'no_report', url: 'acme.com', reason: 'The site did not answer.' } as InstantAuditOutcome });
    expect(none).toContain('<h2 class="ob-serif" tabindex="-1">Auditor could not finish a report this time</h2>');
    expect(RESULT_TITLE).toBe('.ob-result h2[tabindex="-1"]');
    expect(await renderHome({ stage: false, phase: 'report', outcome: REPORT })).not.toContain('tabindex="-1"');
  });

  it('showResult scrolls the card to the top of the page area and focuses the heading when allowed', () => {
    const calls: string[] = [];
    const card = { scrollIntoView: (o: unknown) => calls.push(`scroll ${JSON.stringify(o)}`) };
    const title = { closest: (sel: string) => (sel === '.ob-card' ? card : null), focus: (o: unknown) => calls.push(`focus ${JSON.stringify(o)}`) };
    const root = { querySelector: (sel: string) => (sel === RESULT_TITLE ? title : null) } as unknown as Document;
    expect(showResult(root, true)).toBe(true);
    expect(calls).toEqual(['scroll {"block":"start"}', 'focus {"preventScroll":true}']);
    calls.length = 0;
    expect(showResult(root, false)).toBe(true);
    expect(calls).toEqual(['scroll {"block":"start"}']);
    // Another place is open: nothing to show yet, so the shell tries again when Home is back.
    expect(showResult({ querySelector: () => null } as unknown as Document, true)).toBe(false);
  });

  it('focus is not taken out of a dialog or a focused field, and nothing moves under someone typing', () => {
    expect(resultMove(false, null)).toBe('focus');
    expect(resultMove(false, { tagName: 'BODY' })).toBe('focus');
    expect(resultMove(false, { tagName: 'BUTTON' })).toBe('focus');
    // A focused empty field keeps its focus (and a phone its keyboard): the result only scrolls into view.
    expect(resultMove(false, { tagName: 'INPUT', value: '' })).toBe('scroll');
    expect(resultMove(true, null)).toBe('scroll');
    // Text in the field is someone typing: no focus change and no scroll either.
    expect(resultMove(false, { tagName: 'INPUT', value: '/audit other.com' })).toBe('wait');
    expect(resultMove(false, { tagName: 'TEXTAREA', value: 'x' })).toBe('wait');
    expect(resultMove(true, { tagName: 'INPUT', value: 'x' })).toBe('wait');
    expect(resultMove(false, { tagName: 'INPUT', type: 'url', value: 'acme.com' })).toBe('wait');
    // A checkbox always has a value and nobody types in it: it does not hold the result back.
    expect(resultMove(false, { tagName: 'INPUT', type: 'checkbox', value: 'on' })).toBe('focus');
  });

  it('while someone is typing the page does not scroll and the result stays due; it shows once they leave the field', () => {
    const calls: string[] = [];
    const card = { scrollIntoView: () => calls.push('scroll') };
    const title = { closest: () => card, focus: () => calls.push('focus') };
    const doc = (activeElement: unknown) => ({ querySelector: () => title, activeElement }) as unknown as Document;
    expect(tryShowResult(doc({ tagName: 'INPUT', value: '/audit other.com' }), false)).toBe(false);
    expect(calls).toEqual([]);
    // The field was sent and is empty again, still focused: the result scrolls into view, focus stays put.
    expect(tryShowResult(doc({ tagName: 'INPUT', value: '' }), false)).toBe(true);
    expect(calls).toEqual(['scroll']);
    calls.length = 0;
    // They left the field: the heading takes focus too.
    expect(tryShowResult(doc({ tagName: 'BODY' }), false)).toBe(true);
    expect(calls).toEqual(['scroll', 'focus']);
    // The hook marks a result shown only when an attempt showed it, and tries again on blur or submit.
    const hook = read('components/orbit/orbitResultFocus.ts');
    expect(hook).toContain('if (shown.current !== settledKey && tryShowResult(document, dialogOpen)) shown.current = settledKey;');
    expect(hook).toContain("document.addEventListener('focusout', later);");
    expect(hook).toContain("document.addEventListener('submit', later);");
    expect(hook).toContain("document.removeEventListener('focusout', later);");
    expect(hook).toContain("document.removeEventListener('submit', later);");
  });

  it('a result is due once per audit key, and never while no settled audit is on Home', () => {
    expect(resultDue(null, null)).toBe(false);
    expect(resultDue(1, null)).toBe(false);
    expect(resultDue(null, 1)).toBe(true);
    expect(resultDue(1, 1)).toBe(false);
    expect(resultDue(1, 2)).toBe(true);
  });

  it('the shell does it only with the stage on and Home open, every audit has its own key, and the card keeps clear of the top edge', () => {
    const shell = read('components/orbit/OrbitShell.tsx');
    expect(shell).toContain("const settledKey = stage && place === 'home' && audit && audit.phase !== 'running' ? audit.key : null;");
    expect(shell).toContain('useResultFocus(settledKey, dialogOpen);');
    const hook = read('components/orbit/orbitResultFocus.ts');
    expect(hook).toContain('if (!resultDue(shown.current, settledKey)) return undefined;');
    // "Audit another site" clears the audit: the next one must not get the same key again, or its result would never be shown.
    expect(shell).toContain('auditSeq.current += 1;');
    expect(shell).toContain('setAudit({ key: auditSeq.current, url, events: [], phase: \'running\', outcome: null });');
    expect(shell).not.toContain('prev?.key');
    expect(shell).toContain('const dialogOpen = workOpen || reviewing !== null;');
    expect(read('components/orbit/orbitStage.css')).toContain('.ob-app--stage .ob-result .ob-card { scroll-margin-top: 12px; }');
    // The page area already keeps what it scrolls to clear of the command bar.
    expect(read('components/orbit/orbitStage.css')).toContain('.ob-app--stage .ob-main { scroll-padding-bottom: 150px; }');
  });
});
