// When a board asks the server for closed tickets that it doesn't have: the older ones, how many there are, and those that a
// filter finds. It needs no browser, so the tests can run it.
import type { ClosedData } from "../types.ts";
import { withList, withMore, type ClosedList, type FoundList } from "./closed.ts";

/** After the last change of a filter. */
const WAIT = 300;

export type State = {
  /** By the ids of the closed columns, as are the others. */
  lists: Record<string, ClosedList>;
  /** What the filter found. */
  found: Record<string, FoundList>;
  /** The filter that got no answer. */
  failed: Record<string, string>;
};
export const NOTHING_ASKED: State = { lists: {}, found: {}, failed: {} };

/** What the board shows. */
export type Shown = {
  /** The filter's, or empty without one. */
  query: string;
  /** The ids of all closed columns. */
  closed: string[];
  /** Those that can have more tickets than were sent. */
  full: string[];
  /** Goes up when this person saved something. */
  saves: number;
};

type Page = {
  ask: (columnId: string, skip: number, query: string) => Promise<ClosedData>;
  draw: (state: State) => void;
  /** An answer has the number of tickets in a column, as it was at `askedAt`. */
  counted: (columnId: string, askedAt: number) => void;
};

export function keepClosed(page: Page) {
  let state = NOTHING_ASKED;
  let shown: Shown = { query: "", closed: [], full: [], saves: 0 };
  let isFirst = true;
  let turn = 0; // Goes up with every change of the filter. An answer to an earlier one is dropped.
  let timer: ReturnType<typeof setTimeout> | undefined;

  function draw(next: Partial<State>) {
    state = { ...state, ...next };
    page.draw(state);
  }

  async function load(columnId: string, skip = 0) {
    const askedAt = performance.now();
    const answer = await page.ask(columnId, skip, "");
    draw({ lists: { ...state.lists, [columnId]: withList(state.lists[columnId], answer, askedAt) } });
    if (!shown.query) page.counted(columnId, askedAt); // A search can still be on its way, and has to know what was moved before it.
  }

  /** Asks what the filter finds in a column, for as many tickets as it shows by now, or for the next ones. */
  async function search(columnId: string, next?: number) {
    const { query } = shown;
    const mine = turn;
    const known = () => (state.found[columnId]?.query === query ? state.found[columnId] : undefined);
    const askedAt = performance.now();
    try {
      if (next !== undefined && known()) {
        const answer = await page.ask(columnId, next, query);
        if (mine === turn) draw({ found: { ...state.found, [columnId]: withMore(state.found[columnId], answer) } });
        return;
      }
      let list: FoundList = { cards: [], total: 0, askedAt, query };
      let had: number;
      do {
        had = list.cards.length;
        const answer = await page.ask(columnId, had, query);
        if (mine !== turn) return;
        list = withMore(list, answer);
      } while (list.cards.length > had && list.cards.length < Math.min(known()?.cards.length ?? 0, list.total));
      const { [columnId]: _, ...failed } = state.failed;
      const isOlder = (known()?.askedAt ?? askedAt) > askedAt;
      draw({ failed, ...(!isOlder && { found: { ...state.found, [columnId]: list } }) });
    } catch (cause) {
      if (mine === turn) draw({ failed: { ...state.failed, [columnId]: query } });
      throw cause;
    }
  }

  // Without an answer, a column says "50+", and what a filter leaves says so too.
  const quietly = (asking: Promise<void>) => void asking.catch(() => undefined);
  const searchAll = (ids: string[]) => ids.forEach((id) => quietly(search(id)));

  function settle() {
    timer = undefined;
    if (shown.query) searchAll(shown.closed);
    else draw({ found: {} }); // It would be old by the time that this filter comes back.
  }

  return {
    /** The board shows this now. What was only drawn, and thrown away, doesn't count. */
    shows(next: Shown) {
      const old = shown;
      shown = next;
      // The board has all tickets of these now. What was loaded can be deleted, and would come back once the column is full again.
      const emptied = old.full.filter((id) => !next.full.includes(id));
      if (emptied.some((id) => state.lists[id])) draw({ lists: Object.fromEntries(Object.entries(state.lists).filter(([id]) => !emptied.includes(id))) });
      // A board that refreshed by itself asks for nothing again. A column that wasn't there before was never asked for.
      const missing = (now: string[], before: string[]) => (next.saves === old.saves ? now.filter((id) => !before.includes(id)) : now);
      missing(next.full, old.full).forEach((id) => quietly(load(id)));
      if (next.query !== old.query && !isFirst) {
        turn += 1;
        clearTimeout(timer);
        timer = setTimeout(settle, WAIT);
      } else if (next.query && !timer) {
        // What was found and never loaded can't be checked against the cards, so its number would stay.
        const isShort = (id: string) => emptied.includes(id) && (state.found[id]?.total ?? 0) > state.found[id]?.cards.length;
        const asks = missing(next.closed, old.closed);
        searchAll(next.closed.filter((id) => asks.includes(id) || isShort(id)));
      }
      isFirst = false;
    },
    load,
    search,
    /** After this person moved a ticket into or out of these columns. */
    recount(columns: string[]) {
      for (const id of columns) {
        if (shown.full.includes(id)) quietly(load(id));
        if (shown.query) quietly(search(id));
      }
    },
    /** Asks once more where the filter got no answer. */
    again: () => Promise.all(shown.closed.filter((id) => state.failed[id] === shown.query && state.found[id]?.query !== shown.query).map((id) => search(id))),
    leave: () => clearTimeout(timer),
  };
}
