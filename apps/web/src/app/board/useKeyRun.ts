// A move by keyboard. The card goes on moving while its key is held down, and is saved once, when the key comes up.
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Spot } from "./moves";

export type Run = Spot & { id: string };

/** For a key that never comes up, as with some tools that send keys. A key held down repeats sooner than this. */
const NO_KEY_UP = 1200;

/** `onEnd`: the card is where the person wants it. */
export function useKeyRun(onEnd: (run: Run) => void) {
  const [run, setRun] = useState<Run | null>(null);
  const now = useRef({ run, onEnd, timer: undefined as ReturnType<typeof setTimeout> | undefined });
  now.current.onEnd = onEnd;

  const end = useCallback(() => {
    const { run, timer } = now.current;
    clearTimeout(timer);
    if (!run) return;
    now.current.run = null;
    setRun(null);
    now.current.onEnd(run);
  }, []);
  /** For what begins now and holds the board as it is: the card has to be where it was moved to by then. */
  const endNow = useCallback(() => {
    if (now.current.run) flushSync(end);
  }, []);
  const go = useCallback((next: Run) => {
    clearTimeout(now.current.timer);
    now.current.run = next;
    now.current.timer = setTimeout(end, NO_KEY_UP);
    setRun(next);
  }, []);

  useEffect(() => {
    const onKeyUp = ({ key }: KeyboardEvent) => {
      if (key.startsWith("Arrow")) end();
    };
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", end);
      end(); // The board leaves the page, and the move is still wanted.
    };
  }, []);

  return { run, go, endNow };
}
