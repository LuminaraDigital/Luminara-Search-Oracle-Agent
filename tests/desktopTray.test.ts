import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createDesktopTray } = require('../electron/tray.cjs');
const { ASK_SHORTCUT } = require('../electron/desktopIntegration.cjs');

type MenuItem = { label?: string; type?: string; checked?: boolean; click?: (item?: { checked: boolean }) => void };

function makeDeps(overrides: Record<string, unknown> = {}) {
  const log = { templates: [] as MenuItem[][], tooltips: [] as string[], badge: [] as number[], shown: 0, sent: [] as string[] };
  let registered: (() => void) | null = null;
  const trays: { destroyed: boolean; handlers: Record<string, () => void> }[] = [];
  let contents: { isDestroyed: () => boolean; getURL: () => string; send: (c: string, ...a: unknown[]) => void } | null = {
    isDestroyed: () => false,
    getURL: () => 'https://www.luminarasuite.com/app',
    send: (channel) => { log.sent.push(channel); },
  };
  let prefs = { launchAtLogin: false };
  const deps = {
    app: { isPackaged: true, setBadgeCount: (n: number) => log.badge.push(n), setLoginItemSettings: vi.fn() },
    Tray: class {
      state = { destroyed: false, handlers: {} as Record<string, () => void> };
      constructor() { trays.push(this.state); }
      setToolTip(t: string) { log.tooltips.push(t); }
      setContextMenu() {}
      on(name: string, cb: () => void) { this.state.handlers[name] = cb; }
      destroy() { this.state.destroyed = true; }
    },
    Menu: { buildFromTemplate: (tpl: MenuItem[]) => { log.templates.push(tpl); return {}; } },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true, resize: () => ({}) }), createEmpty: () => ({}) },
    Notification: class { static isSupported() { return true; } on() {} show() {} },
    globalShortcut: { register: vi.fn((_a: string, cb: () => void) => { registered = cb; return true; }), unregisterAll: vi.fn() },
    platform: 'win32',
    iconPath: (n: string) => n,
    externalItems: [],
    showMainWindow: () => { log.shown += 1; },
    getMainContents: () => contents,
    isAppUrl: (url: string) => url.startsWith('https://www.luminarasuite.com/'),
    onQuit: vi.fn(),
    readPrefs: () => prefs,
    writePrefs: (patch: { launchAtLogin: boolean }) => { prefs = { ...prefs, ...patch }; },
    ...overrides,
  };
  return {
    deps, log, trays,
    trigger: () => registered?.(),
    setContents: (c: typeof contents) => { contents = c; },
    prefs: () => prefs,
  };
}

describe('desktop tray factory', () => {
  let t: ReturnType<typeof makeDeps>;
  beforeEach(() => { t = makeDeps(); });

  it('the shortcut shows the window then sends one focus message', () => {
    const tray = createDesktopTray(t.deps);
    tray.start();
    expect(t.deps.globalShortcut.register).toHaveBeenCalledWith(ASK_SHORTCUT, expect.any(Function));
    t.trigger();
    expect(t.log.shown).toBe(1);
    expect(t.log.sent).toEqual(['desktop:focus-ask']);
  });

  it('shows the window but sends nothing when the window is gone', () => {
    const tray = createDesktopTray(t.deps);
    tray.start();
    t.setContents(null);
    // Showing a missing window opens a new one, which is still on its splash page.
    t.deps.showMainWindow = () => {
      t.log.shown += 1;
      t.setContents({ isDestroyed: () => false, getURL: () => 'https://www.luminarasuite.com/', send: (c) => { t.log.sent.push(c); } });
    };
    t.trigger();
    expect(t.log.shown).toBe(1);
    expect(t.log.sent).toEqual([]);
  });

  it('sends nothing to a destroyed window or to a page that is not the app', () => {
    const tray = createDesktopTray(t.deps);
    tray.start();
    t.setContents({ isDestroyed: () => true, getURL: () => 'https://www.luminarasuite.com/', send: () => { t.log.sent.push('x'); } });
    t.trigger();
    t.setContents({ isDestroyed: () => false, getURL: () => 'file:///app/electron/splash.html', send: () => { t.log.sent.push('x'); } });
    t.trigger();
    expect(t.log.sent).toEqual([]);
    expect(t.log.shown).toBe(2);
  });

  it('the tray menu has Open Luminara and no separate Ask item', () => {
    createDesktopTray(t.deps).start();
    const labels = t.log.templates.at(-1)!.map((i) => i.label);
    expect(labels).toContain('Open Luminara');
    expect(labels).not.toContain('Ask Luminara');
  });

  it('creates a tray on Windows and macOS only', () => {
    createDesktopTray(t.deps).start();
    expect(t.trays).toHaveLength(1);
    const linux = makeDeps({ platform: 'linux' });
    const lt = createDesktopTray(linux.deps);
    lt.start();
    expect(linux.trays).toHaveLength(0);
    expect(lt.hasTray()).toBe(false);
  });

  it('shows the count in the tooltip and as the macOS badge', () => {
    const mac = makeDeps({ platform: 'darwin' });
    const tray = createDesktopTray(mac.deps);
    tray.start();
    tray.controller.apply({ count: 3, items: [], ids: [] });
    expect(mac.log.tooltips.at(-1)).toContain('3 approvals need you');
    expect(mac.log.badge.at(-1)).toBe(3);
    tray.controller.clear();
    expect(mac.log.badge.at(-1)).toBe(0);
  });

  it('launch at login: read once at start, written only on a toggle', () => {
    const tray = createDesktopTray(t.deps);
    tray.start();
    expect(t.deps.app.setLoginItemSettings).not.toHaveBeenCalled();
    const login = t.log.templates.at(-1)!.find((i) => i.label === 'Launch at login')!;
    expect(login.checked).toBe(false);
    login.click!({ checked: true });
    expect(t.prefs().launchAtLogin).toBe(true);
    expect(t.deps.app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true });
    expect(t.log.templates.at(-1)!.find((i) => i.label === 'Launch at login')!.checked).toBe(true);
  });

  it('a stored true setting is re-applied at start', () => {
    const on = makeDeps({ readPrefs: () => ({ launchAtLogin: true }) });
    createDesktopTray(on.deps).start();
    expect(on.deps.app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true });
  });

  it('shutdown releases shortcuts and destroys the tray', () => {
    const tray = createDesktopTray(t.deps);
    tray.start();
    tray.shutdown();
    expect(t.deps.globalShortcut.unregisterAll).toHaveBeenCalled();
    expect(t.trays[0].destroyed).toBe(true);
    expect(tray.hasTray()).toBe(false);
  });
});
