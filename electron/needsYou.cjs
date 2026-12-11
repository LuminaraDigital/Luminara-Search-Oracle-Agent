'use strict';

/**
 * "Needs you" state for the tray, badge and notifications. Pure CommonJS so it is tested without
 * Electron. The web app sends only the teammate and action type of each waiting approval; this
 * module re-validates everything because the renderer is not trusted with the main process.
 */

const MAX_COUNT = 999;
const MAX_ITEMS = 20;
const MAX_ID_LENGTH = 64;
const MAX_LABEL_LENGTH = 80;
/** At most this many individual notifications per update; the rest become one summary line. */
const MAX_INDIVIDUAL_NOTIFICATIONS = 3;

const EMPTY_STATE = Object.freeze({ count: 0, items: [], ids: [] });

/**
 * Plain text only: control and markup characters out, whitespace collapsed, capped by code points.
 * Protects the desktop tray and notification text from what the web page sends. Separate from the card cleaners on purpose.
 */
function cleanText(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f<>]/g, ' ').replace(/\s+/g, ' ').trim();
  const capped = Array.from(text).slice(0, max).join('').trim();
  return capped || null;
}

/**
 * @param {unknown} payload
 * @returns {{ count: number, items: { id: string, teammate: string, actionType: string }[], ids: string[] } | null}
 *   null when the payload is not acceptable; unknown fields are dropped. `items` carries the labels
 *   of the newest requests; `ids` lists every open request so older ones sliding into view are
 *   never announced as new.
 */
function validateNeedsYou(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const { count, items } = payload;
  const rawIds = payload.ids === undefined ? [] : payload.ids;
  if (!Number.isInteger(count) || count < 0 || count > MAX_COUNT) return null;
  if (!Array.isArray(items) || items.length > MAX_ITEMS || items.length > count) return null;
  if (!Array.isArray(rawIds) || rawIds.length > MAX_COUNT || rawIds.length > count) return null;
  const clean = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const id = cleanText(item.id, MAX_ID_LENGTH);
    const teammate = cleanText(item.teammate, MAX_LABEL_LENGTH);
    const actionType = cleanText(item.actionType, MAX_LABEL_LENGTH);
    if (!id || !teammate || !actionType) return null;
    clean.push({ id, teammate, actionType });
  }
  const ids = [];
  for (const raw of rawIds) {
    const id = cleanText(raw, MAX_ID_LENGTH);
    if (!id) return null;
    ids.push(id);
  }
  return { count, items: clean, ids };
}

/**
 * A message may set the Needs-you state only from the main window's own web contents, on a page
 * of the app (not the splash or offline page, not a popup).
 * @param {{ sender?: unknown, senderFrame?: { url?: string } }} event
 * @param {unknown} mainContents webContents of the main window, or null
 * @param {{ isAllowedNavigation: (url: string) => boolean }} policy
 */
function isMainWindowAppSender(event, mainContents, policy) {
  if (!mainContents || !event || event.sender !== mainContents) return false;
  const url = event.senderFrame?.url;
  return typeof url === 'string' && policy.isAllowedNavigation(url);
}

/** A route or hash change inside the page keeps the page; only a real main-frame load starts over. */
function shouldResetOnNavigation({ isMainFrame, isInPlace }) {
  return Boolean(isMainFrame) && !isInPlace;
}

/**
 * One notification per request id. The first state after a page load only records what already
 * exists, so reopening the app never replays old approvals.
 */
function createNotificationTracker() {
  const seen = new Set();
  let primed = false;
  return {
    /**
     * @param {{ id: string }[]} items labelled requests (newest first)
     * @param {string[]} [ids] every open request id, labelled or not
     * @returns items to notify about now; every id passed in counts as seen afterwards
     */
    update(items, ids = []) {
      const fresh = primed ? items.filter((item) => !seen.has(item.id)) : [];
      for (const item of items) seen.add(item.id);
      for (const id of ids) seen.add(id);
      primed = true;
      return fresh;
    },
    reset() {
      seen.clear();
      primed = false;
    },
  };
}

/** Teammate and action type only; never the arguments or content of the request. */
function notificationContent(item) {
  return { title: `${item.teammate} needs you`, body: item.actionType };
}

