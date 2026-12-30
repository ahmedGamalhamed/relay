// Which tickets are selected, to do one thing to all of them.
import type { Press } from "./open-ticket.ts";

/** `last` is where a range starts: the ticket that was selected last. */
export type Selection = { ids: Set<string>; last: string | null };
export const NO_SELECTION: Selection = { ids: new Set(), last: null };

/** The server takes no more in one change. */
export const MOST = 100;

/** Selects a ticket, or takes it out again. The same selection when it is full. */
export function toggle(selection: Selection, id: string): Selection {
  const { ids, last } = selection;
  if (!ids.has(id)) return ids.size < MOST ? { ids: new Set([...ids, id]), last: id } : selection;
  return { ids: new Set([...ids].filter((one) => one !== id)), last: last === id ? null : last };
}

/** Selects everything from the last one to this one, when both are in this column, and else only this one. When it gets full, it keeps those nearest to the last one. */
export function selectTo({ ids, last }: Selection, id: string, column: string[]): Selection {
  const [from, to] = [column.indexOf(last ?? ""), column.indexOf(id)];
  const range = from < 0 || to < 0 ? [id] : from <= to ? column.slice(from, to + 1) : column.slice(to, from + 1).reverse();
  const all = new Set(ids);
  let end = last;
  for (const one of range) {
    if (!all.has(one) && all.size >= MOST) break;
    all.add(one);
    end = one;
  }
  return { ids: all, last: end };
}

/** What is still selected of the cards that are on screen. The same selection when that is all of it. */
export function keepShown(selection: Selection, shown: Set<string>): Selection {
  const ids = [...selection.ids].filter((id) => shown.has(id));
  if (ids.length === selection.ids.size) return selection;
  return { ids: new Set(ids), last: selection.last !== null && shown.has(selection.last) ? selection.last : null };
}

/** Without some of them, which are being changed. The same selection when it has none of those. */
export function without(selection: Selection, ids: string[]): Selection {
  const left = [...selection.ids].filter((id) => !ids.includes(id));
  if (left.length === selection.ids.size) return selection;
  return { ids: new Set(left), last: selection.last !== null && left.includes(selection.last) ? selection.last : null };
}

/** With those again that weren't changed. Not once the person has selected others than were selected then, in `was`. */
export const putBack = (now: Selection, ids: string[], was: Set<string>): Selection =>
  [...now.ids].every((id) => was.has(id)) ? { ids: new Set([...now.ids, ...ids]), last: now.last } : now;

/** Shift alone, and a real click: a key's has no detail. With Ctrl or Cmd too, the browser opens a tab. */
export const clickSelects = ({ button, ctrlKey, metaKey, shiftKey, altKey, detail }: Press & Pick<MouseEvent, "detail">) => detail > 0 && button === 0 && shiftKey && !ctrlKey && !metaKey && !altKey;

/** What is done to a card is done to all that are selected, if it is one of them. */
export const actsOn = (chosen: string[], id: string): string[] => (chosen.includes(id) ? chosen : [id]);
