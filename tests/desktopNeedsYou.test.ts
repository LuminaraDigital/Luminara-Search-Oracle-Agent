import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

import { needsYouState, sendNeedsYou, teammateFor } from '../services/orbit/desktopBridge';
import type { ActionRequestRow } from '../components/orbit/useActionRequests';

const require = createRequire(import.meta.url);
const needs = require('../electron/needsYou.cjs');
const integration = require('../electron/desktopIntegration.cjs');
const { readDesktopPrefs, writeDesktopPrefs, DEFAULTS } = require('../electron/desktopPrefs.cjs');
const { createShellPolicy } = require('../electron/security.cjs');

const item = (id = 'req-1') => ({ id, teammate: 'Fixer', actionType: 'prepare cms mcp call' });

describe('validateNeedsYou', () => {
  it('accepts a good payload and drops unknown fields', () => {
    const out = needs.validateNeedsYou({
      count: 1,
      extra: 'x',
      items: [{ ...item(), args: { secret: 'never' } }],
    });
    expect(out).toEqual({ count: 1, items: [item()] });
  });

  it('accepts the bounds: 0 and 999, 20 items', () => {
    expect(needs.validateNeedsYou({ count: 0, items: [] })).toEqual({ count: 0, items: [] });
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

  it('caps long strings and strips markup and control characters', () => {
    const out = needs.validateNeedsYou({
      count: 1,
      items: [{ id: 'a'.repeat(500), teammate: '<b>Fixer</b>\u0000\n', actionType: 'x'.repeat(500) }],
    });
    expect(out.items[0].id).toHaveLength(needs.MAX_ID_LENGTH);
    expect(out.items[0].actionType).toHaveLength(needs.MAX_LABEL_LENGTH);
    expect(out.items[0].teammate).toBe('b Fixer /b');
    expect(out.items[0].teammate).not.toMatch(/[<>\u0000]/);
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

describe('notification de-duplication', () => {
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

  it('treats the first state after reset as existing again', () => {
    const t = needs.createNotificationTracker();
    t.update([]);
    t.reset();
    expect(t.update([item('z')])).toEqual([]);
  });

  it('names only the teammate and the action type', () => {
    const content = needs.notificationContent({ ...item(), args: { url: 'https://secret.example' } });
    expect(content).toEqual({ title: 'Fixer needs you', body: 'Approval waiting: prepare cms mcp call' });
    expect(JSON.stringify(content)).not.toContain('secret');
  });
});

describe('tray template and labels', () => {
  it('shows the count and the required entries', () => {
    expect(needs.trayTooltip(0)).toContain('Nothing needs you');
    expect(needs.trayTooltip(1)).toContain('1 approval needs you');
    expect(needs.trayTooltip(3)).toContain('3 approvals need you');
    const handlers = { show: vi.fn(), ask: vi.fn(), setLaunchAtLogin: vi.fn(), quit: vi.fn() };
    const tpl = needs.buildTrayTemplate({ count: 2, launchAtLogin: false, extra: [{ label: 'Help' }], handlers });
    const labels = tpl.map((t: { label?: string }) => t.label);
    expect(labels).toEqual(expect.arrayContaining(['2 approvals need you', 'Open Luminara', 'Ask Luminara', 'Launch at login', 'Quit']));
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
});

describe('global shortcut', () => {
  it('registers the constant accelerator and runs the handler', () => {
    const onTrigger = vi.fn();
    const globalShortcut = { register: vi.fn((_a: string, cb: () => void) => { cb(); return true; }), unregister: vi.fn() };
    expect(integration.registerAskShortcut({ globalShortcut, onTrigger })).toBe(true);
    expect(globalShortcut.register).toHaveBeenCalledWith(integration.ASK_SHORTCUT, onTrigger);
    expect(onTrigger).toHaveBeenCalled();
    integration.unregisterAskShortcut({ globalShortcut });
    expect(globalShortcut.unregister).toHaveBeenCalledWith(integration.ASK_SHORTCUT);
  });

  it('logs quietly when the shortcut is taken or registration throws', () => {
    const log = vi.fn();
    const taken = { register: () => false, unregister: vi.fn() };
    expect(integration.registerAskShortcut({ globalShortcut: taken, onTrigger: vi.fn(), log })).toBe(false);
    const broken = { register: () => { throw new Error('boom'); }, unregister: vi.fn() };
    expect(integration.registerAskShortcut({ globalShortcut: broken, onTrigger: vi.fn(), log })).toBe(false);
    expect(log).toHaveBeenCalledTimes(2);
    expect(() => integration.unregisterAskShortcut({ globalShortcut: { unregister: () => { throw new Error('x'); } } })).not.toThrow();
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
  });

  it('is a no-op outside a browser', () => {
    vi.stubGlobal('window', undefined);
    expect(() => sendNeedsYou([row('a')])).not.toThrow();
  });

  it('sends only id, teammate and action type', () => {
    const setNeedsYou = vi.fn(() => Promise.resolve());
    vi.stubGlobal('window', { luminaraDesktop: { setNeedsYou } });
    sendNeedsYou([row('a'), row('b', 'browse_goal')]);
    expect(setNeedsYou).toHaveBeenCalledWith({
      count: 2,
      items: [
        { id: 'a', teammate: 'Fixer', actionType: 'prepare cms mcp call' },
        { id: 'b', teammate: 'Luminara', actionType: 'browse goal' },
      ],
    });
  });

  it('survives a bridge that throws or rejects', () => {
    vi.stubGlobal('window', { luminaraDesktop: { setNeedsYou: () => { throw new Error('x'); } } });
    expect(() => sendNeedsYou([row('a')])).not.toThrow();
    vi.stubGlobal('window', { luminaraDesktop: { setNeedsYou: () => Promise.reject(new Error('x')) } });
    expect(() => sendNeedsYou([row('a')])).not.toThrow();
  });

  it('caps what it sends to the limits the desktop accepts', () => {
    const many = Array.from({ length: 30 }, (_, i) => row(`r${i}`));
    const state = needsYouState(many);
    expect(state.items).toHaveLength(20);
    expect(state.count).toBe(30);
    expect(teammateFor({ tool_name: 'other' })).toBe('Luminara');
  });
});
