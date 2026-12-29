// The filter of a board, as the person has it, and what its address says. The address follows, so that a reload keeps the
// filter and it can be shared. It needs no browser, so the tests can run it.
import type { Filter } from "@relay/shared";
import { queryOf, readFilter, writeFilter } from "./filters.ts";
import { isTicketApart, type Browser } from "./open-ticket.ts";

/** How long after the last key the address gets what is in Find. Safari refuses more than 100 changes in 30 seconds. */
const TYPED = 500;

export function keepFilter(browser: Browser, onRepo: boolean, draw: (filter: Filter) => void) {
  const read = (search: string) => readFilter(new URLSearchParams(search), onRepo);
  let place = browser.here();
  let filter = read(place.search);
  let written = queryOf(filter, onRepo); // What the address says.
  let timer: ReturnType<typeof setTimeout> | undefined;

  function show(next: Filter) {
    filter = next;
    draw(filter);
  }
  function stopWaiting() {
    clearTimeout(timer);
    timer = undefined;
  }

  /** The address changed, or can have. One that this didn't write, as with Back or a link, takes the place of what the person has. */
  function moved() {
    const from = place;
    const now = browser.here();
    if (now.pathname !== from.pathname) return stopWaiting(); // This board is on its way out.
    place = now;
    const query = queryOf(read(now.search), onRepo);
    // Opening or closing a ticket isn't about the filter, which can have changed since that step.
    if (isTicketApart(from, now)) {
      written = query;
      return save();
    }
    if (query === written) return;
    stopWaiting();
    written = query;
    show(read(now.search));
  }

  function save() {
    stopWaiting();
    const query = queryOf(filter, onRepo);
    if (query === written || browser.here().pathname !== place.pathname) return;
    written = query;
    const { search, state } = browser.here();
    const all = writeFilter(new URLSearchParams(search), filter, onRepo).toString();
    // The same step in the history, with what it knows of the ticket beside the board.
    browser.replace(all && `?${all}`, state);
    place = browser.here();
  }

  function change(next: Filter) {
    show(next);
    save();
  }

  return {
    filter: () => filter,
    moved,
    change,
    find(text: string) {
      show({ ...filter, find: text });
      clearTimeout(timer);
      timer = setTimeout(() => {
        moved(); // The person can have gone back since, and the page not have heard yet.
        save();
      }, TYPED);
    },
    clear: () => change(read("")),
    /** Puts what was typed into the address now, before the person goes on to something else. */
    keep() {
      if (timer !== undefined) save();
    },
    leave: stopWaiting,
  };
}
