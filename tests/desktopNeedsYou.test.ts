import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

// A tiny hook runner (the repo has no DOM test library): enough of useRef and useEffect to run
// the bridge hook through renders, dependency changes and unmount.
const harness = vi.hoisted(() => {
  const h = {
    slots: [] as { ref?: { current: unknown }; deps?: unknown[]; cleanup?: (() => void) | void }[],
    idx: 0,
    queue: [] as (() => void)[],
  };
  return h;
});
vi.mock('react', () => ({
  useRef: (init: unknown) => {
    const slot = (harness.slots[harness.idx] ??= { ref: { current: init } });
    harness.idx += 1;
    return slot.ref;
  },
  useEffect: (fn: () => (() => void) | void, deps: unknown[]) => {
    const i = harness.idx++;
    const prev = harness.slots[i];
    const changed = !prev || !prev.deps || deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps![k]));
    if (!changed) return;
    harness.queue.push(() => {
      const slot = (harness.slots[i] ??= {});
      if (typeof slot.cleanup === 'function') slot.cleanup();
      slot.deps = deps;
      slot.cleanup = fn();
    });
  },
}));

import {
  clearNeedsYou,
  focusAskInput,
  needsYouState,
  sendNeedsYou,
  useDesktopFocusAsk,
  useDesktopNeedsYou,
} from '../services/orbit/desktopBridge';
import { teammateForTool } from '../services/orbit/actionWording';
import type { ActionRequestRow } from '../components/orbit/useActionRequests';

// Called by the runner above, not by React: an alias keeps the hooks lint rule out of the harness.
const runHook = useDesktopNeedsYou;
const runFocusHook = useDesktopFocusAsk;

const require = createRequire(import.meta.url);
const needs = require('../electron/needsYou.cjs');
const integration = require('../electron/desktopIntegration.cjs');
const { readDesktopPrefs, writeDesktopPrefs, DEFAULTS } = require('../electron/desktopPrefs.cjs');
const { createShellPolicy } = require('../electron/security.cjs');

const item = (id = 'req-1') => ({ id, teammate: 'Fixer', actionType: 'Prepare a change to your website?' });
const stateOf = (ids: string[], extra: Record<string, unknown> = {}) => ({
  count: ids.length,
  items: ids.slice(0, 20).map((id) => item(id)),
  ids,
  ...extra,
});

