'use strict';

/**
 * Luminara Suite desktop shell (Electron main process).
 * Loads the same production origin as the web app so Cloudflare deploys
 * update every desktop client without rebuilding the installer.
 */

const { app, BrowserWindow, shell, Menu, Tray, nativeImage, ipcMain, dialog, globalShortcut, Notification, session, crashReporter, safeStorage } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { applyWindowsHardening } = require('./windowsHardening.cjs');
const {
  createShellPolicy,
  createNavigationGuard,
  createTrustedIpc,
  stripDesktopClientParam,
  buildExternalMenuItems,
} = require('./security.cjs');
const { desktopLinks: DESKTOP_EXTERNAL_LINKS } = require('./externalLinks.json');
const { setupAutoUpdater } = require('./updater.cjs');
const { setupCrashReporting, installProcessErrorHandlers } = require('./crashReporting.cjs');
const { readDesktopPrefs, writeDesktopPrefs } = require('./desktopPrefs.cjs');
const { registerAskShortcut, unregisterAllShortcuts, applyLaunchAtLogin, toggleLaunchAtLogin } = require('./desktopIntegration.cjs');
const {
  validateNeedsYou,
  isMainWindowAppSender,
  createNeedsYouController,
  trayTooltip,
  buildTrayTemplate,
} = require('./needsYou.cjs');
const { createDesktopCoordinator } = require('./coordinator/desktopCoordinator.cjs');

function resolveAppOrigin() {
  try {
    return new URL(resolveWebappUrl()).origin;
  } catch {
    return null;
  }
}

function configureLlmSessionSecurity(getCrawlerToken) {
  if (!session?.defaultSession?.webRequest) return;
  const allowedLlmPatterns = [
    'http://127.0.0.1:11434/*',
    'http://localhost:11434/*',
    'http://127.0.0.1:3001/*',
    'http://localhost:3001/*',
    '*://*.groq.com/*',
    '*://integrate.api.nvidia.com/*',
    '*://openrouter.ai/*',
    '*://api.tavily.com/*',
    '*://api.exa.ai/*',
    '*://api.firecrawl.dev/*',
    '*://ollama.com/*',
    '*://generativelanguage.googleapis.com/*',
  ];

  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['http://127.0.0.1:3001/*', 'http://localhost:3001/*'] },
    (details, callback) => {
      const requestHeaders = { ...details.requestHeaders };
      const token = typeof getCrawlerToken === 'function' ? getCrawlerToken() : null;
      const appOrigin = resolveAppOrigin();
      const reqOrigin = requestHeaders.Origin || requestHeaders.origin || details.initiator || '';
      const hasToken = Object.keys(requestHeaders).some((k) => k.toLowerCase() === 'x-crawler-token');
      if (token && appOrigin && reqOrigin === appOrigin && !hasToken) {
        requestHeaders['x-crawler-token'] = token;
      }
      callback({ requestHeaders });
    },
  );

  session.defaultSession.webRequest.onHeadersReceived(
    { urls: allowedLlmPatterns },
    (details, callback) => {
      const responseHeaders = { ...details.responseHeaders };
      for (const name of Object.keys(responseHeaders)) {
        if (name.toLowerCase() === 'access-control-allow-origin') delete responseHeaders[name];
      }
      // Local helpers (crawler, Ollama) accept only the app's own origin; hosted vendors still need a key.
      if (/^https?:\/\/(127\.0\.0\.1|localhost):/i.test(details.url)) {
        const appOrigin = resolveAppOrigin();
        if (!appOrigin) return callback({ responseHeaders });
        responseHeaders['access-control-allow-origin'] = [appOrigin];
        responseHeaders.vary = ['Origin'];
      } else {
        responseHeaders['access-control-allow-origin'] = ['*'];
      }
      responseHeaders['access-control-allow-headers'] = ['*'];
      responseHeaders['access-control-allow-methods'] = ['GET, POST, OPTIONS, PUT, DELETE'];
      responseHeaders['access-control-allow-private-network'] = ['true'];
      callback({ responseHeaders });
    },
  );
}

const APP_ID = 'digital.luminara.suite';
const IS_WINDOWS = process.platform === 'win32';
const IS_DEV = !app.isPackaged;

const DEFAULT_WEBAPP_URL = 'https://www.luminarasuite.com/';
const DEV_WEBAPP_URL = process.env.LUMINARA_DEV_URL || 'http://localhost:3000/';

