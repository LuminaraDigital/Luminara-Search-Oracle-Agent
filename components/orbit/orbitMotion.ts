import { useCallback, useEffect, useState } from 'react';

/**
 * Orbit motion state (Track TM1.5). Calm mode is the in-app switch that stills everything; the
 * OS setting `prefers-reduced-motion` does the same in CSS. The one loop that exists (resting
 * breath) also pauses while the tab is hidden.
 */
export const CALM_KEY = 'lx_orbit_calm';

export function readCalm(storage: Pick<Storage, 'getItem'> | null): boolean {
  try {
    return storage?.getItem(CALM_KEY) === 'on';
  } catch {
    return false;
  }
}

export function writeCalm(storage: Pick<Storage, 'setItem'> | null, calm: boolean): void {
  try {
    storage?.setItem(CALM_KEY, calm ? 'on' : 'off');
  } catch {
    /* private mode: Calm lasts this page only */
  }
}

/** JavaScript-driven motion (typing, the comet) runs only when neither Calm mode nor the OS asks for stillness. */
export function motionAllowed(calm: boolean, prefersReduced: boolean): boolean {
  return !calm && !prefersReduced;
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function reducedNow(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** With `enabled` false (stage flag off) nothing is read, listened to or classed: Orbit is exactly TM1. */
export function useOrbitMotion(enabled: boolean) {
  const [calm, setCalmState] = useState(() => enabled && readCalm(storage()));
  const [hidden, setHidden] = useState(() => enabled && typeof document !== 'undefined' && document.hidden);
  const [reduced, setReduced] = useState(() => enabled && reducedNow());

  useEffect(() => {
    if (!enabled) return undefined;
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    const query = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    const onQuery = () => setReduced(Boolean(query?.matches));
    query?.addEventListener?.('change', onQuery);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      query?.removeEventListener?.('change', onQuery);
    };
  }, [enabled]);

  const setCalm = useCallback((next: boolean) => {
    writeCalm(storage(), next);
    setCalmState(next);
  }, []);

  return { calm, setCalm, hidden, animate: motionAllowed(calm, reduced) };
}