describe('validateNeedsYou', () => {
  it('accepts a good payload and drops unknown fields', () => {
    const out = needs.validateNeedsYou({
      count: 1,
      extra: 'x',
      items: [{ ...item(), args: { secret: 'never' } }],
    });
    expect(out).toEqual({ count: 1, items: [item()], ids: [] });
  });

  it('accepts the bounds: 0 and 999, 20 items', () => {
    expect(needs.validateNeedsYou({ count: 0, items: [] })).toEqual({ count: 0, items: [], ids: [] });
    expect(needs.validateNeedsYou({ count: 999, items: Array.from({ length: 20 }, (_, i) => item(`r${i}`)) })).not.toBeNull();
  });

  it('rejects an oversized or non-integer count', () => {
    expect(needs.validateNeedsYou({ count: 1000, items: [] })).toBeNull();
    expect(needs.validateNeedsYou({ count: -1, items: [] })).toBeNull();
    expect(needs.validateNeedsYou({ count: 1.5, items: [] })).toBeNull();
    expect(needs.validateNeedsYou({ count: '3', items: [] })).toBeNull();
  });

  it('rejects more than 20 items', () => {
    const items = Array.from({ length: 21 }, (_, i) => item(`r${i}`));
    expect(needs.validateNeedsYou({ count: 21, items })).toBeNull();
  });

  it('accepts a count larger than the items (the 20 item cut)', () => {
    const out = needs.validateNeedsYou(stateOf(Array.from({ length: 30 }, (_, i) => `r${i}`)));
    expect(out.count).toBe(30);
    expect(out.items).toHaveLength(20);
    expect(out.ids).toHaveLength(30);
  });

  it('rejects more items or ids than the count', () => {
    expect(needs.validateNeedsYou({ count: 1, items: [item('a'), item('b')] })).toBeNull();
    expect(needs.validateNeedsYou({ count: 1, items: [], ids: ['a', 'b'] })).toBeNull();
    expect(needs.validateNeedsYou({ count: 1, items: [], ids: [5] })).toBeNull();
    expect(needs.validateNeedsYou({ count: 1, items: [], ids: 'a' })).toBeNull();
  });

  it('caps long strings and strips markup and control characters', () => {
    const out = needs.validateNeedsYou({
      count: 1,
      items: [{ id: 'a'.repeat(500), teammate: '<b>Fixer</b>\u0000\n', actionType: 'x'.repeat(500) }],
    });
    expect(out.items[0].id).toHaveLength(needs.MAX_ID_LENGTH);
    expect(out.items[0].actionType).toHaveLength(needs.MAX_LABEL_LENGTH);
    expect(out.items[0].teammate).toBe('b Fixer /b');
    for (const ch of ['<', '>', '\u0000']) expect(out.items[0].teammate.includes(ch)).toBe(false);
  });

  it('cuts on code points, never in the middle of a character', () => {
    const emoji = '\u{1F600}'.repeat(200);
    const out = needs.validateNeedsYou({ count: 1, items: [{ id: 'a', teammate: emoji, actionType: 'b' }] });
    expect(Array.from(out.items[0].teammate)).toHaveLength(needs.MAX_LABEL_LENGTH);
    expect(out.items[0].teammate).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it('rejects wrong types and empty strings', () => {
    expect(needs.validateNeedsYou(null)).toBeNull();
    expect(needs.validateNeedsYou('x')).toBeNull();
    expect(needs.validateNeedsYou([])).toBeNull();
    expect(needs.validateNeedsYou({ count: 1, items: 'nope' })).toBeNull();
    expect(needs.validateNeedsYou({ count: 1, items: [null] })).toBeNull();
    expect(needs.validateNeedsYou({ count: 1, items: [{ id: 5, teammate: 'a', actionType: 'b' }] })).toBeNull();
    expect(needs.validateNeedsYou({ count: 1, items: [{ id: '  ', teammate: 'a', actionType: 'b' }] })).toBeNull();
  });
});

describe('isMainWindowAppSender', () => {
  const policy = createShellPolicy({
    webappUrl: 'https://www.luminarasuite.com/?client=desktop',
    isDev: false,
    shellPageUrls: ['file:///app/electron/splash.html'],
  });
  const main = { id: 'main' };

  it('accepts the main window on the app origin', () => {
    const event = { sender: main, senderFrame: { url: 'https://www.luminarasuite.com/app' } };
    expect(needs.isMainWindowAppSender(event, main, policy)).toBe(true);
  });

  it('rejects another origin, the splash page, another window and a missing window', () => {
    expect(needs.isMainWindowAppSender({ sender: main, senderFrame: { url: 'https://evil.example/' } }, main, policy)).toBe(false);
    expect(needs.isMainWindowAppSender({ sender: main, senderFrame: { url: 'file:///app/electron/splash.html' } }, main, policy)).toBe(false);
    expect(needs.isMainWindowAppSender({ sender: {}, senderFrame: { url: 'https://www.luminarasuite.com/' } }, main, policy)).toBe(false);
    expect(needs.isMainWindowAppSender({ sender: main, senderFrame: { url: 'https://www.luminarasuite.com/' } }, null, policy)).toBe(false);
    expect(needs.isMainWindowAppSender({ sender: main, senderFrame: null }, main, policy)).toBe(false);
  });
});

describe('notification tracker', () => {
  it('stays silent for what existed on first load', () => {
    const t = needs.createNotificationTracker();
    expect(t.update([item('a'), item('b')])).toEqual([]);
  });

  it('announces a new id once and never again', () => {
    const t = needs.createNotificationTracker();
    t.update([item('a')]);
    expect(t.update([item('a'), item('b')]).map((i: { id: string }) => i.id)).toEqual(['b']);
    expect(t.update([item('a'), item('b')])).toEqual([]);
    expect(t.update([item('a')])).toEqual([]);
    expect(t.update([item('a'), item('b')])).toEqual([]);
  });

  it('does not announce an older request that slides into the 20 item window', () => {
    const t = needs.createNotificationTracker();
    const all = Array.from({ length: 25 }, (_, i) => `r${i}`);
    t.update(all.slice(0, 20).map((id) => item(id)), all);
    // r0 is answered: r20 (older, previously beyond the cut) slides into the labelled items.
    const rest = all.slice(1);
    expect(t.update(rest.slice(0, 20).map((id) => item(id)), rest)).toEqual([]);
  });

  it('treats the first state after reset as existing again', () => {
    const t = needs.createNotificationTracker();
    t.update([]);
    t.reset();
    expect(t.update([item('z')])).toEqual([]);
  });

  it('names only the teammate and the action wording', () => {
    const content = needs.notificationContent({ ...item(), args: { url: 'https://secret.example' } });
    expect(content).toEqual({ title: 'Fixer needs you', body: 'Prepare a change to your website?' });
    expect(JSON.stringify(content)).not.toContain('secret');
  });
});

describe('needs-you controller (the real wiring, with fakes)', () => {
  class FakeNotification {
    static shown: FakeNotification[] = [];
    static supported = true;
    handlers: Record<string, () => void> = {};
    constructor(public opts: { title: string; body: string }) {}
    on(name: string, cb: () => void) { this.handlers[name] = cb; }
    show() { FakeNotification.shown.push(this); }
  }
  const make = () => {
    const calls = { display: [] as number[], window: 0, page: [] as string[] };
    const controller = needs.createNeedsYouController({
      Notification: FakeNotification,
      isNotificationSupported: () => FakeNotification.supported,
      onDisplay: ({ count }: { count: number }) => calls.display.push(count),
      showWindow: () => { calls.window += 1; },
      sendToPage: (id: string) => calls.page.push(id),
    });
    return { controller, calls };
  };
  beforeEach(() => {
    FakeNotification.shown = [];
    FakeNotification.supported = true;
    needs.liveNotifications.clear();
  });

  it('does not notify on first load, notifies once for a new request, shows the count', () => {
    const { controller, calls } = make();
    controller.apply(stateOf(['a', 'b']));
    expect(FakeNotification.shown).toHaveLength(0);
    controller.apply(stateOf(['c', 'a', 'b']));
    controller.apply(stateOf(['c', 'a', 'b']));
    expect(FakeNotification.shown).toHaveLength(1);
    expect(FakeNotification.shown[0].opts).toEqual({ title: 'Fixer needs you', body: 'Prepare a change to your website?', silent: false });
    expect(calls.display).toEqual([2, 3, 3]);
  });

  it('shows at most 3 individual notifications then one summary, and marks every id seen', () => {
    const { controller } = make();
    controller.apply(stateOf([]));
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    controller.apply(stateOf(ids));
    expect(FakeNotification.shown).toHaveLength(4);
    expect(FakeNotification.shown[3].opts.body).toBe('3 more approvals need you');
    controller.apply(stateOf(ids));
    expect(FakeNotification.shown).toHaveLength(4);
  });

  it('is silent when notifications are not supported', () => {
    FakeNotification.supported = false;
    const { controller } = make();
    controller.apply(stateOf([]));
    controller.apply(stateOf(['a']));
    expect(FakeNotification.shown).toHaveLength(0);
  });

  it('keeps notifications referenced until clicked, closed or failed', () => {
    const { controller } = make();
    controller.apply(stateOf([]));
    controller.apply(stateOf(['a', 'b', 'c']));
    expect(needs.liveNotifications.size).toBe(3);
    const [first, second, third] = FakeNotification.shown;
    first.handlers.click();
    second.handlers.close();
    third.handlers.failed();
    expect(needs.liveNotifications.size).toBe(0);
  });

  it('a click shows the window and delivers the approval id once the page is up', () => {
    const { controller, calls } = make();
    controller.apply(stateOf([]));
    controller.apply(stateOf(['a']));
    FakeNotification.shown[0].handlers.click();
    expect(calls.window).toBe(1);
    expect(calls.page).toEqual(['a']);
  });

  it('queues the id while the page is not loaded and delivers it once, after the page reports', () => {
    const { controller, calls } = make();
    controller.apply(stateOf([]));
    controller.apply(stateOf(['a']));
    const click = FakeNotification.shown[0].handlers.click;
    controller.clear(); // the window was closed and is being recreated
    click();
    expect(calls.window).toBe(1);
    expect(calls.page).toEqual([]);
    controller.apply(stateOf(['a']));
    expect(calls.page).toEqual(['a']);
    controller.apply(stateOf(['a']));
    expect(calls.page).toEqual(['a']);
  });

  it('a summary click opens the window without an approval', () => {
    const { controller, calls } = make();
    controller.apply(stateOf([]));
    controller.apply(stateOf(['a', 'b', 'c', 'd', 'e']));
    FakeNotification.shown[3].handlers.click();
    expect(calls.window).toBe(1);
    expect(calls.page).toEqual([]);
  });

  it('a route change inside the page does not reset; a real load clears the tray and starts over', () => {
    const { controller, calls } = make();
    controller.apply(stateOf(['a']));
    expect(controller.navigated({ isMainFrame: true, isInPlace: true })).toBe(false);
    expect(controller.navigated({ isMainFrame: false, isInPlace: false })).toBe(false);
    controller.apply(stateOf(['a', 'b']));
    expect(FakeNotification.shown).toHaveLength(1);
    expect(controller.navigated({ isMainFrame: true, isInPlace: false })).toBe(true);
    expect(calls.display.at(-1)).toBe(0);
    expect(controller.getState().count).toBe(0);
    controller.apply(stateOf(['a', 'b']));
    expect(FakeNotification.shown).toHaveLength(1);
  });

  it('sign-out empties the tray, and a second account does not get its approvals announced', () => {
    const { controller, calls } = make();
    controller.apply(stateOf(['a', 'b', 'c']));
    controller.clear();
    expect(calls.display.at(-1)).toBe(0);
    controller.apply(stateOf(['x', 'y']));
    expect(FakeNotification.shown).toHaveLength(0);
    expect(calls.display.at(-1)).toBe(2);
  });

  it('shouldResetOnNavigation only for a real main-frame load', () => {
    expect(needs.shouldResetOnNavigation({ isMainFrame: true, isInPlace: false })).toBe(true);
    expect(needs.shouldResetOnNavigation({ isMainFrame: true, isInPlace: true })).toBe(false);
    expect(needs.shouldResetOnNavigation({ isMainFrame: false, isInPlace: false })).toBe(false);
  });
});

describe('tray template and labels', () => {
  it('shows the count and the required entries', () => {
    expect(needs.trayTooltip(0)).toContain('Nothing needs you');
    expect(needs.trayTooltip(1)).toContain('1 approval needs you');
    expect(needs.trayTooltip(3)).toContain('3 approvals need you');
    const handlers = { show: vi.fn(), setLaunchAtLogin: vi.fn(), quit: vi.fn() };
    const tpl = needs.buildTrayTemplate({ count: 2, launchAtLogin: false, extra: [{ label: 'Help' }], handlers });
    const labels = tpl.map((t: { label?: string }) => t.label);
    expect(labels).toEqual(expect.arrayContaining(['2 approvals need you', 'Open Luminara', 'Launch at login', 'Quit']));
    expect(labels).not.toContain('Ask Luminara');
    const login = tpl.find((t: { label?: string }) => t.label === 'Launch at login');
    expect(login.type).toBe('checkbox');
    expect(login.checked).toBe(false);
    login.click({ checked: true });
    expect(handlers.setLaunchAtLogin).toHaveBeenCalledWith(true);
  });
});

describe('launch at login', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('is off by default and persists', () => {
    const dir = mkdtempSync(join(tmpdir(), 'luminara-login-'));
    dirs.push(dir);
    expect(DEFAULTS.launchAtLogin).toBe(false);
    expect(readDesktopPrefs(dir).launchAtLogin).toBe(false);
    expect(writeDesktopPrefs(dir, { launchAtLogin: true }).launchAtLogin).toBe(true);
    expect(readDesktopPrefs(dir).launchAtLogin).toBe(true);
    expect(readDesktopPrefs(dir).autoUpdateEnabled).toBe(true);
    expect(writeDesktopPrefs(dir, { autoUpdateEnabled: false }).launchAtLogin).toBe(true);
  });

  it('treats anything but true as off', () => {
    const dir = mkdtempSync(join(tmpdir(), 'luminara-login-'));
    dirs.push(dir);
    expect(writeDesktopPrefs(dir, { launchAtLogin: 'yes' as unknown as boolean }).launchAtLogin).toBe(false);
  });

  it('writes the OS setting only for a packaged app', () => {
    const app = { setLoginItemSettings: vi.fn() };
    expect(integration.applyLaunchAtLogin({ app, enabled: true, packaged: false })).toBe(false);
    expect(app.setLoginItemSettings).not.toHaveBeenCalled();
    expect(integration.applyLaunchAtLogin({ app, enabled: true, packaged: true })).toBe(true);
    expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true });
    expect(integration.applyLaunchAtLogin({ app, enabled: false, packaged: true })).toBe(true);
    expect(app.setLoginItemSettings).toHaveBeenLastCalledWith({ openAtLogin: false });
  });

  it('survives a platform that throws', () => {
    const log = vi.fn();
    const app = { setLoginItemSettings: () => { throw new Error('nope'); } };
    expect(integration.applyLaunchAtLogin({ app, enabled: true, packaged: true, log })).toBe(false);
    expect(log).toHaveBeenCalled();
  });

  it('a toggle saves then applies and returns the new value', () => {
    const save = vi.fn();
    const apply = vi.fn();
    expect(integration.toggleLaunchAtLogin({ enabled: true, current: false, save, apply })).toBe(true);
    expect(save).toHaveBeenCalledWith(true);
    expect(apply).toHaveBeenCalledWith(true);
  });

  it('a failed save changes nothing and keeps showing what is stored', () => {
    const apply = vi.fn();
    const log = vi.fn();
    const save = () => { throw new Error('disk full'); };
    expect(integration.toggleLaunchAtLogin({ enabled: true, current: false, save, apply, log })).toBe(false);
    expect(integration.toggleLaunchAtLogin({ enabled: false, current: true, save, apply, log })).toBe(true);
    expect(apply).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(2);
  });
});

