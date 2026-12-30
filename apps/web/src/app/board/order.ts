// The order of the cards in a column, and what is next to a place in it.
import { PRIORITIES } from "@relay/shared";
import type { Neighbours } from "../../lib/place.ts";
import { inColumns, type BoardColumn } from "../logic.ts";
import type { Card } from "../types.ts";

/** `shared` is the team's own order, which everyone sees. The others are worked out here. */
export type Order = "shared" | "priority" | "newest" | "updated";

const byId = (a: Card, b: Card) => (a.id < b.id ? -1 : 1);
const newest = (a: Card, b: Card) => b.createdAt - a.createdAt || byId(a, b);
const weight = ({ priority }: Card) => {
  const at = PRIORITIES.findIndex((one) => one === priority);
  return at < 0 ? PRIORITIES.length : at;
};
const orders = {
  priority: (a: Card, b: Card) => weight(a) - weight(b) || newest(a, b),
  newest,
  updated: (a: Card, b: Card) => b.updatedAt - a.updatedAt || byId(a, b),
};

/** The shared order is the one the cards come in: the server sends them so, and `withPending` keeps to it. */
export const sortCards = (cards: Card[], order: Order): Card[] => (order === "shared" ? cards : [...cards].sort(orders[order]));

/**
 * These tickets as they go to a new place: column by column, each in its shared order. On screen, rows and a sort of one's own
 * have them in other orders, and the server puts them down in the order they are sent in.
 */
export function sharedOrder(ids: string[], board: Card[], columns: BoardColumn[]): Card[] {
  const these = new Set(ids);
  return inColumns(columns, board.filter(({ id }) => these.has(id))).flatMap(({ items }) => items);
}

/** The cards on both sides of a place in a column's list. `moving` are the cards that go there, which can be in the list too. */
export function neighbours(cards: Card[], index: number, moving: Set<string>): Neighbours {
  const stays = (card: Card) => !moving.has(card.id);
  const after = cards.slice(0, index).findLast(stays)?.id;
  const before = cards.slice(index).find(stays)?.id;
  return { ...(after && { after }), ...(before && { before }) };
}

/** Those of the moving cards that are at this place already, one after the other. */
function thereAlready(cards: Card[], index: number, moving: Set<string>): Card[] {
  let [first, end] = [index, index];
  while (first > 0 && moving.has(cards[first - 1].id)) first--;
  while (end < cards.length && moving.has(cards[end].id)) end++;
  return cards.slice(first, end);
}

/** Whether the cards that go to this place are all there already. */
export const staysPut = (cards: Card[], index: number, moving: Set<string>): boolean => thereAlready(cards, index, moving).length === moving.size;

/**
 * Which of the cards that are dropped at a place have to go there, and between which. `cards` are those of the column, or of
 * its cell in one row, and `ids` all that are dropped, in the shared order. `coming` are those from another column. Those that
 * are there already stay when the others go above or below them. Without `at` there is no place to go to: those of the column
 * keep theirs, and those that come go to its top.
 */
export function toPlace(cards: Card[], index: number, ids: string[], coming: Set<string>): { ids: string[]; at?: Neighbours } {
  const moving = new Set(ids);
  const beside = neighbours(cards, index, moving);
  const there = thereAlready(cards, index, moving).map(({ id }) => id);
  const at = beside.after || beside.before ? beside : undefined;
  if (!there.length) return { ids, at };
  const [first, last] = [ids.indexOf(there[0]), ids.indexOf(there.at(-1)!)];
  const [above, below] = [ids.slice(0, first), ids.slice(last + 1)];
  // Cards of other rows can be between them in the column. They have their place already, unless the others move past them.
  const isMixed = last - first + 1 > there.length;
  const isAll = isMixed || (above.length > 0 && below.length > 0);
  // With no other card to be next to, the column's own don't move, as that would take them past cards of other rows or hidden ones.
  if (!at && (isAll ? ids : [...above, ...below]).some((id) => !coming.has(id))) return { ids };
  if (isAll) return above.length + below.length ? { ids, at: beside } : { ids };
  if (above.length) return { ids: above, at: { ...(beside.after && { after: beside.after }), before: there[0] } };
  return { ids: below, at: below.length ? { after: there.at(-1), ...(beside.before && { before: beside.before }) } : undefined };
}
