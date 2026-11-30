/**
 * A frame-driven motion kit in the Remotion style, with no Remotion dependency.
 * Every visual value is a pure function of progress (0 to 1), so a frame looks the
 * same however it was reached: playing, dragging a page, or jumping straight to the end.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';

export type Easing = (t: number) => number;

/** Cubic bezier easing, solved the way CSS solves it. */
export function bezier(x1: number, y1: number, x2: number, y2: number): Easing {
  const ax = 3 * x1 - 3 * x2 + 1;
  const bx = 3 * x2 - 6 * x1;
  const cx = 3 * x1;
  const ay = 3 * y1 - 3 * y2 + 1;
  const by = 3 * y2 - 6 * y1;
  const cy = 3 * y1;
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
  const slopeX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i += 1) {
      const error = sampleX(t) - x;
      if (Math.abs(error) < 1e-5) return sampleY(t);
      const slope = slopeX(t);
      if (Math.abs(slope) < 1e-6) break;
      t -= error / slope;
    }
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 24; i += 1) {
      const value = sampleX(t);
      if (Math.abs(value - x) < 1e-5) break;
      if (value < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return sampleY(t);
  };
}

/** Fast settle with no overshoot: Remotion's default entrance curve. */
export const EASE_OUT = bezier(0.16, 1, 0.3, 1);
/** A page turn: slow lift, quick sweep, soft landing. */
export const EASE_TURN = bezier(0.645, 0.045, 0.355, 1);

/** Maps input in [a, b] to output in [c, d], clamped at both ends, with optional easing. */
export function interpolate(
  input: number,
  [a, b]: readonly [number, number],
  [c, d]: readonly [number, number],
  easing: Easing = (t) => t,
): number {
  if (b === a) return input >= b ? d : c;
  const t = Math.min(1, Math.max(0, (input - a) / (b - a)));
  return c + (d - c) * easing(t);
}

/** Local 0 to 1 progress for a stagger window inside a longer timeline. */
export function segment(progress: number, start: number, end: number, easing: Easing = EASE_OUT): number {
  return interpolate(progress, [start, end], [0, 1], easing);
}

export function prefersReducedMotionNow(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

/**
 * Plays a timeline once from 0 to 1 after `active` turns true.
 * Server render and reduced motion return the final frame, so nothing is hidden.
 */
export function usePlayOnce(active: boolean, durationMs: number): number {
  const [progress, setProgress] = useState(() => (typeof window === 'undefined' ? 1 : 0));
  const done = useRef(false);

  useEffect(() => {
    if (done.current || !active) return;
    if (prefersReducedMotionNow()) {
      done.current = true;
      setProgress(1);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const next = Math.min(1, (now - start) / durationMs);
      setProgress(next);
      if (next < 1) raf = requestAnimationFrame(tick);
      else done.current = true;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, durationMs]);

  return progress;
}

/** True once the element has been on screen. Clipping by a scrolling page counts. */
export function useSeen<T extends Element>(): [RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || seen) return;
    if (typeof IntersectionObserver === 'undefined') {
      setSeen(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { threshold: 0.35 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [seen]);
  return [ref, seen];
}

/** Counts a display value such as "12.7M", "A$79" or "60.45%" up from zero, keeping its format. */
export function countUp(display: string, progress: number): string {
  const match = /^(\D*?)(\d[\d,]*(?:\.\d+)?)(.*)$/.exec(display);
  if (!match || progress >= 1) return display;
  const [, prefix, number, suffix] = match;
  const target = Number(number.replace(/,/g, ''));
  const decimals = number.includes('.') ? number.split('.')[1].length : 0;
  const value = target * progress;
  const text = value.toLocaleString('en-AU', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return `${prefix}${number.includes(',') ? text : text.replace(/,/g, '')}${suffix}`;
}
