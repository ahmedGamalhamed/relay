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

/** Whether the cards that go to this place are there already, one after the other. */
export function staysPut(cards: Card[], index: number, moving: Set<string>): boolean {
  const first = cards.findIndex((card) => moving.has(card.id));
  const end = first + moving.size;
  return first >= 0 && index >= first && index <= end && cards.slice(first, end).every((card) => moving.has(card.id));
}
