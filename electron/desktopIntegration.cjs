'use strict';

/** Global shortcut and launch-at-login helpers, pure over the Electron objects passed in. */

/**
 * Not a common system or browser shortcut (Alt+Space opens the Windows window menu and Ctrl+Alt
 * letters are AltGr on many keyboards).
 */
const ASK_SHORTCUT = 'CommandOrControl+Shift+Space';

/**
 * Register the Ask shortcut. A shortcut another app already holds, or a throwing platform,
 * is logged and never stops the app.
 * @returns {boolean} whether the shortcut is registered
 */
function registerAskShortcut({ globalShortcut, onTrigger, log = console.warn, accelerator = ASK_SHORTCUT }) {
  try {
    const ok = globalShortcut.register(accelerator, onTrigger);
    if (!ok) log(`[desktop] global shortcut ${accelerator} is taken; Ask Luminara stays in the tray menu`);
    return Boolean(ok);
  } catch (err) {
    log('[desktop] global shortcut failed:', err?.message || err);
    return false;
  }
}

/** On quit: release every global shortcut the app holds. */
function unregisterAllShortcuts({ globalShortcut }) {
  try {
    globalShortcut.unregisterAll();
  } catch {
    /* nothing to undo */
  }
}

/** Only a packaged app registers itself to start at login; a dev run never writes the setting. */
function applyLaunchAtLogin({ app, enabled, packaged, log = console.warn }) {
  if (!packaged) return false;
  try {
    app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
    return true;
  } catch (err) {
    log('[desktop] launch at login failed:', err?.message || err);
    return false;
  }
}

/**
 * The user ticked or cleared "Launch at login". Saves the choice, then applies it. If the save
 * fails nothing changes and the previous value is returned, so the menu keeps showing what is stored.
 * @returns {boolean} the value now in effect
 */
function toggleLaunchAtLogin({ enabled, current, save, apply, log = console.warn }) {
  try {
    save(Boolean(enabled));
  } catch (err) {
    log('[desktop] saving launch at login failed:', err?.message || err);
    return Boolean(current);
  }
  apply(Boolean(enabled));
  return Boolean(enabled);
}

module.exports = { ASK_SHORTCUT, registerAskShortcut, unregisterAllShortcuts, applyLaunchAtLogin, toggleLaunchAtLogin };
