// The closed tickets that a board asks for by itself, on the page.
import { CLOSED_STATUSES } from "@relay/shared";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { BoardColumn } from "../logic";
import type { BoardData, ClosedData } from "../types";
import { isFull } from "./closed";
import { keepClosed, NOTHING_ASKED } from "./keep-closed";

export const isClosed = ({ status }: Pick<BoardColumn, "status">) => CLOSED_STATUSES.includes(status);

type Options = {
  data: BoardData | null;
  /** The page's own part of the address. */
  address: string;
  /** The filter's, or empty without one. */
  query: string;
  /** Goes up when this person saved something. */
  version: number;
  /** Always the same function. */
  onCounted: (columnId: string, askedAt: number) => void;
};

export function useClosed({ data, address, query, version, onCounted }: Options) {
  const [state, draw] = useState(NOTHING_ASKED);
  const now = useRef({ address, by: "status" });
  const [kept] = useState(() =>
    keepClosed({
      ask: (columnId, skip, filter) => api<ClosedData>(`board/closed?${now.current.address}&${new URLSearchParams({ [now.current.by]: columnId, skip: String(skip) })}${filter && `&${filter}`}`),
      draw,
      counted: onCounted,
    }),
  );
  // The board has all tickets of the other closed columns.
  const full = useMemo(() => (data ? data.columns.filter((column) => isClosed(column) && isFull(data.cards, column.status)).map(({ id }) => id) : []), [data]);
  const closed = data ? data.columns.filter(isClosed).map(({ id }) => id) : [];
  // Not while drawing: what is drawn in the background can be thrown away, and then the page never showed it.
  useLayoutEffect(() => {
    now.current = { address, by: data?.shared ? "column" : "status" };
    kept.shows({ query, closed, full, saves: version });
  }, [address, data?.shared, query, closed.join(), full.join(), version]);
  useEffect(() => kept.leave, []);
  return { ...state, full, load: kept.load, search: kept.search, again: kept.again, recount: kept.recount };
}
