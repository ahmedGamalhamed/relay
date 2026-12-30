// The order of the cards in a column, and what is next to a place in it.
import { PRIORITIES } from "@relay/shared";
import type { Neighbours } from "../../lib/place.ts";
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
 * Which of the cards that are dropped at a place have to go there, and between which. `ids` are all of them, in the order they
 * keep. Those that are there already stay when the others go above or below them. Without `at` there is nothing to be next to.
 */
export function toPlace(cards: Card[], index: number, ids: string[]): { ids: string[]; at?: Neighbours } {
  const moving = new Set(ids);
  const beside = neighbours(cards, index, moving);
  const there = thereAlready(cards, index, moving).map(({ id }) => id);
  const at = beside.after || beside.before ? beside : undefined;
  if (!there.length) return { ids, at };
  const above = ids.slice(0, ids.indexOf(there[0]));
  const below = ids.slice(ids.indexOf(there.at(-1)!) + 1);
  if (above.length && below.length) return { ids, at: beside };
  if (above.length) return { ids: above, at: { ...(beside.after && { after: beside.after }), before: there[0] } };
  return { ids: below, at: below.length ? { after: there.at(-1), ...(beside.before && { before: beside.before }) } : undefined };
}