function summaryContent(more) {
  return { title: 'Luminara needs you', body: `${more} more ${more === 1 ? 'approval needs' : 'approvals need'} you` };
}

function needsYouLabel(count) {
  if (count <= 0) return 'Nothing needs you';
  return count === 1 ? '1 approval needs you' : `${count} approvals need you`;
}

function trayTooltip(count) {
  return `Luminara Suite: ${needsYouLabel(count)}`;
}

/** Live notifications stay referenced until they are clicked, closed or fail, so a click is never lost to GC. */
const liveNotifications = new Set();

function showNotification(NotificationCtor, content, onClick) {
  const notification = new NotificationCtor({ title: content.title, body: content.body, silent: false });
  liveNotifications.add(notification);
  const release = () => liveNotifications.delete(notification);
  notification.on('click', () => {
    release();
    onClick();
  });
  notification.on('close', release);
  notification.on('failed', release);
  notification.show();
}

/**
 * Ties the pieces together so the wiring runs under test with fakes.
 * @param {{
 *   Notification: new (opts: object) => { on: Function, show: Function },
 *   isNotificationSupported: () => boolean,
 *   onDisplay: (state: { count: number }) => void,
 *   showWindow: () => void,
 *   sendToPage: (approvalId: string) => void,
 * }} deps
 */
function createNeedsYouController(deps) {
  const tracker = createNotificationTracker();
  let state = EMPTY_STATE;
  let pageReady = false;
  let pendingApproval = null;

  function deliver() {
    if (pageReady && pendingApproval) {
      const id = pendingApproval;
      pendingApproval = null;
      deps.sendToPage(id);
    }
  }

  /** A notification click: bring the window forward; the approval id is delivered once the page is up. */
  function openApproval(id) {
    deps.showWindow();
    if (id) pendingApproval = id;
    deliver();
  }

  return {
    getState: () => state,
    apply(next) {
      state = next;
      pageReady = true;
      deps.onDisplay(next);
      const fresh = tracker.update(next.items, next.ids);
      if (deps.isNotificationSupported()) {
        for (const item of fresh.slice(0, MAX_INDIVIDUAL_NOTIFICATIONS)) {
          showNotification(deps.Notification, notificationContent(item), () => openApproval(item.id));
        }
        const more = fresh.length - MAX_INDIVIDUAL_NOTIFICATIONS;
        if (more > 0) showNotification(deps.Notification, summaryContent(more), () => openApproval(null));
      }
      deliver();
    },
    /** The page has nothing to report (signed out, reloading, offline): empty tray and badge, start over. */
    clear() {
      tracker.reset();
      state = EMPTY_STATE;
      pageReady = false;
      deps.onDisplay(EMPTY_STATE);
    },
    /** @returns whether the navigation started over */
    navigated(details) {
      if (!shouldResetOnNavigation(details)) return false;
      this.clear();
      return true;
    },
    openApproval,
  };
}

/**
 * Tray menu template. `extra` is the existing external-link items.
 * Handlers: show, setLaunchAtLogin, quit.
 */
function buildTrayTemplate({ count, launchAtLogin, extra = [], handlers }) {
  return [
    { label: needsYouLabel(count), enabled: false },
    { type: 'separator' },
    { label: 'Open Luminara', click: handlers.show },
    { type: 'separator' },
    ...extra,
    ...(extra.length ? [{ type: 'separator' }] : []),
    {
      label: 'Launch at login',
      type: 'checkbox',
      checked: Boolean(launchAtLogin),
      click: (item) => handlers.setLaunchAtLogin(Boolean(item?.checked)),
    },
    { label: 'Quit', click: handlers.quit },
  ];
}

module.exports = {
  MAX_COUNT,
  MAX_ITEMS,
  MAX_ID_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_INDIVIDUAL_NOTIFICATIONS,
  EMPTY_STATE,
  validateNeedsYou,
  isMainWindowAppSender,
  shouldResetOnNavigation,
  createNotificationTracker,
  createNeedsYouController,
  liveNotifications,
  notificationContent,
  summaryContent,
  needsYouLabel,
  trayTooltip,
  buildTrayTemplate,
};
