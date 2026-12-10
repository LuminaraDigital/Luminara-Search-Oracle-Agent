'use strict';

/**
 * "Needs you" state for the tray, badge and notifications. Pure CommonJS so it is tested without
 * Electron. The web app sends only the teammate and action type of each waiting approval; this
 * module re-validates everything because the renderer is not trusted with the main process.
 */

const MAX_COUNT = 999;
const MAX_ITEMS = 20;
const MAX_ID_LENGTH = 64;
const MAX_LABEL_LENGTH = 40;

/** Plain text only: control characters and markup characters out, whitespace collapsed, capped. */
function cleanText(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  return text || null;
}

/**
 * @param {unknown} payload
 * @returns {{ count: number, items: { id: string, teammate: string, actionType: string }[] } | null}
 *   null when the payload is not acceptable; unknown fields are dropped.
 */
function validateNeedsYou(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const { count, items } = payload;
  if (!Number.isInteger(count) || count < 0 || count > MAX_COUNT) return null;
  if (!Array.isArray(items) || items.length > MAX_ITEMS) return null;
  const clean = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const id = cleanText(item.id, MAX_ID_LENGTH);
    const teammate = cleanText(item.teammate, MAX_LABEL_LENGTH);
    const actionType = cleanText(item.actionType, MAX_LABEL_LENGTH);
    if (!id || !teammate || !actionType) return null;
    clean.push({ id, teammate, actionType });
  }
  return { count, items: clean };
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

/**
 * One notification per request id. The first state after a page load only records what already
 * exists, so reopening the app never replays old approvals.
 */
function createNotificationTracker() {
  const seen = new Set();
  let primed = false;
  return {
    /** @returns {{ id: string, teammate: string, actionType: string }[]} items to notify about now */
    update(items) {
      const fresh = primed ? items.filter((item) => !seen.has(item.id)) : [];
      for (const item of items) seen.add(item.id);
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
  return { title: `${item.teammate} needs you`, body: `Approval waiting: ${item.actionType}` };
}

function needsYouLabel(count) {
  if (count <= 0) return 'Nothing needs you';
  return count === 1 ? '1 approval needs you' : `${count} approvals need you`;
}

function trayTooltip(count) {
  return `Luminara Suite: ${needsYouLabel(count)}`;
}

/**
 * Tray menu template. `extra` is the existing external-link items.
 * Handlers: show, ask, setLaunchAtLogin, quit.
 */
function buildTrayTemplate({ count, launchAtLogin, extra = [], handlers }) {
  return [
    { label: needsYouLabel(count), enabled: false },
    { type: 'separator' },
    { label: 'Open Luminara', click: handlers.show },
    { label: 'Ask Luminara', click: handlers.ask },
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
  validateNeedsYou,
  isMainWindowAppSender,
  createNotificationTracker,
  notificationContent,
  needsYouLabel,
  trayTooltip,
  buildTrayTemplate,
};
