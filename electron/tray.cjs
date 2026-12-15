'use strict';

const {
  createNeedsYouController,
  trayTooltip,
  buildTrayTemplate,
} = require('./needsYou.cjs');
const { registerAskShortcut, unregisterAllShortcuts, applyLaunchAtLogin, toggleLaunchAtLogin } = require('./desktopIntegration.cjs');

/**
 * The desktop tray, the Needs-you state behind it, the Ask shortcut and the launch-at-login
 * setting. Every Electron piece comes in through `deps`, so the factory runs under test with fakes.
 *
 * deps: app, Tray, Menu, nativeImage, Notification, globalShortcut, platform, iconPath,
 *   externalItems (tray menu items for the external links), showMainWindow,
 *   getMainContents (webContents of the main window, or null), isAppUrl (url => boolean),
 *   onQuit, readPrefs, writePrefs.
 */
function createDesktopTray(deps) {
  const { app, platform } = deps;
  let tray = null;
  let displayedCount = 0;
  let launchAtLogin = false;

  /** Webcontents of the main window when it is alive and showing the app (not the splash or offline page). */
  function appContents() {
    const contents = deps.getMainContents();
    if (!contents || contents.isDestroyed() || !deps.isAppUrl(contents.getURL())) return null;
    return contents;
  }

  function trayImage() {
    const image = deps.nativeImage.createFromPath(deps.iconPath('icon.png'));
    return image.isEmpty() ? deps.nativeImage.createEmpty() : image.resize({ width: 16, height: 16 });
  }

  function updateTray() {
    if (!tray) return;
    tray.setToolTip(trayTooltip(displayedCount));
    tray.setContextMenu(
      deps.Menu.buildFromTemplate(
        buildTrayTemplate({
          count: displayedCount,
          launchAtLogin,
          extra: deps.externalItems,
          handlers: {
            show: deps.showMainWindow,
            setLaunchAtLogin: (enabled) => {
              launchAtLogin = toggleLaunchAtLogin({
                enabled,
                current: launchAtLogin,
                save: (value) => deps.writePrefs({ launchAtLogin: value }),
                apply: (value) => applyLaunchAtLogin({ app, enabled: value, packaged: app.isPackaged }),
              });
              updateTray();
            },
            quit: deps.onQuit,
          },
        }),
      ),
    );
  }

  function displayNeedsYou({ count }) {
    displayedCount = count;
    updateTray();
    // macOS dock badge; the Windows tray shows the count in its tooltip and menu.
    if (platform === 'darwin') app.setBadgeCount(count);
  }

  const controller = createNeedsYouController({
    Notification: deps.Notification,
    isNotificationSupported: () => deps.Notification.isSupported(),
    onDisplay: displayNeedsYou,
    showWindow: deps.showMainWindow,
    sendToPage: (approvalId) => appContents()?.send('desktop:open-approval', approvalId),
  });

  /** The global shortcut: show the window, then ask the page to focus its input. A window that was gone only reopens. */
  function askShortcut() {
    const contents = appContents();
    deps.showMainWindow();
    contents?.send('desktop:focus-ask');
  }

  return {
    controller,
    askShortcut,
    hasTray: () => tray !== null,
    /** After the app is ready: read the stored setting once, create the tray (Windows, macOS), register the shortcut. */
    start() {
      launchAtLogin = deps.readPrefs().launchAtLogin;
      if (platform === 'win32' || platform === 'darwin') {
        tray = new deps.Tray(trayImage());
        updateTray();
        tray.on('double-click', deps.showMainWindow);
      }
      // Only an enabled setting is re-applied here; the OS entry is otherwise written when the user toggles it.
      if (launchAtLogin) applyLaunchAtLogin({ app, enabled: true, packaged: app.isPackaged });
      registerAskShortcut({ globalShortcut: deps.globalShortcut, onTrigger: askShortcut });
    },
    shutdown() {
      unregisterAllShortcuts({ globalShortcut: deps.globalShortcut });
      tray?.destroy();
      tray = null;
    },
  };
}

module.exports = { createDesktopTray };
