import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppView } from '../types';
import { bindAppLocation, hashOpensKeyModal, productViewFromAnchor } from '../utils/appLocation';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('hashOpensKeyModal', () => {
  it('opens Settings for keys as well as settings and integrations', () => {
    expect(hashOpensKeyModal('#keys')).toBe(true);
    expect(hashOpensKeyModal('#KEYS')).toBe(true);
    expect(hashOpensKeyModal('#settings')).toBe(true);
    expect(hashOpensKeyModal('#integrations')).toBe(true);
    expect(hashOpensKeyModal('#instant_audit')).toBe(false);
    expect(hashOpensKeyModal('')).toBe(false);
  });
});

describe('productViewFromAnchor', () => {
  it('opens Instant Audit for a same page hash link', () => {
    const anchor = {
      getAttribute: (name: string) => (name === 'href' ? '/#instant_audit' : null),
      hasAttribute: () => false,
    };
    expect(productViewFromAnchor(anchor, 'http://localhost/')).toBe(AppView.INSTANT_AUDIT);
    expect(productViewFromAnchor({ ...anchor, target: '_blank' }, 'http://localhost/')).toBeNull();
  });
});

describe('bindAppLocation', () => {
  it('opens the key modal on first load of #keys', () => {
    const openKeyModal = vi.fn();
    vi.stubGlobal('window', {
      location: { hash: '#keys', href: 'http://localhost/#keys', pathname: '/', origin: 'http://localhost' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('history', { pushState: vi.fn(), replaceState: vi.fn() });
    const stop = bindAppLocation({
      openKeyModal,
      readView: () => null,
      currentView: () => AppView.LANDING,
      showView: () => {},
      openProduct: () => {},
    });
    expect(openKeyModal).toHaveBeenCalledTimes(1);
    stop();
  });

  it('notifies after pushState and then restores history', () => {
    const showView = vi.fn();
    const pushState = vi.fn();
    const replaceState = vi.fn();
    const history = { pushState, replaceState };
    vi.stubGlobal('window', {
      location: { hash: '', href: 'http://localhost/', pathname: '/', origin: 'http://localhost' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('history', history);
    const stop = bindAppLocation({
      openKeyModal: () => {},
      readView: () => AppView.INSTANT_AUDIT,
      currentView: () => AppView.LANDING,
      showView,
      openProduct: () => {},
    });
    history.pushState(null, '', '/#instant_audit');
    expect(pushState).toHaveBeenCalled();
    expect(showView).toHaveBeenCalledWith(AppView.INSTANT_AUDIT, false);
    stop();
    expect(history.pushState).toBe(pushState);
  });
});
