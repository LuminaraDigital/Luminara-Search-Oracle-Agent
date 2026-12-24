/**
 * Orbit below wide screens (stage only): the Work panel is a one-line strip that opens a sheet,
 * the account actions sit behind one button, and the command bar's moves hide until wanted.
 * With the stage flag off the shell keeps the TM1 layout.
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NARROW_QUERY } from '../components/orbit/orbitLayout';
import { stripWords } from '../components/orbit/WorkSheet';

vi.mock('../components/orbit/useActionRequests', () => ({
  useActionRequests: () => ({ open: [], state: 'ready', refresh: async () => {} }),
  isOpen: () => true,
}));
afterEach(() => { vi.unstubAllGlobals(); });

const read = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const stageCss = read('components/orbit/orbitStage.css');

/** A browser window whose width is on one side of the Work panel breakpoint. */
function stubWidth(narrow: boolean) {
  vi.stubGlobal('window', {
    matchMedia: (query: string) => ({ matches: query === NARROW_QUERY && narrow, addEventListener() {}, removeEventListener() {} }),
  });
}

async function renderShell(props: { stage?: boolean; inTelegram?: boolean; initialAuditUrl?: string } = {}) {
  const { OrbitShell } = await import('../components/orbit/OrbitShell');
  return renderToStaticMarkup(createElement(OrbitShell, {
    dna: null, accountLabel: null, onOpenClassic: () => {}, onLeaveOrbit: () => {}, onSignOut: () => {}, ...props,
  }));
}

