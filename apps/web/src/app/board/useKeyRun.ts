// A move by keyboard. The card goes on moving while its key is held down, and is saved once, when the key comes up. Some go on
// until Alt or Shift comes up, as another press of the arrow would be for another card once they are saved: the selected
// ones, which aren't selected any more by then, and those on a phone, which are in a column that it doesn't show.
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Run } from "./moves";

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
    if (!next.lasts) now.current.timer = setTimeout(end, NO_KEY_UP);
    setRun(next);
  }, []);

  useEffect(() => {
    const onKeyUp = ({ key }: KeyboardEvent) => {
      if (key.startsWith("Arrow") && !now.current.run?.lasts) end();
    };
    /** Any other event tells as well, should that key have come up where the page couldn't hear it. */
    const onLetGo = ({ altKey, shiftKey }: KeyboardEvent | PointerEvent) => {
      if (now.current.run?.lasts && !altKey && !shiftKey) end();
    };
    const tells = ["keyup", "keydown", "pointermove", "pointerdown"] as const;
    window.addEventListener("keyup", onKeyUp);
    for (const name of tells) window.addEventListener(name, onLetGo, true);
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("keyup", onKeyUp);
      for (const name of tells) window.removeEventListener(name, onLetGo, true);
      window.removeEventListener("blur", end);
      end(); // The board leaves the page, and the move is still wanted.
    };
  }, []);

  /** The one that is on now, also before the page is drawn again. */
  const runNow = useCallback(() => now.current.run, []);

  return { run, runNow, go, endNow };
}
