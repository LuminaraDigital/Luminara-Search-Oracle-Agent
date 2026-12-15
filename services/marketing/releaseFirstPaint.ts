import { isMarketingView, resolveAppView } from '../../utils/marketingRoutes';

export function dismissFirstPaint(): void {
  document.getElementById('lx-first-paint')?.remove();
  document.documentElement.classList.remove('lx-fp-live');
}

function locationOpensAppView(): boolean {
  const view = resolveAppView(location.pathname || '/', location.hash || '');
  return view !== null && !isMarketingView(view);
}

export function bindFirstPaintDismissal(): void {
  const node = document.getElementById('lx-first-paint');
  if (!node) {
    dismissFirstPaint();
    return;
  }
  const path = node.getAttribute('data-path') || '/';
  let dropped = false;
  const drop = () => {
    if (dropped) return;
    dropped = true;
    dismissFirstPaint();
    window.removeEventListener('popstate', onNav);
    window.removeEventListener('hashchange', onNav);
  };
  const onNav = () => {
    const now = (location.pathname || '/').replace(/\/+$/, '') || '/';
    if (now !== path || locationOpensAppView()) drop();
  };
  if (locationOpensAppView()) {
    drop();
    return;
  }
  window.addEventListener('popstate', onNav);
  window.addEventListener('hashchange', onNav);
  const { pushState, replaceState } = history;
  history.pushState = function (data: unknown, unused: string, url?: string | URL | null) {
    pushState.call(history, data, unused, url);
    onNav();
  };
  history.replaceState = function (data: unknown, unused: string, url?: string | URL | null) {
    replaceState.call(history, data, unused, url);
    onNav();
  };
}
