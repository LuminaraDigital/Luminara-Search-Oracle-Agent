import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { orbitShellHealth } from '../worker/orbitShell';
import { parseJsonc } from '../scripts/lib/jsonc.mjs';
import { PREPROD_GATED_FLAGS } from '../worker/preprodFlags';
import { choiceFromSearch, orbitEligible, orbitPending, readOrbitChoice } from '../services/orbit/orbitFlag';
import { crewStates, hostOf, stepReached, teammateForRole, workLines } from '../components/orbit/orbitActivity';
import type { AgentActivityEvent, AgentRole } from '../services/agentCore/types';

const ev = (role: AgentRole, message: string, extra: Partial<AgentActivityEvent> = {}): AgentActivityEvent => ({
  id: `${role}-${message}`,
  timestamp: 1,
  agentRole: role,
  agentName: role,
  phase: 'p',
  message,
  status: 'running',
  ...extra,
});

describe('orbitShellHealth (worker)', () => {
  it('is off unless the flag is on, and gives a day only when it is a real date', () => {
    expect(orbitShellHealth({})).toEqual({ enabled: false, since: null, stage: false, telegram: false, android: false, rules: false });
    expect(orbitShellHealth({ ORBIT_SHELL: 'false', ORBIT_SHELL_SINCE: '2026-12-10' })).toEqual({ enabled: false, since: null, stage: false, telegram: false, android: false, rules: false });
    expect(orbitShellHealth({ ORBIT_SHELL: 'true', ORBIT_SHELL_SINCE: '2026-12-10' })).toEqual({ enabled: true, since: '2026-12-10', stage: false, telegram: false, android: false, rules: false });
    expect(orbitShellHealth({ ORBIT_SHELL: 'true', ORBIT_SHELL_SINCE: '' })).toEqual({ enabled: true, since: null, stage: false, telegram: false, android: false, rules: false });
    expect(orbitShellHealth({ ORBIT_SHELL: 'true', ORBIT_SHELL_SINCE: '10/12/2026' })).toEqual({ enabled: true, since: null, stage: false, telegram: false, android: false, rules: false });
  });
});

describe('orbitEligible (client)', () => {
  const on = { enabled: true, since: '2026-12-10' };
  const newAccount = Date.parse('2026-12-10T08:00:00Z');
  const oldAccount = Date.parse('2026-12-09T23:59:59Z');
  const base = { health: on, inTelegram: false, signedIn: true, accountCreatedMs: newAccount, choice: null } as const;

  it('gives Orbit to a web account created on or after the day', () => {
    expect(orbitEligible(base)).toBe(true);
    expect(orbitEligible({ ...base, accountCreatedMs: oldAccount })).toBe(false);
    expect(orbitEligible({ ...base, accountCreatedMs: null })).toBe(false);
  });

  it('the Worker flag is the kill switch: off means nobody, even with an opt-in', () => {
    expect(orbitEligible({ ...base, health: { enabled: false, since: null }, choice: 'on' })).toBe(false);
    expect(orbitEligible({ ...base, health: undefined, choice: 'on' })).toBe(false);
  });

  it('never in Telegram or signed out; an opt-in or opt-out wins over account age', () => {
    expect(orbitEligible({ ...base, inTelegram: true, choice: 'on' })).toBe(false);
    expect(orbitEligible({ ...base, signedIn: false, choice: 'on' })).toBe(false);
    expect(orbitEligible({ ...base, accountCreatedMs: oldAccount, choice: 'on' })).toBe(true);
    expect(orbitEligible({ ...base, choice: 'off' })).toBe(false);
  });

  it('reads ?orbit= and a stored choice', () => {
    expect(choiceFromSearch('?orbit=1')).toBe('on');
    expect(choiceFromSearch('?x=1&orbit=0')).toBe('off');
    expect(choiceFromSearch('?orbit=maybe')).toBe(null);
    expect(readOrbitChoice({ getItem: () => 'on' })).toBe('on');
    expect(readOrbitChoice({ getItem: () => 'junk' })).toBe(null);
    expect(readOrbitChoice({ getItem: () => { throw new Error('blocked'); } })).toBe(null);
  });
});

describe('orbitPending: when the app waits before choosing a shell', () => {
  const base = { authLoading: false, signedIn: true, inTelegram: false, choice: null, health: undefined, healthReady: false, ageReady: false } as const;
  it('never waits with the flag off or unknown and no opt-in (production)', () => {
    expect(orbitPending(base)).toBe(false);
    expect(orbitPending({ ...base, health: { enabled: false, since: null }, healthReady: true })).toBe(false);
  });
  it('waits for the account age when the flag is on, and for health after an opt-in', () => {
    expect(orbitPending({ ...base, health: { enabled: true, since: '2026-12-10' }, healthReady: true })).toBe(true);
    expect(orbitPending({ ...base, health: { enabled: true, since: '2026-12-10' }, healthReady: true, ageReady: true })).toBe(false);
    expect(orbitPending({ ...base, choice: 'on' })).toBe(true);
    expect(orbitPending({ ...base, choice: 'on', healthReady: true })).toBe(false);
  });
  it('never waits signed out, in Telegram, or after opting out', () => {
    const on = { ...base, health: { enabled: true, since: '2026-12-10' }, healthReady: true };
    expect(orbitPending({ ...on, signedIn: false })).toBe(false);
    expect(orbitPending({ ...on, inTelegram: true })).toBe(false);
    expect(orbitPending({ ...on, choice: 'off' })).toBe(false);
    expect(orbitPending({ ...on, authLoading: true })).toBe(false);
  });
});

