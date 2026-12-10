import React, { useEffect, useState } from 'react';

const STEP_MS = 22;

/** The characters of `text` shown so far. With `animate` off the whole line is there at once. */
export function useTypedText(text: string, animate: boolean): string {
  const [count, setCount] = useState(animate ? 0 : text.length);
  useEffect(() => {
    if (!animate) { setCount(text.length); return undefined; }
    setCount(0);
    let n = 0;
    const timer = window.setInterval(() => {
      n += 1;
      setCount(n);
      if (n >= text.length) window.clearInterval(timer);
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
