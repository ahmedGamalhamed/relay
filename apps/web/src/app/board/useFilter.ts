// The filter of a board. The person's own is ahead of the address, which has it a moment later, so that a reload keeps it
// and it can be shared.
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { Filter } from "@relay/shared";
import { followAddress, queryOf, readFilter, writeFilter, type Own } from "./filters";

/** How long after the last key the address gets what is in Find. Safari refuses more than 100 changes in 30 seconds. */
const TYPED = 500;

export type BoardFilter = ReturnType<typeof useFilter>;

export function useFilter(onRepo = false) {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const inAddress = useMemo(() => readFilter(new URLSearchParams(search), onRepo), [search, onRepo]);
  const [own, setOwn] = useState<Own>({ filter: inAddress, seen: queryOf(inAddress, onRepo), sent: [] });
  const now = followAddress(own, queryOf(inAddress, onRepo), inAddress);
  if (now !== own) setOwn(now);
  const { filter } = now;

  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  function write(next: Filter) {
    clearTimeout(timer.current);
    timer.current = undefined;
    const params = new URLSearchParams(window.location.search); // The router can be a moment behind it.
    const query = queryOf(next, onRepo);
    if (query === queryOf(readFilter(params, onRepo), onRepo)) return;
    setOwn((old) => ({ ...old, sent: query === old.seen ? [] : [...old.sent, query] }));
    const all = writeFilter(params, next, onRepo).toString();
    // The same step in the history, with what it knows of the ticket beside the board.
    void navigate({ pathname, search: all && `?${all}`, hash }, { replace: true, state });
  }
  const latest = useRef({ write, filter });
  latest.current = { write, filter };
  function change(next: Filter) {
    setOwn((old) => ({ ...old, filter: next }));
    write(next);
  }

  return {
    filter,
    /** The same for the board, which is drawn when there is time for it, so that typing never waits. */
    shown: useDeferredValue(filter),
    change,
    find(text: string) {
      setOwn((old) => ({ ...old, filter: { ...old.filter, find: text } }));
      clearTimeout(timer.current);
      timer.current = setTimeout(() => latest.current.write(latest.current.filter), TYPED);
    },
    /** Always the same function, so the board isn't drawn again for it. */
    clear: useCallback(() => {
      const none = readFilter(new URLSearchParams(), onRepo);
      setOwn((old) => ({ ...old, filter: none }));
      latest.current.write(none);
    }, []),
    /** Puts what was typed into the address now, before the person goes on to something else. */
    keep() {
      if (timer.current !== undefined) write(filter);
    },
  };
}
