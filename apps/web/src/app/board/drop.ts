// Where a dragged card would land, from where things are on the screen.

export type Point = { x: number; y: number };
export type Box = { id: string; left: number; top: number; right: number; bottom: number };
/** `unordered`: a closed column, or the name of a hidden one. A card goes into it, but not to a place in it. `list`: where its cards show. */
export type ColumnBox = Box & { unordered?: boolean; list?: { top: number; bottom: number } };
/** `index` is a place in the column's list as it is shown, with the dragged card still in it. Null: only the column. */
export type Target = { columnId: string; index: number | null };

/** `cardsIn` is only asked about the column under the point, as measuring every card is slow. */
export function dropAt({ x, y }: Point, columns: ColumnBox[], cardsIn: (columnId: string) => Box[], ordered: boolean): Target | null {
  const column = columns.find(({ left, top, right, bottom }) => x >= left && x < right && y >= top && y < bottom);
  if (!column) return null;
  if (!ordered || column.unordered) return { columnId: column.id, index: null };
  // On the heading, the cards that are scrolled out of view are above too.
  const { top, bottom } = column.list ?? column;
  const at = Math.min(Math.max(y, top), bottom);
  const above = cardsIn(column.id).filter((card) => (card.top + card.bottom) / 2 <= at);
  return { columnId: column.id, index: above.length };
}

const EDGE = 56;
const FASTEST = 1100;

/** How far to scroll in a second, in pixels, with the pointer at `position` in something from `start` to `end`. */
export function scrollSpeed(position: number, start: number, end: number): number {
  const edge = Math.min(EDGE, (end - start) / 4);
  const into = (distance: number) => Math.min(Math.max((edge - distance) / edge, 0), 1) * FASTEST;
  return into(end - position) - into(position - start);
}