describe('the Work panel below wide screens', () => {
  it('is a sheet, not a docked row, and no strip shows while nothing runs', async () => {
    stubWidth(true);
    const html = await renderShell({ stage: true });
    expect(html).toContain('<dialog id="ob-work-sheet" class="ob-sheet"');
    expect(html).not.toContain('<aside class="ob-work');
    expect(html).not.toContain('ob-strip');
    // Closed, the sheet holds only its way out: the panel's words are drawn when it opens.
    const sheet = html.slice(html.indexOf('<dialog'), html.indexOf('</dialog>'));
    expect(sheet).toContain('>Close</button>');
    expect(sheet).toContain('aria-labelledby="ob-work-title"');
    expect(sheet).not.toContain('Watch it work');
  });

  it('the sheet draws its body only while open, so nothing in a closed sheet types or announces', async () => {
    const { WorkSheet } = await import('../components/orbit/WorkSheet');
    const sheet = (open: boolean) => renderToStaticMarkup(createElement(WorkSheet, { open, onClose: () => {}, opener: { current: null } }, 'the panel body'));
    expect(sheet(true)).toContain('<div class="ob-sheet-body">the panel body</div>');
    expect(sheet(false)).toContain('<div class="ob-sheet-body"></div>');
  });

  it('stays docked beside the page on a wide screen', async () => {
    stubWidth(false);
    const html = await renderShell({ stage: true });
    expect(html).toContain('<aside class="ob-work ob-work--idle"');
    expect(html).not.toContain('<dialog');
  });

  it('with the stage flag off the panel is the TM1 panel at every width', async () => {
    stubWidth(true);
    const html = await renderShell({ stage: false });
    expect(html).toContain('<aside class="ob-work ob-work--idle"');
    for (const piece of ['<dialog', 'ob-strip', 'ob-account-btn']) expect(html, piece).not.toContain(piece);
  });

  it('the strip says how the run stands in one line and opens the sheet', async () => {
    expect(stripWords('running', 'acme.com', 2)).toEqual({ text: 'Auditing acme.com', detail: '2 of 4 steps', action: 'Watch' });
    expect(stripWords('report', 'acme.com', 4)).toEqual({ text: 'Report ready for acme.com', detail: null, action: 'See the work' });
    expect(stripWords('no_report', 'acme.com', 1).text).toBe('No report for acme.com this time');
    const { LiveStrip } = await import('../components/orbit/WorkSheet');
    const html = renderToStaticMarkup(createElement(LiveStrip, { phase: 'running', host: 'acme.com', stepsDone: 2, open: false, onOpen: () => {}, buttonRef: null }));
    expect(html).toMatch(/^<button type="button" class="ob-strip" aria-haspopup="dialog" aria-expanded="false" aria-controls="ob-work-sheet">/);
    expect(html).toContain('Auditing acme.com');
    expect(html).toContain('2 of 4 steps');
    // With the panel out of the page, the strip's line is the one a screen reader hears change.
    expect(html).toContain('<span class="ob-strip-text" aria-live="polite">');
    // The mark on the strip is a still one: it carries no character class for the motion rules to match.
    expect(html).not.toMatch(/ob-crew--(auditor|fixer|coach)/);
  });

  it('the shell shows the strip only for an audit that is running or has ended', () => {
    const shell = read('components/orbit/OrbitShell.tsx');
    expect(shell).toContain("{narrow && audit && phase !== 'idle' && (");
    expect(shell).toContain('useNarrow(stage)');
    // Back on a wide screen the sheet state is cleared, so it cannot reopen by itself on the next resize.
    expect(shell).toMatch(/useEffect\(\(\) => \{\s*if \(!narrow\) setWorkOpen\(false\);\s*\}, \[narrow\]\);/);
    // Focus goes back on close: to what had it when the sheet opened, else the strip (a pressed button
    // may never have taken focus), else the command field.
    const sheet = read('components/orbit/WorkSheet.tsx');
    expect(sheet).toContain('focusBackTarget([cameFrom.current, opener.current, document.getElementById(COMMAND_INPUT_ID)])?.focus();');
    expect(shell).toContain('opener={strip}');
    expect(shell).toContain('buttonRef={strip}');
  });

  it('closing the sheet never drops focus: with no strip and the chip hidden again, the command field takes it', async () => {
    const { focusBackTarget } = await import('../components/orbit/WorkSheet');
    const el = (name: string, connected: boolean, showing: boolean) => ({ name, isConnected: connected, getClientRects: () => ({ length: showing ? 1 : 0 }), focus: () => {} }) as never;
    const pick = (...list: unknown[]) => (focusBackTarget(list as never) as { name: string } | null)?.name ?? null;
    const field = el('command field', true, true);
    // The Watch chip opened it with no audit on the page: no strip, and the chip is hidden once the field lost focus.
    expect(pick(el('chip', true, false), null, field)).toBe('command field');
    // A chip that is still showing, or the strip, gets focus back before the field does.
    expect(pick(el('chip', true, true), el('strip', true, true), field)).toBe('chip');
    expect(pick(null, el('strip', true, true), field)).toBe('strip');
    // Something that left the page is skipped.
    expect(pick(el('gone', false, true), null, field)).toBe('command field');
    expect(pick(null, null, null)).toBeNull();
    const sheet = read('components/orbit/WorkSheet.tsx');
    expect(sheet).toContain('cameFrom.current = active instanceof HTMLElement && active !== document.body ? active : null;');
    expect(read('components/orbit/CommandBar.tsx')).toContain('id={COMMAND_INPUT_ID}');
  });

  it('a sheet that is open when the screen widens hands focus back the way a normal close does', () => {
    // Past 1279px the shell draws the docked panel in place of the sheet, so the sheet leaves the page
    // while open. Leaving must not drop focus on the page body.
    const sheet = read('components/orbit/WorkSheet.tsx');
    const back = 'focusBackTarget([cameFrom.current, opener.current, document.getElementById(COMMAND_INPUT_ID)])?.focus();';
    expect(sheet).toContain(`const handBack = useCallback(() => {\n    ${back}\n  }, [opener]);`);
    // One way back for both paths: the close, and leaving the page while open.
    expect(sheet.split(back)).toHaveLength(2);
    expect(sheet).toMatch(/else el\.removeAttribute\('open'\);\s*handBack\(\);/);
    expect(sheet).toMatch(/useEffect\(\(\) => \(\) => \{\s*if \(openNow\.current\) handBack\(\);\s*\}, \[handBack\]\);/);
    expect(sheet).toContain('openNow.current = open;');
  });

  it('only a press on the dimmed page closes the sheet: its own padding is still the sheet', async () => {
    const { outsideBox } = await import('../components/orbit/WorkSheet');
    const box = { left: 0, right: 375, top: 200, bottom: 812 };
    expect(outsideBox({ clientX: 180, clientY: 100 }, box)).toBe(true);
    // Telegram's safe-area padding at the sheet's left edge is inside the box.
    expect(outsideBox({ clientX: 4, clientY: 500 }, box)).toBe(false);
    expect(outsideBox({ clientX: 371, clientY: 805 }, box)).toBe(false);
    const drawer = { left: 955, right: 1375, top: 0, bottom: 800 };
    expect(outsideBox({ clientX: 300, clientY: 400 }, drawer)).toBe(true);
    const sheet = read('components/orbit/WorkSheet.tsx');
    expect(sheet).toContain('onPointerDown={(e) => { pressedOutside.current = e.target === e.currentTarget && outsideBox(e, e.currentTarget.getBoundingClientRect()); }}');
    expect(sheet).toContain('onClick={(e) => { if (pressedOutside.current && e.target === e.currentTarget && outsideBox(e, e.currentTarget.getBoundingClientRect())) onClose(); }}');
  });

  it('layout rules: one strip row above the page, a sheet on phones, a side drawer from 640px, no docked row', () => {
    expect(NARROW_QUERY).toBe('(max-width: 1279px)');
    expect(stageCss).toMatch(/@media \(max-width: 1279px\) \{\s*\.ob-app--stage \{[^}]*grid-template-areas: 'rail strip' 'rail main';/);
    expect(stageCss).toMatch(/\.ob-strip \{[^}]*min-height: 48px;/);
    expect(stageCss).toMatch(/\.ob-sheet \{[^}]*position: fixed; inset: auto 0 0 0;/);
    expect(stageCss).toMatch(/@media \(min-width: 640px\) \{\s*\.ob-app--stage:not\(\.ob-app--tg\) \.ob-sheet \{ inset: 0 0 0 auto;/);
    // A closed sheet is never drawn, with or without the browser's own dialog rule.
    expect(stageCss).toContain('.ob-sheet:not([open]) { display: none; }');
    expect(stageCss).not.toContain('ob-work--forced');
  });

  it('Esc closes the sheet through the shell state, and its animation moves it without hiding it', () => {
    // The browser's own close event can arrive a frame late; the shell must not be left thinking the sheet is open.
    expect(read('components/orbit/WorkSheet.tsx')).toContain('onCancel={(e) => { e.preventDefault(); onClose(); }}');
    for (const name of ['ob-sheet-up', 'ob-sheet-side']) {
      expect(stageCss.match(new RegExp(`@keyframes ${name} \\{[^@]*`))?.[0], name).not.toContain('opacity');
    }
  });

  it('inside Telegram the sheet clears the bars and the home indicator', () => {
    const tg = read('components/orbit/orbitTelegram.css');
    expect(tg).toMatch(/\.ob-app--tg \.ob-sheet-body \{\s*padding-bottom: calc\(24px \+ var\(--tg-viewport-safe-area-inset-bottom/);
    expect(tg).toMatch(/\.ob-app--tg \.ob-sheet \{\s*max-height: calc\(86dvh - var\(--tg-viewport-safe-area-inset-top/);
    for (const side of ['left', 'right']) {
      expect(tg, side).toMatch(new RegExp(`\\.ob-app--tg \\.ob-sheet \\{[^}]*padding-${side}: calc\\(var\\(--tg-viewport-safe-area-inset-${side}`));
    }
  });
});

describe('the top bar is one row', () => {
  it('the account actions sit behind one Account button, and Calm mode is still a real switch', async () => {
    const html = await renderShell({ stage: true });
    expect(html.match(/class="ob-btn ob-account-btn"/g)).toHaveLength(1);
    expect(html).toContain('aria-expanded="false" aria-controls="ob-account-actions">Account</button>');
    const actions = html.slice(html.indexOf('id="ob-account-actions"'), html.indexOf('</aside>'));
    expect(actions).toMatch(/<button type="button" role="switch" aria-checked="false" class="ob-link ob-calm">Calm mode: off<\/button>/);
    expect(actions).not.toContain('Switch to classic');
    for (const label of ['All tools', 'Log out']) expect(actions, label).toContain(`>${label}</button>`);
    // Closed is the starting state: nothing marks the list as open.
    expect(html).not.toContain('ob-account-actions--open');
  });

  it('on a phone the bar does not wrap and the list shows only when opened; in the side rail it is simply listed', () => {
    const phone = stageCss.slice(stageCss.indexOf('@media (max-width: 1023px)'));
    expect(phone).toMatch(/\.ob-app--stage \.ob-rail \{[^}]*flex-wrap: nowrap; min-height: 48px;/);
    expect(phone).toMatch(/\.ob-account-actions \{ display: none;/);
    expect(phone).toContain('.ob-account-actions--open { display: flex; }');
    expect(stageCss).toContain('.ob-account-menu, .ob-account-actions { display: contents; }');
    expect(stageCss).toContain('.ob-account-btn { display: none; }');
  });

  it('between phone and desktop the places move into the top bar, except inside Telegram', () => {
    expect(stageCss).toMatch(/@media \(min-width: 640px\) and \(max-width: 1023px\) \{\s*\.ob-app--stage:not\(\.ob-app--tg\) \.ob-rail \.ob-nav \{ display: flex;/);
    expect(stageCss).toContain('.ob-app--stage:not(.ob-app--tg) .ob-tabbar { display: none; }');
  });
});

describe('command bar moves', () => {
  const bar = async (firstRun: boolean) => {
    const { CommandBar } = await import('../components/orbit/CommandBar');
    return renderToStaticMarkup(createElement(CommandBar, { firstRun, busyHost: null, onAudit: () => {}, onFix: () => {}, onPlan: () => {}, onWatch: () => {} }));
  };

  it('stay on show before the first audit, and after it only while the bar has focus', async () => {
    expect(await bar(true)).toContain('class="ob-command ob-command--first"');
    expect(await bar(false)).toContain('class="ob-command"');
    expect(stageCss).toContain('.ob-command:not(.ob-command--first):not(:focus-within) .ob-chips { display: none; }');
  });

  it('offers a site review with direct access to the agent list at startup', async () => {
    const html = await renderShell({ stage: true });
    expect(html).toContain('ob-command--first');
    expect(html).toContain('Agent chats');
    expect(html).toContain('Site review');
  });
});

describe('one place for a website', () => {
  const textInputs = (html: string) => html.match(/<input[^>]*type="text"[^>]*>/g) ?? [];

  it('first run with the stage on: exactly one text input, and it is the command bar as the audit field', async () => {
    const html = await renderShell({ stage: true });
    expect(textInputs(html)).toHaveLength(1);
    expect(textInputs(html)[0]).toContain('id="ob-command-input"');
    expect(textInputs(html)[0]).toContain('placeholder="example.com"');
    expect(html).not.toContain('id="ob-site"');
    expect(html).not.toContain('ob-start');
    // A visible label, one primary button, and the words are said once.
    expect(html).toContain('<label for="ob-command-input" class="ob-serif ob-command-label">Website</label>');
    expect(html.match(/>Website<\/label>/g)).toHaveLength(1);
    expect(html.match(/>Start the audit<\/button>/g)).toHaveLength(1);
    // What the audit does is still said once, and the field points at it.
    expect(html.match(/Check what search engines can read/g)).toHaveLength(1);
    expect(textInputs(html)[0]).toContain('aria-describedby="ob-command-hint"');
  });

  it('with the stage off the website typed before is still in the box after "Audit another site"', async () => {
    // The form leaves the screen while an audit is on it. What it holds belongs to Home, which stays.
    const { StartForm } = await import('../components/orbit/ClassicHome');
    const form = { site: 'acme.com', setSite: () => {}, problem: 'Enter a public website.', submit: () => {} };
    const html = renderToStaticMarkup(createElement(StartForm, { form }));
    expect(html).toMatch(/<input[^>]*id="ob-site"[^>]*value="acme\.com"/);
    expect(html).toContain('<p id="ob-site-problem" class="ob-warn" role="alert">Enter a public website.</p>');
    const home = read('components/orbit/ClassicHome.tsx');
    const formSource = home.slice(home.indexOf('export const StartForm'), home.indexOf('export const ClassicHome'));
    expect(formSource).not.toContain('useState');
    const shell = read('components/orbit/OrbitShell.tsx');
    const homeSource = shell.slice(shell.indexOf('export const Home'));
    expect(homeSource).toContain('const startForm = useStartForm(initialUrl, onStart);');
    expect(homeSource).toContain('{!audit && !stage && <StartForm form={startForm} />}');
  });

  it('with the stage off the Home form is still the one input (there is no command bar)', async () => {
    const html = await renderShell({ stage: false });
    expect(textInputs(html)).toHaveLength(1);
    expect(textInputs(html)[0]).toContain('id="ob-site"');
    expect(html).toContain('>Start the audit</button>');
  });

  it('a site carried by a bot link lands in whichever field is the audit field', async () => {
    expect(textInputs(await renderShell({ stage: true, initialAuditUrl: 'acme.com' }))[0]).toContain('value="acme.com"');
    expect(textInputs(await renderShell({ stage: false, initialAuditUrl: 'acme.com' }))[0]).toContain('value="acme.com"');
  });

  it('after the first audit the bar is the command bar again', async () => {
    const { CommandBar } = await import('../components/orbit/CommandBar');
    const html = renderToStaticMarkup(createElement(CommandBar, { firstRun: false, busyHost: null, onAudit: () => {}, onFix: () => {}, onPlan: () => {}, onWatch: () => {} }));
    expect(html).toContain('placeholder="Paste a website, or pick a move"');
    expect(html).toContain('>Send</button>');
    expect(html).toContain('<label for="ob-command-input" class="ob-sr">Tell Auditor what to do, or paste a website</label>');
    expect(html).not.toContain('ob-command-hint');
    // The moves come before the field here; at first run they follow it.
    expect(html.indexOf('ob-chips')).toBeLessThan(html.indexOf('ob-pill'));
    const first = renderToStaticMarkup(createElement(CommandBar, { firstRun: true, busyHost: null, onAudit: () => {}, onFix: () => {}, onPlan: () => {}, onWatch: () => {} }));
    expect(first.indexOf('ob-chips')).toBeGreaterThan(first.indexOf('ob-pill'));
  });

  it('one validation path: the shell no longer validates a website itself, and both fields use the same check', () => {
    expect(read('components/orbit/OrbitShell.tsx')).not.toContain('validateAuditTargetUrl');
    expect(read('components/orbit/orbitCommands.ts')).toContain('validateAuditTargetUrl(text)');
    expect(read('components/orbit/ClassicHome.tsx')).toContain('validateAuditTargetUrl(site.trim())');
  });
});