describe('global shortcut', () => {
  it('registers the constant accelerator and runs the handler', () => {
    const onTrigger = vi.fn();
    const globalShortcut = { register: vi.fn((_a: string, cb: () => void) => { cb(); return true; }), unregisterAll: vi.fn() };
    expect(integration.registerAskShortcut({ globalShortcut, onTrigger })).toBe(true);
    expect(globalShortcut.register).toHaveBeenCalledWith(integration.ASK_SHORTCUT, onTrigger);
    expect(onTrigger).toHaveBeenCalled();
    integration.unregisterAllShortcuts({ globalShortcut });
    expect(globalShortcut.unregisterAll).toHaveBeenCalled();
  });

  it('logs quietly when the shortcut is taken or registration throws', () => {
    const log = vi.fn();
    const taken = { register: () => false };
    expect(integration.registerAskShortcut({ globalShortcut: taken, onTrigger: vi.fn(), log })).toBe(false);
    const broken = { register: () => { throw new Error('boom'); } };
    expect(integration.registerAskShortcut({ globalShortcut: broken, onTrigger: vi.fn(), log })).toBe(false);
    expect(log).toHaveBeenCalledTimes(2);
    expect(() => integration.unregisterAllShortcuts({ globalShortcut: { unregisterAll: () => { throw new Error('x'); } } })).not.toThrow();
  });
});

