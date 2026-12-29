// The ticket that is open beside the board: how the address names it, and what a click on a card does.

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
/** Whether one step back is this board as it is now, without the ticket. */
export const isUnderneath = (state: unknown, search: string) => (state as { board?: string } | null | undefined)?.board === withTicket(search, null);

/** The hidden column that was shown just now. The ones that a board comes back with were there before. */
export const newlyOpened = (before: string[], now: string[]) => now.find((id) => !before.includes(id)) ?? null;
