// Leaving a field can add or take away what is around it, and then what the person presses moves away before the click
// arrives. So that waits until the press has ended, but never for long: not every press has an end that the page hears of.
// A Mac sends none when the press opened a menu.

const STARTS = ["pointerdown", "mousedown"]; // After a finger went up, the mouse's events still come.
const ENDS = ["pointerup", "mouseup", "pointercancel", "dragend"];
const LONGEST = 1000;

export function watchPresses(page: EventTarget) {
  let isDown = false;
  let waiting: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  function start() {
    clearTimeout(timer);
    isDown = true;
  }
  function end() {
    clearTimeout(timer);
    timer = setTimeout(goOn); // The click comes right after the last of these.
  }
  function goOn() {
    const run = waiting;
    forget();
    isDown = false;
    run?.();
  }
  function forget() {
    clearTimeout(timer);
    clearTimeout(limit);
    limit = undefined;
    waiting = null;
  }
  for (const name of STARTS) page.addEventListener(name, start, true);
  for (const name of ENDS) page.addEventListener(name, end, true);
  return {
    /** Now, or once the press that is under way has ended, or has taken too long. */
    after(run: () => void) {
      if (!isDown) return run();
      waiting = run;
      limit ??= setTimeout(goOn, LONGEST);
    },
    stop() {
      forget();
      for (const name of STARTS) page.removeEventListener(name, start, true);
      for (const name of ENDS) page.removeEventListener(name, end, true);
    },
  };
}