describe('web desktop bridge', () => {
  const row = (id: string, tool = 'prepare_cms_mcp_call'): ActionRequestRow => ({
    id, project_id: 'p', tool_name: tool, status: 'pending', kind: 'tool', expires_at: Date.now() + 1e6, created_at: 0,
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is a no-op without window.luminaraDesktop', () => {
    vi.stubGlobal('window', {});
    expect(() => sendNeedsYou([row('a')])).not.toThrow();
    expect(() => clearNeedsYou()).not.toThrow();
  });

  it('is a no-op outside a browser', () => {
    vi.stubGlobal('window', undefined);
    expect(() => sendNeedsYou([row('a')])).not.toThrow();
  });

  it('sends only ids, teammate and the Orbit action wording', () => {
    const setNeedsYou = vi.fn(() => Promise.resolve());
    vi.stubGlobal('window', { luminaraDesktop: { setNeedsYou } });
    sendNeedsYou([row('a'), row('b', 'browse_goal')]);
    expect(setNeedsYou).toHaveBeenCalledWith({
      count: 2,
      items: [
        { id: 'a', teammate: 'Fixer', actionType: 'Prepare a change to your website?' },
        { id: 'b', teammate: 'Auditor', actionType: 'Let the hosted browser carry out a goal on your site?' },
      ],
      ids: ['a', 'b'],
    });
  });

  it('survives a bridge that throws or rejects', () => {
    vi.stubGlobal('window', { luminaraDesktop: { setNeedsYou: () => { throw new Error('x'); } } });
    expect(() => sendNeedsYou([row('a')])).not.toThrow();
    vi.stubGlobal('window', { luminaraDesktop: { setNeedsYou: () => Promise.reject(new Error('x')) } });
    expect(() => sendNeedsYou([row('a')])).not.toThrow();
  });

  it('sends what the desktop accepts: 20 labels, every id, a valid payload', () => {
    const many = Array.from({ length: 30 }, (_, i) => row(`r${i}`));
    const state = needsYouState(many);
    expect(state.items).toHaveLength(20);
    expect(state.ids).toHaveLength(30);
    expect(state.count).toBe(30);
    expect(needs.validateNeedsYou(state)).not.toBeNull();
    expect(teammateForTool('other')).toBe('Luminara');
  });
});

