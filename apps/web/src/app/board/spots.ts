// Where each board was scrolled to, for when the person comes back to it in this tab.

const KEY = "board-spots";
const MOST = 10;
let isOver = false;

export type Spot = {
  /** Sideways. */
  left: number;
  /** How far a board that scrolls as a whole was, and how many of its rows were drawn. */
  down?: number;
  rows?: number;
  /** The page's own. */
  top: number;
  /** The one column that showed, on a phone. */
  column?: string;
  /** The hidden columns that were shown. */
  opened: string[];
  /** By column, or by cell with rows on: how far it was scrolled, and how many cards it had drawn by then. */
  columns: Record<string, [top: number, drawn: number]>;
};

/** From what was measured. `lists`: by column or cell, how far it was scrolled and how many cards it had drawn. */
export function spotOf({ left, down, top, rows, lists, opened, column }: Pick<Spot, "opened" | "column"> & { left: number; down: number; top: number; rows: number; lists: [id: string, top: number, drawn: number][] }): Spot {
  const isScrolled = Math.round(down) > 0 || top > 0; // As a whole, or with the page. Then all that was drawn above has to be there again.
  const columns = Object.fromEntries(lists.flatMap(([id, top, drawn]) => (top || (isScrolled && drawn) ? [[id, [Math.round(top), drawn] as [number, number]]] : [])));
  return { left: Math.round(left), top: Math.round(top), opened, columns, ...(column && { column }), ...(Math.round(down) > 0 && { down: Math.round(down), rows }) };
}

/** The newest first. A browser can refuse storage, and then there are none. */
function read(): [address: string, spot: Spot][] {
  try {
    const all: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
    return Array.isArray(all) ? all.filter((one) => Array.isArray(one) && one[1]?.columns) : [];
  } catch {
    return [];
  }
}

export const spotAt = (address: string): Spot | null => read().find(([one]) => one === address)?.[1] ?? null;

export function keepSpot(address: string, spot: Spot) {
  if (isOver) return;
  const others = read().filter(([one]) => one !== address);
  try {
    sessionStorage.setItem(KEY, JSON.stringify([[address, spot], ...others].slice(0, MOST)));
  } catch {
    // Full, or refused. The board then starts at its beginning.
  }
}

/** The addresses can have what was typed in Find. */
export function clearSpots() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Refused, so there is nothing in it.
  }
}

/** Nothing is kept any more after this, as the page is on its way out. */
export function forgetSpots() {
  isOver = true;
  clearSpots();
}
