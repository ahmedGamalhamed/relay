// The closed columns. The board has the latest 50 tickets of each closed status. Older ones, and how many there are, come
// column by column when they are asked for.
import { CLOSED_STATUSES, type WorkStatus } from "@relay/shared";
import { CLOSED_AT_ONCE } from "../../lib/board-columns.ts";
import type { Card, ClosedData } from "../types.ts";

/** What was loaded of one column. */
export type ClosedList = ClosedData & { askedAt: number };

const isOf = (status: WorkStatus) => (card: Card) => card.status === status;

/** Whether the board can have left out tickets of this closed status. */
export const isFull = (cards: Card[], status: WorkStatus) => cards.filter(isOf(status)).length >= CLOSED_AT_ONCE;

/** Adds an answer to what a column has. The tickets that were loaded stay, and the newer answer has the total. */
export function withList(old: ClosedList | undefined, given: ClosedData, askedAt: number): ClosedList {
  if (!old) return { ...given, askedAt };
  const answer = { ...given, askedAt };
  const [first, second] = askedAt < old.askedAt ? [old, answer] : [answer, old];
  const has = new Set(first.cards.map(({ id }) => id));
  return { ...first, cards: [...first.cards, ...second.cards.filter(({ id }) => !has.has(id))] };
}

/** The board's cards, and the older closed ones that were loaded. The board is the newer of the two, so it has the last word. */
export function withClosed(cards: Card[], lists: ClosedList[]): Card[] {
  const known = new Set(cards.map(({ id }) => id));
  // A ticket that moved from one closed column to another can be in both lists.
  const older = new Map<string, Card>();
  for (const card of lists.flatMap((list) => list.cards)) {
    if (!known.has(card.id) && card.updatedAt >= (older.get(card.id)?.updatedAt ?? -Infinity)) older.set(card.id, card);
  }
  const more = CLOSED_STATUSES.flatMap((status) => {
    if (!isFull(cards, status)) return [];
    // One that is newer than the board's last would be on the board if it still had this status.
    const last = Math.min(...cards.filter(isOf(status)).map(({ updatedAt }) => updatedAt));
    return [...older.values()].filter((card) => card.status === status && card.updatedAt <= last);
  });
  return more.length ? [...cards, ...more] : cards;
}

/**
 * How many tickets a closed column has, or null until the server has said. `total` is what it said, `change` what was moved
 * here in and out since, and `shown` the cards on the board.
 */
export function totalOf({ full, shown, total, change }: { full: boolean; shown: number; total?: number; change: number }): number | null {
  if (!full) return shown;
  return total === undefined ? null : Math.max(total + change, shown);
}
