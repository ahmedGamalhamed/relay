// The filter of a board, on the page.
import { useDeferredValue, useEffect, useLayoutEffect, useState } from "react";
import { useLocation } from "react-router";
import type { Filter } from "@relay/shared";
import { keepFilter } from "./keep-filter";
import { useBrowser } from "./useBrowser";

export type BoardFilter = ReturnType<typeof useFilter>;

export function useFilter(onRepo = false) {
  const { key } = useLocation();
  const browser = useBrowser();
  const [kept] = useState(() => keepFilter(browser, onRepo, (next) => draw(next)));
  const [filter, draw] = useState<Filter>(kept.filter);
  useLayoutEffect(() => kept.moved(), [key]);
  useEffect(() => kept.leave, []);
  const { change, find, clear, keep } = kept;
  return {
    filter,
    /** The same for the board, which is drawn when there is time for it, so that typing never waits. */
    shown: useDeferredValue(filter),
    change,
    find,
    /** Always the same function, so the board isn't drawn again for it. */
    clear,
    keep,
  };
}