describe('orbit activity: only real events move the crew', () => {
  it('nobody works before an audit starts', () => {
    expect(crewStates([], 'idle')).toEqual({ auditor: 'resting', fixer: 'resting', coach: 'resting' });
  });

  it('the teammate of the latest event is working; writing fixes is Fixer', () => {
    expect(teammateForRole('remediation_architect')).toBe('fixer');
    expect(teammateForRole('scout')).toBe('auditor');
    const events = [ev('scout', 'Reading your site'), ev('remediation_architect', 'Writing your fixes')];
    expect(crewStates(events.slice(0, 1), 'running').auditor).toBe('working');
    expect(crewStates(events, 'running')).toEqual({ auditor: 'resting', fixer: 'working', coach: 'resting' });
  });

  it('a report marks done only the teammates that took part; no report marks nobody done', () => {
    expect(crewStates([ev('scout', 'a')], 'report')).toEqual({ auditor: 'done', fixer: 'resting', coach: 'resting' });
    expect(crewStates([ev('scout', 'a'), ev('remediation_architect', 'b')], 'report').fixer).toBe('done');
    expect(crewStates([ev('scout', 'a')], 'no_report')).toEqual({ auditor: 'resting', fixer: 'resting', coach: 'resting' });
  });

  it('steps only move forward and lines drop repeats', () => {
    const events = [
      ev('scout', 'Reading your site'),
      ev('serp_radar', 'Web search for your brand'),
      ev('scout', 'Reading your site'),
      ev('serp_radar', 'Web search for your brand'),
      ev('serp_radar', 'Web search for your brand', { id: 'dup' }),
    ];
    expect(stepReached(events)).toBe(1);
    expect(workLines(events).map((l) => l.text)).toEqual([
      'Reading your site', 'Web search for your brand', 'Reading your site', 'Web search for your brand',
    ]);
    expect(workLines([ev('scout', '   ')])).toEqual([]);
    expect(workLines([ev('scout', 'x', { status: 'failed' })])[0].failed).toBe(true);
  });

  it('shows a bare host', () => {
    expect(hostOf('https://www.acme.com/path')).toBe('acme.com');
    expect(hostOf('acme.com.au')).toBe('acme.com.au');
  });
});

