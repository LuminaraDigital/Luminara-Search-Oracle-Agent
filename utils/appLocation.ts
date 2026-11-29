import type { AppView } from '../types';
import { sameDocumentProductView } from './marketingRoutes';

const KEY_MODAL_HASHES = new Set(['SETTINGS', 'INTEGRATIONS', 'KEYS']);

/** True when this hash should open Settings. Includes #keys, not only #settings. */
export function hashOpensKeyModal(hash: string): boolean {
  return KEY_MODAL_HASHES.has(hash.replace(/^#/, '').toUpperCase());
}

type AnchorLike = {
  target?: string;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
};

/** Product view for a same page anchor, or null when the browser should follow the link. */
export function productViewFromAnchor(anchor: AnchorLike, currentHref: string): AppView | null {
  if (anchor.target === '_blank' || anchor.hasAttribute('download')) return null;
  const href = anchor.getAttribute('href');
  if (!href || href.startsWith('mailto:') || href.startsWith('tel:')) return null;
  let url: URL;
  try {
    url = new URL(href, currentHref);
  } catch {
    return null;
  }
  const here = new URL(currentHref);
  if (url.origin !== here.origin) return null;
  return sameDocumentProductView(here.pathname, url.pathname, url.hash);
}

export type AppLocationHandlers = {
  openKeyModal: () => void;
  readView: () => AppView | null;
  currentView: () => AppView;
  showView: (next: AppView, withContinuum: boolean) => void;
  openProduct: (next: AppView) => void;
};

/**
 * Keep the open screen in step with the URL.
 * pushState and replaceState do not fire hashchange, so those two are wrapped here.
 */
export function bindAppLocation(handlers: AppLocationHandlers): () => void {
  const apply = (withContinuum: boolean) => {
    if (hashOpensKeyModal(window.location.hash)) {
      handlers.openKeyModal();
      return;
    }
    const next = handlers.readView();
    if (!next || next === handlers.currentView()) return;
    handlers.showView(next, withContinuum);
  };
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest('a');
    if (!anchor) return;
    const next = productViewFromAnchor(anchor, window.location.href);
    if (!next) return;
    event.preventDefault();
    handlers.openProduct(next);
  };
  if (hashOpensKeyModal(window.location.hash)) handlers.openKeyModal();

  const previousPush = history.pushState;
  const previousReplace = history.replaceState;
  history.pushState = function (data: unknown, unused: string, url?: string | URL | null) {
    previousPush.call(history, data, unused, url);
    apply(false);
  };
  history.replaceState = function (data: unknown, unused: string, url?: string | URL | null) {
    previousReplace.call(history, data, unused, url);
    apply(false);
  };
  const onHash = () => apply(true);
  window.addEventListener('hashchange', onHash);
  window.addEventListener('popstate', onHash);
  document.addEventListener('click', onClick);
  return () => {
    window.removeEventListener('hashchange', onHash);
    window.removeEventListener('popstate', onHash);
    document.removeEventListener('click', onClick);
    history.pushState = previousPush;
    history.replaceState = previousReplace;
  };
}
