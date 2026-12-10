import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

const STEP_MS = 22;

// A layout effect puts the new line in place before paint; on a server it is a plain effect.
const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * How a new line arrives: typed out, or at once. A line that arrives while the last one is still
 * being typed shows whole, so a burst of events never restarts the typing again and again.
 */
export function typingPlan(animate: boolean, previousStillTyping: boolean): 'type' | 'instant' {
  return animate && !previousStillTyping ? 'type' : 'instant';
}

/** The characters of `text` shown so far. */
export function useTypedText(text: string, animate: boolean): string {
  const [count, setCount] = useState(animate ? 0 : text.length);
  const typing = useRef(false);
  useBeforePaint(() => {
    if (typingPlan(animate, typing.current) === 'instant') {
      typing.current = false;
      setCount(text.length);
      return undefined;
    }
    typing.current = true;
    setCount(0);
    let n = 0;
    const timer = window.setInterval(() => {
      n += 1;
      setCount(n);
      if (n >= text.length) { typing.current = false; window.clearInterval(timer); }
    }, STEP_MS);
    return () => window.clearInterval(timer);
  }, [text, animate]);
  return text.slice(0, count);
}

/**
 * The current step typed out with a caret. Screen readers get the whole line at once (the typing
 * is hidden from them), and the caret blinks a few times then holds still.
 */
export const TypedLine: React.FC<{ text: string; animate: boolean; live: boolean }> = ({ text, animate, live }) => {
  const shown = useTypedText(text, animate);
  return (
    <p className="ob-typed">
      <span className="ob-sr">{text}</span>
      <span aria-hidden="true">{shown}{live && <span className="ob-caret" />}</span>
    </p>
  );
};
