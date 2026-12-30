// How the person wants to see this board, on the page.
import { useCallback, useMemo, useRef, useState } from "react";
import { fittingPrefs, firstPrefs, keepPrefs, keptPrefs, type Prefs } from "./prefs";

type Options = {
  /** From `prefsPage`. Null until that is known. */
  page: string | null;
  shared: boolean;
  manyRepos: boolean;
  /** An old address asked for the list. That is for now, and isn't kept. */
  asList?: boolean;
  /** The person chose a layout, so what the address asked for is over. */
  onLayout?: () => void;
};

/** The same object until a setting changes, as a board is drawn again for a new one. */
export type Display = ReturnType<typeof useDisplay>;

export function useDisplay({ page, shared, manyRepos, asList = false, onLayout }: Options) {
  // Held here too, for a browser that refuses to keep it.
  const read = () => ({ page, kept: page === null ? {} : keptPrefs(page) });
  const [{ page: from, kept }, setKept] = useState(read);
  if (from !== page) setKept(read());
  const prefs = useMemo(() => {
    const own = fittingPrefs(kept, firstPrefs({ shared, manyRepos }));
    return asList ? { ...own, layout: "list" as const } : own;
  }, [kept, shared, manyRepos, asList]);
  const chosen = useRef(onLayout);
  chosen.current = onLayout;
  const change = useCallback(
    (change: Partial<Prefs>) => {
      if (page !== null) keepPrefs(page, change);
      setKept((now) => ({ page, kept: { ...now.kept, ...change } }));
      if (change.layout) chosen.current?.();
    },
    [page],
  );
  return useMemo(() => ({ prefs, change }), [prefs, change]);
}
