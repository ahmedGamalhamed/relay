// The one column that a phone shows, and the tabs above it.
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

/** The tab that a key goes to from the one at `at`, or null for any other key. */
export function tabAt(key: string, at: number, many: number): number | null {
  if (key === "ArrowRight") return (at + 1) % many;
  if (key === "ArrowLeft") return (at + many - 1) % many;
  if (key === "Home") return 0;
  return key === "End" ? many - 1 : null;
}
