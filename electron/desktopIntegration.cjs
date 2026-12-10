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

function unregisterAskShortcut({ globalShortcut, accelerator = ASK_SHORTCUT }) {
  try {
    globalShortcut.unregister(accelerator);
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

module.exports = { ASK_SHORTCUT, registerAskShortcut, unregisterAskShortcut, applyLaunchAtLogin };
