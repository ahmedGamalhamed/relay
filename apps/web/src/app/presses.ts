// Leaving a field can add or take away what is around it, and then what the person presses moves away before the click
// arrives. So that waits until the press has ended.

const STARTS = ["pointerdown", "mousedown"]; // After a finger went up, the mouse's events still come.
const ENDS = ["pointerup", "mouseup", "pointercancel", "dragend"];

export function watchPresses(page: EventTarget) {
  let isDown = false;
  let waiting: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function start() {
    clearTimeout(timer);
    isDown = true;
  }
  function end() {
    clearTimeout(timer);
    // The click comes right after the last of these.
    timer = setTimeout(() => {
      const run = waiting;
      isDown = false;
      waiting = null;
      run?.();
    });
  }
  for (const name of STARTS) page.addEventListener(name, start, true);
  for (const name of ENDS) page.addEventListener(name, end, true);
  return {
    /** Now, or once the press that is under way has ended. */
    after(run: () => void) {
      if (isDown) waiting = run;
      else run();
    },
    stop() {
      clearTimeout(timer);
      waiting = null;
      for (const name of STARTS) page.removeEventListener(name, start, true);
      for (const name of ENDS) page.removeEventListener(name, end, true);
    },
  };
}