describe('orbit components render only what happened', () => {
  it('Work panel: the crew\'s own lines, steps and the count, nothing before an audit', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { WorkPanel } = await import('../components/orbit/WorkPanel');
    const idle = renderToStaticMarkup(createElement(WorkPanel, { events: [], phase: 'idle', url: null }));
    expect(idle).toContain('Nothing running');
    expect(idle).not.toContain('of 4 steps');
    const events = [
      ev('scout', 'Reading your site', { evidenceSnippet: '<script>alert(1)</script>' }),
      ev('serp_radar', 'Web search for your brand'),
    ];
    const running = renderToStaticMarkup(createElement(WorkPanel, { events, phase: 'running', url: 'https://www.acme.com' }));
    expect(running).toContain('acme.com');
    expect(running).toContain('Reading your site');
    expect(running).toContain('Searching the web for your site');
    expect(running).toContain('>1</span>');
    // Site text is shown as text, never as markup.
    expect(running).not.toContain('<script>');
    const done = renderToStaticMarkup(createElement(WorkPanel, { events, phase: 'report', url: 'acme.com' }));
    expect(done).toContain('>4</span>');
  });

  it('a crew mark names the teammate and its state in words; a decorative one is hidden', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { CrewMark } = await import('../components/orbit/Crew');
    const html = renderToStaticMarkup(createElement(CrewMark, { id: 'fixer', name: 'Fixer', state: 'needs' }));
    expect(html).toContain('aria-label="Fixer, needs you"');
    const quiet = renderToStaticMarkup(createElement(CrewMark, { id: 'coach', name: 'Coach', state: 'resting', decorative: true }));
    expect(quiet).toContain('aria-hidden="true"');
    expect(quiet).not.toContain('aria-label');
  });

  it('the receipt shows measured counts only, and hides a zero', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { ReceiptCard } = await import('../components/orbit/ReceiptCard');
    const receipt = { url: 'https://acme.com', markdownText: '# r', sources: [], pagesRead: 0, checkedAt: '2026-12-10T09:00:00Z' };
    const html = renderToStaticMarkup(createElement(ReceiptCard, { receipt, onShowReport: () => {}, reportShown: false }));
    expect(html).toContain('Auditor checked acme.com');
    expect(html).not.toContain('Pages read');
    expect(html).not.toContain('Sources cited');
    const full = renderToStaticMarkup(createElement(ReceiptCard, {
      receipt: { ...receipt, pagesRead: 12, sources: [{ uri: 'https://a', title: 'a' }] }, onShowReport: () => {}, reportShown: false,
    }));
    expect(full).toContain('Pages read');
    expect(full).toContain('>12</dd>');
    expect(full).toContain('Share the receipt');
  });

  it('the receipt counts only the sources the report lists', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { ReceiptCard } = await import('../components/orbit/ReceiptCard');
    const { reportModel } = await import('../components/orbit/orbitReport');
    const sources = [
      { uri: 'https://www.acme.com/about', title: 'About Acme' },
      { uri: 'javascript:alert(1)', title: 'acme.com bad link' },
      { uri: 'https://other.example.org/page', title: 'A page about something else' },
    ];
    const receipt = { url: 'https://acme.com', markdownText: '# r', sources, pagesRead: 12, checkedAt: '2026-12-10T09:00:00Z' };
    const listed = reportModel({ kind: 'report', ...receipt, findings: [], measured: [], crawlerChecks: [] }).sources.length;
    expect(listed).toBe(1);
    const html = renderToStaticMarkup(createElement(ReceiptCard, { receipt, onShowReport: () => {}, reportShown: false, stage: true }));
    expect(html).toContain(`<dt>Sources cited</dt><dd>${listed}</dd>`);
    expect(html).toContain('13 checks');
    // A run whose sources all fail the report's rule states no source count at all.
    const none = renderToStaticMarkup(createElement(ReceiptCard, {
      receipt: { ...receipt, sources: sources.slice(1) }, onShowReport: () => {}, reportShown: false, stage: true,
    }));
    expect(none).not.toContain('Sources cited');
    expect(none).toContain('12 checks');
    // With the stage off the row uses the same count (there is no seal count to state).
    const off = renderToStaticMarkup(createElement(ReceiptCard, { receipt, onShowReport: () => {}, reportShown: false }));
    expect(off).toContain(`<dt>Sources cited</dt><dd>${listed}</dd>`);
    // A source that names the business, not the domain, counts once the business name is known, as on the report.
    const named = { ...receipt, sources: [...sources, { uri: 'https://directory.example.org/p', title: 'Brightline Plumbing in Sydney' }] };
    const brand = 'Brightline Plumbing';
    const listedNamed = reportModel({ kind: 'report', ...named, findings: [], measured: [], crawlerChecks: [] }, brand).sources.length;
    expect(listedNamed).toBe(2);
    const withBrand = renderToStaticMarkup(createElement(ReceiptCard, { receipt: named, dnaName: brand, onShowReport: () => {}, reportShown: false, stage: true }));
    expect(withBrand).toContain(`<dt>Sources cited</dt><dd>${listedNamed}</dd>`);
    const noBrand = renderToStaticMarkup(createElement(ReceiptCard, { receipt: named, onShowReport: () => {}, reportShown: false, stage: true }));
    expect(noBrand).toContain('<dt>Sources cited</dt><dd>1</dd>');
  });
});

describe('Orbit hides the classic first-run tour', () => {
  // The tour anchors on the classic audit form, which Orbit mounts hidden: shown there, it
  // pointed at nothing over Orbit's Home (staging, 2026-12-10).
  it('mounts the audit view with the tour off, and the view honours it', () => {
    const shell = readFileSync('components/orbit/OrbitShell.tsx', 'utf8');
    const mount = shell.slice(shell.indexOf('<InstantAuditView'), shell.indexOf('/>', shell.indexOf('<InstantAuditView')));
    expect(mount).toContain('showTour={false}');
    const view = readFileSync('components/audit/InstantAuditView.tsx', 'utf8');
    expect(view).toContain('{showTour && <FirstRunTour');
    expect(view).not.toMatch(/^s*<FirstRunTour /m);
  });
});

describe('Orbit in production (owner turned it on 2026-12-10)', () => {
  // ORBIT_SHELL left the preprod gate list in its own change. This pins what production runs
  // instead: on, for accounts from a fixed start day, with the local default still off.
  const wrangler = parseJsonc(readFileSync('wrangler.jsonc', 'utf8')) as {
    vars: Record<string, string>;
    env: { production: { vars: Record<string, string> }; staging: { vars: Record<string, string> } };
  };
  it('production health reports Orbit on from 2026-12-10, so older accounts keep the classic app', () => {
    expect(orbitShellHealth(wrangler.env.production.vars)).toEqual({ enabled: true, since: '2026-12-10', stage: false, telegram: false, android: false, rules: false });
  });
  it('keeps the local default off and staging on, and Orbit off the gated list', () => {
    expect(orbitShellHealth(wrangler.vars)).toEqual({ enabled: false, since: null, stage: false, telegram: false, android: false, rules: false });
    expect(orbitShellHealth(wrangler.env.staging.vars).enabled).toBe(true);
    expect(PREPROD_GATED_FLAGS as readonly string[]).not.toContain('ORBIT_SHELL');
  });
});