function resolveBaseWebappUrl() {
  if (process.env.LUMINARA_WEBAPP_URL) return process.env.LUMINARA_WEBAPP_URL;
  if (IS_DEV && process.env.LUMINARA_USE_LOCAL !== '0') return DEV_WEBAPP_URL;
  return DEFAULT_WEBAPP_URL;
}

function resolveWebappUrl() {
  return withDesktopClientParam(resolveBaseWebappUrl());
}

/** Mark the session as the native shell so the web app skips marketing views. */
function withDesktopClientParam(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (!u.searchParams.has('client')) u.searchParams.set('client', 'desktop');
    return u.toString();
  } catch {
    return rawUrl;
  }
}

function applyEnterpriseNetworkConfig(app) {
  const proxyEnv = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.ALL_PROXY;
  if (proxyEnv && !app.commandLine.hasSwitch('proxy-server')) {
    app.commandLine.appendSwitch('proxy-server', proxyEnv);
  }
}

const SPLASH_URL = pathToFileURL(path.join(__dirname, 'splash.html')).href;
const OFFLINE_URL = pathToFileURL(path.join(__dirname, 'offline.html')).href;

const shellPolicy = createShellPolicy({
  webappUrl: resolveWebappUrl(),
  isDev: IS_DEV,
  // Only for a self-hosted Firebase project; production and staging auth domains are built in.
  firebaseAuthDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN,
  shellPageUrls: [SPLASH_URL, OFFLINE_URL],
});

/** The Google sign-in popup and blank print windows: no preload, so no desktop bridge. */
const POPUP_WINDOW_OPTIONS = { webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } };

function openInSystem(url) {
  if (shellPolicy.windowOpenAction(url) !== 'external') return;
  shell.openExternal(url).catch((err) => {
    console.warn('[desktop] openExternal failed:', err?.message || err);
  });
}

function showMainWindow() {
  // On macOS closing the window leaves the app running with no window: open a fresh one.
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

const EXTERNAL_MENU_ITEMS = buildExternalMenuItems(DESKTOP_EXTERNAL_LINKS, openInSystem);

function openWindow({ url }) {
  const action = shellPolicy.windowOpenAction(url);
  if (action === 'child') return { action: 'allow', overrideBrowserWindowOptions: POPUP_WINDOW_OPTIONS };
  if (action === 'external') openInSystem(url);
  return { action: 'deny' };
}

// Every window, popups included, opens new windows through the same policy.
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(openWindow);
  contents.on('did-create-window', (child, { url }) => {
    // A blank print window stays on its page; its links go to the system. The sign-in popup must
    // navigate (Workspace SSO redirects to any identity provider), so it gets no guard.
    if (url === 'about:blank') child.webContents.on('will-navigate', createNavigationGuard(shellPolicy, () => false, openInSystem));
  });
});

applyEnterpriseNetworkConfig(app);
applyWindowsHardening(app);

// Crash visibility: native minidumps when CRASH_REPORT_URL / SENTRY_DSN is set,
// plus a local log line for every uncaught error (see electron/crashReporting.cjs).
setupCrashReporting({ app, crashReporter, env: process.env });
installProcessErrorHandlers({ app, dialog });

if (IS_WINDOWS) {
  app.setAppUserModelId(APP_ID);
}

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {Tray | null} */
let tray = null;
let quitting = false;

function iconPath(name) {
  return path.join(__dirname, '..', 'build', name);
}

