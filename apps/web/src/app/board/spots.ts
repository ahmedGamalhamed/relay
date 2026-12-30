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

/** The addresses can have what was typed in Find. Nothing is kept any more after this, as the page is on its way out. */
export function forgetSpots() {
  isOver = true;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Refused, so there is nothing in it.
  }
}