describe('useDesktopNeedsYou', () => {
  const row = (id: string): ActionRequestRow => ({
    id, project_id: 'p', tool_name: 'prepare_cms_mcp_call', status: 'pending', kind: 'tool', expires_at: Date.now() + 1e6, created_at: 0,
  });
  let api: { setNeedsYou: ReturnType<typeof vi.fn>; clearNeedsYou: ReturnType<typeof vi.fn>; onOpenApproval: ReturnType<typeof vi.fn> };
  let openHandler: ((id: string) => void) | null;

  const render = (inbox: { open: ActionRequestRow[]; state: string }, onOpen: (id: string) => void = () => undefined) => {
    harness.idx = 0;
    harness.queue = [];
    runHook(inbox, onOpen);
    for (const run of harness.queue) run();
  };
  const unmount = () => {
    for (const slot of harness.slots) if (typeof slot?.cleanup === 'function') slot.cleanup();
  };

  beforeEach(() => {
    harness.slots = [];
    openHandler = null;
    api = {
      setNeedsYou: vi.fn(() => Promise.resolve()),
      clearNeedsYou: vi.fn(() => Promise.resolve()),
      onOpenApproval: vi.fn((cb: (id: string) => void) => { openHandler = cb; return () => { openHandler = null; }; }),
    };
    vi.stubGlobal('window', { luminaraDesktop: api });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends nothing until the Inbox has loaded', () => {
    render({ open: [], state: 'loading' });
    expect(api.setNeedsYou).not.toHaveBeenCalled();
  });

  it('sends once when re-rendered with equal data in a fresh array', () => {
    render({ open: [row('a')], state: 'ready' });
    render({ open: [row('a')], state: 'ready' });
    render({ open: [row('a')], state: 'ready' });
    expect(api.setNeedsYou).toHaveBeenCalledTimes(1);
  });

  it('sends again when the data changes', () => {
    render({ open: [row('a')], state: 'ready' });
    render({ open: [row('a'), row('b')], state: 'ready' });
    expect(api.setNeedsYou).toHaveBeenCalledTimes(2);
  });

  it('clears when the Inbox stops being ready and sends again when it is back', () => {
    render({ open: [row('a')], state: 'ready' });
    render({ open: [], state: 'idle' });
    expect(api.clearNeedsYou).toHaveBeenCalledTimes(1);
    render({ open: [row('z')], state: 'ready' });
    expect(api.setNeedsYou).toHaveBeenCalledTimes(2);
  });

  it('does not clear on unmount when it never reported', () => {
    render({ open: [], state: 'loading' });
    unmount();
    expect(api.clearNeedsYou).not.toHaveBeenCalled();
  });

  it('clears on unmount', () => {
    render({ open: [row('a')], state: 'ready' });
    unmount();
    expect(api.clearNeedsYou).toHaveBeenCalledTimes(1);
  });

  it('passes a notification click to the latest callback, and stops listening on unmount', () => {
    const first = vi.fn();
    const second = vi.fn();
    render({ open: [], state: 'ready' }, first);
    render({ open: [], state: 'ready' }, second);
    expect(api.onOpenApproval).toHaveBeenCalledTimes(1);
    openHandler?.('a');
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('a');
    unmount();
    expect(openHandler).toBeNull();
  });
});