function createWindow() {
  const webappUrl = resolveWebappUrl();

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#0a0a0c',
    title: 'Luminara Suite',
    icon: iconPath('icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      webSecurity: true,
    },
  });

  const guardNavigation = createNavigationGuard(shellPolicy, shellPolicy.isAllowedNavigation, openInSystem);
  mainWindow.webContents.on('will-navigate', guardNavigation);
  mainWindow.webContents.on('will-redirect', guardNavigation);

  // A real page load starts from nothing (empty tray and badge, approvals that already exist are not
  // announced again); a route or hash change inside the page does not.
  mainWindow.webContents.on('did-start-navigation', (event, _url, inPlaceArg, mainFrameArg) => {
    needsYouController.navigated({
      isMainFrame: event.isMainFrame ?? mainFrameArg,
      isInPlace: event.isSameDocument ?? inPlaceArg,
    });
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('close', (event) => {
    if (IS_WINDOWS && !quitting && tray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, _errorDescription, validatedURL, isMainFrame) => {
    // A failed frame (an embed, an iframe) must not swap the whole app for the offline page.
    if (!isMainFrame || errorCode === -3) return; // -3: aborted/redirected loads
    if (validatedURL && validatedURL.startsWith('file:')) return;
    void mainWindow?.loadURL(OFFLINE_URL);
  });

  void mainWindow.loadURL(SPLASH_URL).then(() => {
    const bootDelayMs = IS_DEV ? 200 : 600;
    setTimeout(() => {
      void mainWindow?.loadURL(webappUrl);
    }, bootDelayMs);
  });

  return mainWindow;
}

function buildMenu() {
  const template = [
    {
      label: 'Luminara',
      submenu: [
        {
          label: 'Reload app',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow?.webContents.reload(),
        },
        {
          label: 'Open in browser',
          click: () => openInSystem(stripDesktopClientParam(resolveBaseWebappUrl())),
        },
        { type: 'separator' },
        { role: 'quit', label: 'Quit Luminara Suite' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'togglefullscreen' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        ...(IS_DEV
          ? [{ type: 'separator' }, { role: 'toggleDevTools' }]
          : []),
      ],
    },
    {
      label: 'Help',
      submenu: [
        ...EXTERNAL_MENU_ITEMS.help,
        { type: 'separator' },
        {
          label: 'Check for shell updates',
          click: () => {
            if (mainUpdaterApi) {
              mainUpdaterApi.checkForUpdatesManual();
            }
          },
        },
        {
          label: 'About',
          click: () => {
            void dialog.showMessageBox({
              type: 'info',
              title: 'Luminara Suite',
              message: 'Luminara Suite Desktop',
              detail: `Shell version ${app.getVersion()}\nLoads ${resolveWebappUrl()}\nSame product as the web, Telegram, and Android apps.`,
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** Waiting approvals count as last shown; read once at startup, kept in memory. */
let displayedCount = 0;
let launchAtLogin = false;

function trayImage() {
  const image = nativeImage.createFromPath(iconPath('icon.png'));
  return image.isEmpty() ? nativeImage.createEmpty() : image.resize({ width: 16, height: 16 });
}

function updateTray() {
  if (!tray) return;
  tray.setToolTip(trayTooltip(displayedCount));
  tray.setContextMenu(
    Menu.buildFromTemplate(
      buildTrayTemplate({
        count: displayedCount,
        launchAtLogin,
        extra: EXTERNAL_MENU_ITEMS.tray,
        handlers: {
          show: showMainWindow,
          ask: showMainWindow,
          setLaunchAtLogin: (enabled) => {
            launchAtLogin = toggleLaunchAtLogin({
              enabled,
              current: launchAtLogin,
              save: (value) => writeDesktopPrefs(app.getPath('userData'), { launchAtLogin: value }),
              apply: (value) => applyLaunchAtLogin({ app, enabled: value, packaged: app.isPackaged }),
            });
            updateTray();
          },
          quit: () => {
            quitting = true;
            app.quit();
          },
        },
      }),
    ),
  );
}

function createTray() {
  tray = new Tray(trayImage());
  updateTray();
  tray.on('double-click', showMainWindow);
}

function displayNeedsYou({ count }) {
  displayedCount = count;
  updateTray();
  // macOS dock badge; the Windows tray shows the count in its tooltip and menu.
  if (process.platform === 'darwin') app.setBadgeCount(count);
}

const needsYouController = createNeedsYouController({
  Notification,
  isNotificationSupported: () => Notification.isSupported(),
  onDisplay: displayNeedsYou,
  showWindow: showMainWindow,
  sendToPage: (approvalId) => {
    const contents = mainWindow?.webContents;
    if (contents && !contents.isDestroyed()) contents.send('desktop:open-approval', approvalId);
  },
});

let mainUpdaterApi = null;

/** Bridge calls answer only the app and the shell's own splash and offline pages. */
const handleTrusted = createTrustedIpc(ipcMain, shellPolicy);

function registerIpc(coordinator) {
  const updaterApi = setupAutoUpdater({
    mainWindow,
    getMainWindow: () => mainWindow,
  });
  mainUpdaterApi = updaterApi;

  handleTrusted('desktop:get-info', () => ({
    shellVersion: app.getVersion(),
    webappUrl: resolveWebappUrl(),
    platform: process.platform,
    packaged: app.isPackaged,
    autoUpdateEnabled: updaterApi.getAutoUpdateEnabled(),
  }));

  handleTrusted('desktop:open-external', (_event, url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
      throw new Error('Only http(s) URLs can be opened externally');
    }
    return shell.openExternal(url);
  });

  handleTrusted('desktop:get-update-prefs', () => updaterApi.getUpdatePrefs());

  handleTrusted('desktop:set-auto-update', (_event, enabled) => {
    return updaterApi.setAutoUpdateEnabled(Boolean(enabled));
  });

  handleTrusted('desktop:check-updates', () => updaterApi.checkForUpdatesManual());

  handleTrusted('desktop:install-update', () => updaterApi.quitAndInstall());

  handleTrusted('desktop:set-needs-you', (event, payload) => {
    if (!isMainWindowAppSender(event, mainWindow?.webContents ?? null, shellPolicy)) {
      throw new Error('Refused desktop:set-needs-you from outside the main window');
    }
    const state = validateNeedsYou(payload);
    if (!state) throw new Error('Invalid needs-you state');
    needsYouController.apply(state);
  });

  // Signed out, reloading or unmounted: the page has nothing to report.
  handleTrusted('desktop:clear-needs-you', (event) => {
    if (!isMainWindowAppSender(event, mainWindow?.webContents ?? null, shellPolicy)) {
      throw new Error('Refused desktop:clear-needs-you from outside the main window');
    }
    needsYouController.clear();
  });

  handleTrusted('desktop:retry-connection', () => {
    if (mainWindow) {
      void mainWindow.loadURL(resolveWebappUrl());
    }
  });

  handleTrusted('desktop:coordinator:status', () => coordinator.getStatus());
  handleTrusted('desktop:coordinator:check-crawler', () => coordinator.checkCrawlerHealth());
  handleTrusted('desktop:coordinator:supervise-crawler', (_event, opts) =>
    coordinator.superviseCrawler(opts && typeof opts === 'object' ? opts : {}),
  );
  handleTrusted('desktop:coordinator:resolve-profile', (_event, profileId) => coordinator.resolveProfile(profileId));
  handleTrusted('desktop:coordinator:list-routines', () => coordinator.listRoutines());
  handleTrusted('desktop:coordinator:upsert-routine', (_event, spec) => coordinator.upsertRoutine(spec));
  handleTrusted('desktop:coordinator:run-routine', (_event, routineId, mockObservation) =>
    coordinator.runRoutineOnce(routineId, mockObservation),
  );
  handleTrusted('desktop:coordinator:validate-mcp', (_event, payload) => coordinator.validateMcpCall(payload));
  handleTrusted('desktop:coordinator:store-secret', (_event, payload) => {
    const { key, value } = payload && typeof payload === 'object' ? payload : {};
    return coordinator.storeSecret(key, value);
  });
  handleTrusted('desktop:coordinator:has-secret', (_event, key) => coordinator.hasSecret(key));

  app.on('before-quit', () => {
    coordinator.stopCrawler();
  });

  return updaterApi;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', showMainWindow);

  app.whenReady().then(() => {
    const coordinator = createDesktopCoordinator({
      userDataDir: app.getPath('userData'),
      allowedOrigin: resolveAppOrigin() || '',
      safeStorage,
      persistToDisk: true,
    });
    configureLlmSessionSecurity(() => coordinator.getCrawlerToken());
    // A link to another app from a frame or popup fires no navigation event in the main window;
    // Electron asks this permission before Windows opens it.
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
      callback(shellPolicy.isPermissionGranted(permission, details));
    });
    registerIpc(coordinator);
    buildMenu();
    createWindow();
    launchAtLogin = readDesktopPrefs(app.getPath('userData')).launchAtLogin;
    if (IS_WINDOWS || process.platform === 'darwin') createTray();
    // Only an enabled setting is re-applied here; the OS entry is otherwise written when the user toggles it.
    if (launchAtLogin) applyLaunchAtLogin({ app, enabled: true, packaged: app.isPackaged });
    registerAskShortcut({ globalShortcut, onTrigger: showMainWindow });
  });

  app.on('before-quit', () => {
    quitting = true;
  });

  app.on('will-quit', () => {
    unregisterAllShortcuts({ globalShortcut });
    tray?.destroy();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else mainWindow?.show();
  });
}
