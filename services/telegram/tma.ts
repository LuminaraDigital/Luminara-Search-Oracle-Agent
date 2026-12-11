/**
 * Telegram Mini App bridge (thin wrapper over @telegram-apps/sdk-react).
 *
 * The app runs in two environments: a normal browser at luminarasuite.com and inside Telegram.
 * Everything here is feature-gated so the web build keeps working when Telegram is absent.
 */
import {
  init as sdkInit,
  isTMA,
  initData,
  miniApp,
  themeParams,
  viewport,
  backButton,
  mainButton,
  hapticFeedback,
  openInvoice,
  retrieveLaunchParams,
  swipeBehavior,
  closingBehavior,
  shareURL,
  openLink,
} from '@telegram-apps/sdk-react';
import { TELEGRAM_THEME_FALLBACK } from '../../shared/tokens/telegramTheme.generated';
import { initTelegramAnalytics } from './analytics';
import { clipPlain } from '../../utils/clipPlain';
import { normalizeStarsStatus, openStarsInvoice, type TelegramInvoiceHost } from './starsInvoice';

/** Telegram sometimes parks launch params in the hash (`#tgWebAppData=...`). */
function hasTelegramHashHints(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const hash = window.location.hash || '';
    return /tgWebAppData=|tgWebAppVersion=|tgWebAppPlatform=/i.test(hash);
  } catch {
    return false;
  }
}

function detectTelegramSync(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (isTMA()) return true;
  } catch { /* ignore */ }
  try {
    const w = window as any;
    if (w.TelegramWebviewProxy) return true;
    if (hasTelegramHashHints()) return true;
    const wa = w.Telegram?.WebApp;
    if (!wa) return false;
    // Real Mini App sessions always carry signed initData. The bridge script loads only
    // inside Telegram, so a normal browser never downloads telegram-web-app.js.
    if (typeof wa.initData === 'string' && wa.initData.length > 0) return true;
    const platform = typeof wa.platform === 'string' ? wa.platform : '';
    if (platform && platform !== 'unknown') return true;
  } catch { /* ignore */ }
  return false;
}

function raceTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`[TMA] ${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

/** Best-effort viewport setup. Never block Mini App open (macOS / WebK hang on mount). */
async function mountViewportBestEffort(timeoutMs = 800): Promise<void> {
  try {
    if (viewport.mount.isAvailable()) {
      await raceTimeout(
        Promise.resolve().then(() => viewport.mount() as Promise<unknown>),
        timeoutMs,
        'viewport.mount',
      );
    }
    if (viewport.bindCssVars.isAvailable()) viewport.bindCssVars();
    if (viewport.expand.isAvailable()) viewport.expand();
  } catch (e) {
    console.warn('[TMA] viewport mount skipped; expanding via native bridge if present', e);
    try {
      (window as any)?.Telegram?.WebApp?.expand?.();
    } catch { /* ignore */ }
  }
}

let insideTelegram = detectTelegramSync();
let initStarted = false;
let readySettled = false;
let resolveReady: ((value: boolean) => void) | null = null;
const readyPromise = new Promise<boolean>((resolve) => {
  resolveReady = resolve;
});
const readyListeners = new Set<(inside: boolean) => void>();

function finishReady(inside: boolean): boolean {
  if (readySettled) return insideTelegram;
  insideTelegram = inside;
  readySettled = true;
  resolveReady?.(inside);
  resolveReady = null;
  readyListeners.forEach((cb) => {
    try { cb(inside); } catch { /* ignore listener errors */ }
  });
  if (inside) {
    try { initTelegramAnalytics(); } catch { /* catalog analytics is optional */ }
  }
  return inside;
}

export function isInTelegram(): boolean {
  return insideTelegram;
}

/** Resolves once initTelegram has finished (or immediately if already done). */
export function whenTelegramReady(): Promise<boolean> {
  if (readySettled) return Promise.resolve(insideTelegram);
  // Hooks can race the boot call; ensure init is in flight.
  void initTelegram();
  return readyPromise;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wait for signed initData after Telegram is ready.
 * Some clients inject WebApp.initData a few frames after the bridge mounts.
 */
export async function waitForInitDataRaw(opts?: {
  attempts?: number;
  intervalMs?: number;
}): Promise<string> {
  // Slow Android / desktop clients can inject initData a few hundred ms after ready.
  const attempts = opts?.attempts ?? 20;
  const intervalMs = opts?.intervalMs ?? 50;
  const inside = await whenTelegramReady();
  if (!inside) return '';
  for (let i = 0; i < attempts; i++) {
    const raw = getInitDataRaw();
    if (raw) return raw;
    if (i < attempts - 1) await sleep(intervalMs);
  }
  return getInitDataRaw();
}

/** Subscribe to Telegram environment readiness (for React re-renders). */
export function subscribeTelegramReady(cb: (inside: boolean) => void): () => void {
  readyListeners.add(cb);
  if (readySettled) {
    try { cb(insideTelegram); } catch { /* ignore */ }
  }
  return () => { readyListeners.delete(cb); };
}

/** Native bridge fallback before / alongside @telegram-apps/sdk restore. */
function nativeInitData(): string {
  try {
    const raw = (window as any)?.Telegram?.WebApp?.initData;
    return typeof raw === 'string' ? raw : '';
  } catch {
    return '';
  }
}

const TELEGRAM_WEB_APP_SRC = 'https://telegram.org/js/telegram-web-app.js';

function telegramHostLikely(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if ('TelegramWebviewProxy' in window || 'TelegramWebviewProxyProto' in window) return true;
    if (hasTelegramHashHints()) return true;
    if (hasTelegramLaunchHints()) return true;
    return /Telegram/i.test(navigator.userAgent || '');
  } catch {
    return false;
  }
}

function ensureTelegramScript(): Promise<void> {
  if (!telegramHostLikely()) return Promise.resolve();
  if (document.querySelector(`script[src="${TELEGRAM_WEB_APP_SRC}"]`)) return Promise.resolve();
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = TELEGRAM_WEB_APP_SRC;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => resolve();
    document.head.appendChild(script);
  });
}

/** Call once before rendering. Resolves instantly (0ms) outside Telegram. */
export async function initTelegram(timeoutMs = 1200): Promise<boolean> {
  if (readySettled) return insideTelegram;
  if (initStarted) return readyPromise;
  initStarted = true;
  if (telegramHostLikely()) await ensureTelegramScript();

  const syncHit = detectTelegramSync();
  // Absolute failsafe: readyPromise must never hang (auth gate waits on it).
  const failsafeMs = Math.max(timeoutMs + 600, 2000);
  const failsafe = setTimeout(() => {
    if (readySettled) return;
    console.warn('[TMA] init failsafe fired; forcing ready');
    finishReady(detectTelegramSync() || Boolean(nativeInitData()) || syncHit);
  }, failsafeMs);
  const settle = (inside: boolean): boolean => {
    clearTimeout(failsafe);
    return finishReady(inside);
  };

  if (!syncHit) {
    return settle(false);
  }

  // Never demote a sync-detected Mini App to "web" on a slow isTMA() race.
  // That bug routed real Telegram users onto the marketing landing + Firebase wall.
  try {
    const confirmed = await Promise.race([
      isTMA('complete'),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(true), timeoutMs)),
    ]);
    insideTelegram = Boolean(confirmed) || syncHit;
  } catch {
    insideTelegram = syncHit;
  }
  if (!insideTelegram) return settle(false);

  try {
    sdkInit();
    initData.restore();
    backButton.mount.ifAvailable();
    if (miniApp.mount.isAvailable()) {
      themeParams.mount();
      miniApp.mount();
      themeParams.bindCssVars();
      // The product is dark obsidian; keep Telegram's chrome consistent with it, from the shared tokens
      // (the web tokens have not applied yet when these run).
      const chrome = TELEGRAM_THEME_FALLBACK.bg_color;
      if (miniApp.setHeaderColor.isAvailable()) miniApp.setHeaderColor(chrome);
      if (miniApp.setBackgroundColor.isAvailable()) miniApp.setBackgroundColor(chrome);
      if (miniApp.setBottomBarColor.isAvailable()) miniApp.setBottomBarColor(chrome);
    }
    // Tell Telegram the shell is alive before viewport work. viewport.mount can hang
    // forever on macOS Desktop and some WebK builds (tma.js #694 / issues #79).
    if (miniApp.ready.isAvailable()) miniApp.ready();

    // Chat-style scrolling inside the app should not swipe the Mini App closed.
    if (swipeBehavior.mount.isAvailable()) {
      swipeBehavior.mount();
      if (swipeBehavior.disableVertical.isAvailable()) swipeBehavior.disableVertical();
    }
    if (closingBehavior.mount.isAvailable()) {
      closingBehavior.mount();
      if (closingBehavior.enableConfirmation.isAvailable()) closingBehavior.enableConfirmation();
    }

    // Never await viewport before finishReady: a hang bricks auth + marketing remap.
    void mountViewportBestEffort(Math.min(800, timeoutMs));
  } catch (e) {
    console.warn('[TMA] init failed; keeping Telegram mode if native initData exists', e);
    try {
      (window as any)?.Telegram?.WebApp?.ready?.();
      (window as any)?.Telegram?.WebApp?.expand?.();
    } catch { /* ignore */ }
    if (nativeInitData() || syncHit) {
      return settle(true);
    }
    return settle(false);
  }
  return settle(true);
}

/** Raw signed launch context; send this to the server, never trust its fields on the client. */
export function getInitDataRaw(): string {
  if (!insideTelegram && !detectTelegramSync()) return '';
  try {
    const fromSdk = initData.raw() || '';
    if (fromSdk) return fromSdk;
  } catch { /* SDK not restored yet */ }
  return nativeInitData();
}

export function getStartParam(): string | undefined {
  if (typeof window !== 'undefined' && window.location) {
    try {
      const urlParams = new URLSearchParams(window.location.search);
      const param = urlParams.get('tgWebAppStartParam') || urlParams.get('startapp');
      if (param) return param;
    } catch { /* ignore */ }
  }
  if (!insideTelegram) return undefined;
  try {
    return retrieveLaunchParams().tgWebAppStartParam;
  } catch {
    return undefined;
  }
}

/** True when the URL carries Mini App launch hints (used for first-paint routing only). */
export function hasTelegramLaunchHints(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const q = new URLSearchParams(window.location.search);
    if (q.get('tgWebAppStartParam') || q.get('startapp') || q.get('tgWebAppData')) return true;
    return hasTelegramHashHints();
  } catch {
    return false;
  }
}

export function getTelegramUserUnsafe() {
  if (!insideTelegram) return null;
  try {
    return initData.user() ?? null;
  } catch {
    return null;
  }
}

/**
 * Share a public URL from the Mini App when the SDK allows it.
 * Falls back to copying the text. Does not call shareMessage (that API needs a bot-prepared message id).
 */
export async function shareExternalLink(url: string, text: string): Promise<'telegram' | 'copied' | 'failed'> {
  const clippedText = clipPlain(text, 240);
  const payload = `${clippedText}\n${url}`.slice(0, 700);
  try {
    if (shareURL.isAvailable()) {
      shareURL(url, clippedText);
      haptic('success');
      return 'telegram';
    }
  } catch {
    /* SDK share is optional outside Telegram */
  }
  try {
    const wa = (window as unknown as {
      Telegram?: { WebApp?: { openTelegramLink?: (link: string) => void } };
    }).Telegram?.WebApp;
    if (wa?.openTelegramLink && (insideTelegram || getInitDataRaw())) {
      wa.openTelegramLink(
        `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(clippedText)}`,
      );
      haptic('success');
      return 'telegram';
    }
  } catch {
    /* native share sheet unavailable */
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(payload);
      haptic('success');
      return 'copied';
    }
  } catch {
    /* clipboard blocked */
  }
  haptic('error');
  return 'failed';
}

/**
 * Opens an https page outside the Mini App through the SDK's link API (Orbit's receipt link). Telegram needs
 * a tap to allow it, so call it from a click handler. Falls back to the native bridge, then a new tab.
 */
export function openExternalLink(url: string): void {
  if (!/^https:\/\//i.test(url)) return;
  if (insideTelegram) {
    try {
      if (openLink.isAvailable()) {
        openLink(url);
        return;
      }
    } catch { /* fall through to the native bridge */ }
    try {
      const wa = (window as unknown as { Telegram?: { WebApp?: { openLink?: (link: string) => void } } }).Telegram?.WebApp;
      if (wa?.openLink) {
        wa.openLink(url);
        return;
      }
    } catch { /* fall through to a new tab */ }
  }
  window.open(url, '_blank', 'noopener');
}

export function haptic(kind: 'light' | 'medium' | 'success' | 'error' = 'light') {
  if (!insideTelegram) return;
  try {
    if (kind === 'success' || kind === 'error') {
      if (hapticFeedback.notificationOccurred.isAvailable()) hapticFeedback.notificationOccurred(kind);
    } else if (hapticFeedback.impactOccurred.isAvailable()) {
      hapticFeedback.impactOccurred(kind);
    }
  } catch { /* unsupported client */ }
}

/** Shows Telegram's native back button; returns a disposer. Not a React hook. */
export function bindTelegramBackButton(onBack: (() => void) | null): () => void {
  if (!insideTelegram || !backButton.isMounted()) return () => {};
  if (!onBack) {
    if (backButton.hide.isAvailable()) backButton.hide();
    return () => {};
  }
  if (backButton.show.isAvailable()) backButton.show();
  const off = backButton.onClick(onBack);
  return () => {
    off();
    if (backButton.hide.isAvailable()) backButton.hide();
  };
}

/** Telegram's bottom main button, used for the primary action of a screen. */
export function setTelegramMainButton(opts: { text: string; onClick: () => void; loading?: boolean; enabled?: boolean } | null): () => void {
  if (!insideTelegram) return () => {};
  try {
    if (!mainButton.isMounted()) mainButton.mount();
    if (!opts) {
      mainButton.setParams({ isVisible: false });
      return () => {};
    }
    mainButton.setParams({
      text: opts.text,
      isVisible: true,
      isEnabled: opts.enabled ?? true,
      isLoaderVisible: Boolean(opts.loading),
      backgroundColor: '#BF953F',
      textColor: '#000000',
    });
    const off = mainButton.onClick(opts.onClick);
    return () => {
      off();
      mainButton.setParams({ isVisible: false });
    };
  } catch {
    return () => {};
  }
}

function telegramInvoiceHost(): TelegramInvoiceHost | null {
  if (typeof window === 'undefined') return null;
  const root = window as unknown as { Telegram?: { WebApp?: TelegramInvoiceHost } };
  return root.Telegram?.WebApp ?? null;
}

function openInvoiceExternally(url: string): void {
  if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener');
}

export async function payWithStars(invoiceUrl: string): Promise<'paid' | 'cancelled' | 'failed' | 'pending'> {
  if (!insideTelegram) return openStarsInvoice(invoiceUrl, null, openInvoiceExternally);

  const host = telegramInvoiceHost();
  if (host?.openInvoice || host?.openTelegramLink) {
    return openStarsInvoice(invoiceUrl, host, openInvoiceExternally);
  }

  // SDK path only when the native bridge is missing. Its promise waits on invoice_closed.
  try {
    if (openInvoice.isAvailable()) {
      const status = await raceTimeout(
        Promise.resolve(openInvoice(invoiceUrl, 'url')),
        20_000,
        'openInvoice',
      );
      return normalizeStarsStatus(typeof status === 'string' ? status : undefined);
    }
  } catch (err) {
    console.warn('[TMA] SDK openInvoice failed, opening the invoice link', err);
  }
  return openStarsInvoice(invoiceUrl, host, openInvoiceExternally);
}
