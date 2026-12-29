// Asks for the closed tickets that the board doesn't have: the older ones, how many there are, and those that a filter finds.
import { CLOSED_STATUSES } from "@relay/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { BoardColumn } from "../logic";
import type { BoardData, ClosedData } from "../types";
import { isFull, withList, withMore, type ClosedList, type FoundList } from "./closed";

/** After the last change of a filter. */
const WAIT = 300;

export const isClosed = ({ status }: Pick<BoardColumn, "status">) => CLOSED_STATUSES.includes(status);

type Options = {
  data: BoardData | null;
  /** The page's own part of the address. */
  address: string;
  /** The filter's, or empty without one. */
  query: string;
  /** Goes up when everything on the page is loaded again. */
  version: number;
  /** Always the same function. */
  onCounted: (columnId: string, askedAt: number) => void;
};

export function useClosed({ data, address, query, version, onCounted }: Options) {
  const [lists, setLists] = useState<Record<string, ClosedList>>({});
  const [found, setFound] = useState<Record<string, FoundList>>({});
  const [failed, setFailed] = useState<Record<string, string>>({}); // The query that got no answer, by column.
  const now = useRef({ query, found, shared: false });
  now.current = { query, found, shared: data?.shared ?? false };

  const ask = useCallback(
    (columnId: string, skip: number, filter = "") =>
      api<ClosedData>(`board/closed?${address}&${new URLSearchParams({ [now.current.shared ? "column" : "status"]: columnId, skip: String(skip) })}${filter && `&${filter}`}`),
    [address],
  );
  const load = useCallback(
    async (columnId: string, skip = 0) => {
      const askedAt = performance.now();
      const answer = await ask(columnId, skip);
      setLists((old) => ({ ...old, [columnId]: withList(old[columnId], answer, askedAt) }));
      if (!now.current.query) onCounted(columnId, askedAt); // A search can still be on its way, and has to know what was moved before it.
    },
    [ask],
  );
  /** Asks what the filter finds in a column, for as many tickets as it shows by now, or for the next ones. An answer to an older filter is dropped. */
  const search = useCallback(
    async (columnId: string, next?: number) => {
      const { query } = now.current;
      const isOld = () => now.current.query !== query;
      const known = () => (now.current.found[columnId]?.query === query ? now.current.found[columnId] : undefined);
      const askedAt = performance.now();
      try {
        if (next !== undefined && known()) {
          const answer = await ask(columnId, next, query);
          if (!isOld()) setFound((old) => ({ ...old, [columnId]: withMore(old[columnId], answer) }));
          return;
        }
        let list: FoundList = { cards: [], total: 0, askedAt, query };
        let had: number;
        do {
          had = list.cards.length;
          const answer = await ask(columnId, had, query);
          if (isOld()) return;
          list = withMore(list, answer);
        } while (list.cards.length > had && list.cards.length < Math.min(known()?.cards.length ?? 0, list.total));
        setFound((old) => (old[columnId]?.query === query && old[columnId].askedAt > askedAt ? old : { ...old, [columnId]: list }));
        setFailed(({ [columnId]: _, ...others }) => others);
      } catch (cause) {
        if (!isOld()) setFailed((old) => ({ ...old, [columnId]: query }));
        throw cause;
      }
    },
    [ask],
  );
  // Without an answer, the column says "50+".
  const quietly = (loading: Promise<void>) => void loading.catch(() => undefined);

  // The board has all tickets of the other closed columns.
  const full = useMemo(() => (data ? data.columns.filter((column) => isClosed(column) && isFull(data.cards, column.status)).map(({ id }) => id) : []), [data]);
  useEffect(() => full.forEach((id) => quietly(load(id))), [full.join(), version]);

  // A new object after every change: someone who types a letter and takes it back needs an answer again, as the first was dropped.
  const [settled, setSettled] = useState({ query });
  const last = useRef<string | null>(query);
  useEffect(() => {
    if (query === last.current) return;
    const timer = setTimeout(() => {
      last.current = query;
      setSettled({ query });
    }, WAIT);
    return () => {
      clearTimeout(timer);
      last.current = null;
    };
  }, [query]);
  const closed = data ? data.columns.filter(isClosed).map(({ id }) => id) : [];
  useEffect(() => {
    if (!settled.query) setFound({}); // It would be old by the time that this filter comes back.
    else if (settled.query === now.current.query) closed.forEach((id) => quietly(search(id)));
  }, [settled, version, closed.join()]);

  return {
    lists,
    found,
    failed,
    full,
    load,
    search,
    /** After this person moved a ticket into or out of these columns. */
    recount(columns: string[]) {
      for (const id of columns) {
        if (full.includes(id)) quietly(load(id));
        if (now.current.query) quietly(search(id));
      }
    },
  };
}
