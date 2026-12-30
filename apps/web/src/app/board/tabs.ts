// The one column that a phone shows, and the tabs above it.
import { CLOSED_STATUSES } from "@relay/shared";
import { columnOn, type BoardColumn, type Placed } from "../../lib/board-columns.ts";

/** The column to start with, by its id: the one from last time, or else one that has something to show. */
export function firstColumn(columns: BoardColumn[], cards: Placed[], remembered?: string): string {
  const filled = new Set(cards.map((card) => columnOn(card, columns)?.id));
  const start =
    columns.find(({ id }) => id === remembered) ??
    columns.find(({ id, status }) => status === "active" && filled.has(id)) ??
    columns.find(({ id }) => filled.has(id)) ??
    columns[0];
  return start?.id ?? "";
}

type Start = {
  /** With the cards that the filter leaves. */
  tabs: { column: BoardColumn; cards: Placed[] }[];
  isFiltered: boolean;
  /** Where the person was at work in a wider window. */
  inUse?: string;
  /** From before they opened a ticket, or loaded the page again. */
  kept?: string;
  /** From an earlier visit. */
  remembered?: string;
};

/** The column to start with, and whether that is settled: with a filter on, it isn't until it shows something. */
export function startTab({ tabs, isFiltered, inUse, kept, remembered }: Start): { id: string; isSettled: boolean } {
  const tab = (id: string | undefined) => tabs.find(({ column }) => column.id === id);
  const shows = (id: string | undefined) => !isFiltered || Boolean(tab(id)?.cards.length);
  if (inUse && tab(inUse)) return { id: inUse, isSettled: true };
  const back = kept && tab(kept);
  // What matches in a closed one can still be on its way.
  if (back && (shows(kept) || CLOSED_STATUSES.some((status) => status === back.column.status))) return { id: kept, isSettled: true };
  const id = firstColumn(tabs.map(({ column }) => column), tabs.flatMap(({ cards }) => cards), shows(remembered) ? remembered : undefined);
  return { id, isSettled: shows(id) };
}

/** The tab that a key goes to from the one at `at`, or null for any other key. */
export function tabAt(key: string, at: number, many: number): number | null {
  if (key === "ArrowRight") return (at + 1) % many;
  if (key === "ArrowLeft") return (at + many - 1) % many;
  if (key === "Home") return 0;
  return key === "End" ? many - 1 : null;
}