describe('useDesktopFocusAsk and focusAskInput', () => {
  beforeEach(() => {
    harness.slots = [];
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const render = (cb: () => void) => {
    harness.idx = 0;
    harness.queue = [];
    runFocusHook(cb);
    for (const run of harness.queue) run();
  };

  it('registers once, calls the latest callback, and removes the listener on unmount', () => {
    let handler: (() => void) | null = null;
    const onFocusAsk = vi.fn((cb: () => void) => { handler = cb; return () => { handler = null; }; });
    vi.stubGlobal('window', { luminaraDesktop: { onFocusAsk } });
    const first = vi.fn();
    const second = vi.fn();
    render(first);
    render(second);
    expect(onFocusAsk).toHaveBeenCalledTimes(1);
    handler?.();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    for (const slot of harness.slots) if (typeof slot?.cleanup === 'function') slot.cleanup();
    expect(handler).toBeNull();
  });

  it('does nothing without the desktop bridge', () => {
    vi.stubGlobal('window', {});
    expect(() => render(() => undefined)).not.toThrow();
  });

  it('focuses the first Orbit text field and does nothing when there is none', () => {
    const focus = vi.fn();
    const querySelector = vi.fn((selector: string) => (selector.includes('.ob-app') ? { focus } : null));
    vi.stubGlobal('document', { querySelector });
    focusAskInput();
    expect(querySelector.mock.calls[0][0]).toBe('.ob-app input[type="text"], .ob-app input[type="url"], .ob-app textarea');
    expect(focus).toHaveBeenCalledTimes(1);
    vi.stubGlobal('document', { querySelector: () => null });
    expect(() => focusAskInput()).not.toThrow();
    vi.stubGlobal('document', undefined);
    expect(() => focusAskInput()).not.toThrow();
  });
});
