// Where a dragged card would land, from where things are on the screen.

export type Point = { x: number; y: number };
export type Box = { id: string; left: number; top: number; right: number; bottom: number };
/**
 * A column, or with rows on one of its cells, which has a `row`. `unordered`: a closed column, the name of a hidden one, or a
 * collapsed row. A card goes into it, but not to a place in it. `list`: where its cards show.
 */
export type ColumnBox = Box & { row?: string | null; unordered?: boolean; list?: { top: number; bottom: number } };
/**
 * `index` is a place in the column's list, or in the cell's, as it is shown, with the dragged card still in it. Null: only the
 * column. Without `row` the card stays in the row that it has.
 */
export type Target = { columnId: string; row?: string | null; index: number | null };

/** The first box under the point counts. `cardsIn` is only asked about that one, as measuring every card is slow. */
export function dropAt({ x, y }: Point, columns: ColumnBox[], cardsIn: (columnId: string, row?: string | null) => Box[], ordered: boolean): Target | null {
  const column = columns.find(({ left, top, right, bottom }) => x >= left && x < right && y >= top && y < bottom);
  if (!column) return null;
  const { id: columnId, row } = column;
  const target = (index: number | null) => ({ columnId, ...(row !== undefined && { row }), index });
  if (!ordered || column.unordered) return target(null);
  // On the heading, the cards that are scrolled out of view are above too.
  const { top, bottom } = column.list ?? column;
  const at = Math.min(Math.max(y, top), bottom);
  const above = cardsIn(columnId, row).filter((card) => (card.top + card.bottom) / 2 <= at);
  return target(above.length);
}

const EDGE = 56;
const FASTEST = 1100;

/** How far to scroll in a second, in pixels, with the pointer at `position` in something from `start` to `end`. */
export function scrollSpeed(position: number, start: number, end: number): number {
  const edge = Math.min(EDGE, (end - start) / 4);
  const into = (distance: number) => Math.min(Math.max((edge - distance) / edge, 0), 1) * FASTEST;
  return into(end - position) - into(position - start);
}

/** What must not scroll by itself while a card lands in `place`: its list, or on a phone the page. Nothing for a card that goes back. */
export const heldStill = <T>(place: object | null, list: T | null | undefined, page: T | null): T | null => (place ? (list ?? page) : null);
