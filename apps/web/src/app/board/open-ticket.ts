// The ticket that is open beside the board: how the address names it, what a click on a card does, and how it closes.
import { writeFilter } from "./filters.ts";

type Ticket = { id: string; number?: string | null };
export type Press = Pick<MouseEvent, "button" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">;

/** Whether a window this wide has room for a ticket beside the board. */
export const hasRoom = (width: number) => width >= 1024;

/** Where a click opens a ticket. `browser`: in a new tab or window, or whatever else the browser does with it. */
export function cardClick({ button, ctrlKey, metaKey, shiftKey, altKey }: Press, wide: boolean): "panel" | "page" | "browser" {
  if (button !== 0 || ctrlKey || metaKey || shiftKey || altKey) return "browser";
  return wide ? "panel" : "page";
}

/** What the address calls a ticket. */
export const addressName = ({ id, number }: Ticket) => number ?? id;

/** Whether an address means this ticket. A ticket that moved also has numbers from before, which only the server knows. */
export const isCalled = ({ id, number }: Ticket, name: string | null) => name !== null && (name === id || name.toUpperCase() === number?.toUpperCase());

/** The address's query with this ticket open, or none. The rest of it stays. */
export function withTicket(search: string, name: string | null): string {
  const params = new URLSearchParams(search);
  if (name === null) params.delete("ticket");
  else params.set("ticket", name);
  const query = params.toString();
  return query && `?${query}`;
}

/** Goes with the address of a ticket that was opened on a board, and says which board is one step back. */
export const openedOn = (search: string) => ({ board: withTicket(search, null) });
const boardUnder = (state: unknown) => (state as { board?: string } | null | undefined)?.board;
/** What an address says of the board itself, whichever ticket is open and whatever is filtered. */
const boardIn = (search: string) => writeFilter(new URLSearchParams(withTicket(search, null)), {}).toString();
/** Whether one step back is this board, without the ticket. Its filter can be an older one. */
export const isUnderneath = (state: unknown, search: string) => boardUnder(state) !== undefined && boardIn(boardUnder(state)!) === boardIn(search);
/** Whether it also has the filter of now. */
export const isUnderneathAsIs = (state: unknown, search: string) => boardUnder(state) === withTicket(search, null);

/** The hidden column that was shown just now. The ones that a board comes back with were there before. */
export const newlyOpened = (before: string[], now: string[]) => now.find((id) => !before.includes(id)) ?? null;

/** Where the browser is now. The router can be a moment behind it. */
export type Here = {
  pathname: string;
  search: string;
  /** Which step of the history this is. Null when that isn't known. */
  at: number | null;
  state: unknown;
};
export type Browser = {
  here: () => Here;
  /** Puts another query on this step. */
  replace: (search: string, state: unknown) => void;
  back: () => void;
};

/** Whether two places are one step from each other, with and without the ticket that was opened there. */
export function isTicketApart(one: Here, other: Here): boolean {
  if (one.at === null || other.at === null || one.pathname !== other.pathname) return false;
  const [below, above] = one.at < other.at ? [one, other] : [other, one];
  return above.at! - below.at! === 1 && isUnderneath(above.state, above.search) && boardIn(below.search) === boardIn(above.search);
}

/** Closes the ticket beside the board: a step back to the board that it was opened on, or none when it came by its address. */
export function closeTicket({ here, replace, back }: Browser) {
  const { search, state } = here();
  if (isUnderneath(state, search)) back();
  else replace(withTicket(search, null), null);
}
