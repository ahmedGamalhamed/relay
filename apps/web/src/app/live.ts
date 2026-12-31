// When a screen asks for its data, and which answers it drops. It needs no browser, so the tests can run it.

export const REFRESH_EVERY = 15_000;
/** An answer that takes longer counts as failed. One that never came would end the refreshing for good. */
export const REFRESH_LIMIT = 30_000;

type Screen<T> = {
  /** Asks because the screen opened, or because a person did something. */
  load: () => Promise<T>;
  /** Asks without anyone noticing, so a failure is ignored, unless `isGone`. Without it, the screen only loads. */
  refresh?: (signal: AbortSignal) => Promise<T>;
  show: (data: T) => void;
  fail: (error: unknown) => void;
  /** Whether a failure says that what the screen shows was deleted. It would stay on screen for good otherwise. */
  isGone?: (error: unknown) => boolean;
  visible: () => boolean;
};

export function keepLoaded<T>({ load, refresh, show, fail, isGone, visible }: Screen<T>) {
  let turn = 0; // Goes up when an answer on its way is no longer wanted.
  let loading = false; // From a load's start until its answer is shown.
  let refreshing = false;
  let paused = false;
  let left = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function wait() {
    clearTimeout(timer);
    if (refresh && visible() && !paused && !left) timer = setTimeout(ask, REFRESH_EVERY);
  }

  async function ask() {
    if (!refresh || loading || refreshing || paused) return wait();
    clearTimeout(timer);
    const mine = turn;
    refreshing = true;
    const limit = new AbortController();
    const late = setTimeout(() => limit.abort(), REFRESH_LIMIT);
    const showAnswer = await refresh(limit.signal).then((data) => () => show(data), (error) => (isGone?.(error) ? () => fail(error) : null));
    clearTimeout(late);
    refreshing = false;
    if (mine !== turn) return; // Whatever ended this turn has started the timer again.
    showAnswer?.();
    wait();
  }

  async function reload() {
    if (left) return;
    const mine = ++turn;
    loading = true;
    wait();
    const showAnswer = await load().then((data) => () => show(data), (error) => () => fail(error));
    if (mine !== turn || paused) return;
    loading = false;
    showAnswer();
  }

  return {
    load: reload,
    /** The person changed the data on screen, so answers asked for before that are old. */
    changed() {
      turn++;
      loading = false;
      wait();
    },
    /** Nothing new is shown during a pause. A load that met one is asked for again when it ends. */
    pause(on: boolean) {
      if (on === paused) return;
      paused = on;
      turn++;
      if (loading && !on) void reload();
      else wait();
    },
    /** The tab was hidden, or came back into view. */
    seen() {
      if (visible()) void ask();
      else clearTimeout(timer);
    },
    /** Back or Forward brought the page back as it was left, so a load that was on its way may never be answered. */
    restored() {
      if (loading) void reload();
      else if (visible()) void ask();
    },
    leave() {
      left = true;
      turn++;
      clearTimeout(timer);
    },
  };
}

export type Loaded<T, E> = { path: string; data: T | null; error: E | null };

/** The state with this answer in it. When nothing changed it's the very same state, so nothing renders again. */
export function withData<T, E>(old: Loaded<T, E>, path: string, data: T): Loaded<T, E> {
  if (old.path !== path || JSON.stringify(old.data) !== JSON.stringify(data)) return { path, data, error: null };
  return old.error ? { ...old, error: null } : old;
}
