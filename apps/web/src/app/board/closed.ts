// The closed columns. The board has the latest 50 tickets of each closed status. Older ones, and how many there are, come
// column by column when they are asked for.
import { CLOSED_STATUSES, type Filter, type WorkStatus } from "@relay/shared";
import { CLOSED_AT_ONCE, columnOn, type BoardColumn } from "../../lib/board-columns.ts";
import type { BoardData, Card, ClosedData } from "../types.ts";
import { matches } from "./filters.ts";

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

/** What the server found in a closed column. `query`: with which filter. */
export type FoundList = ClosedList & { query: string };

/** Adds the next tickets that were found. One that moved up in the list since can come twice. */
export function withMore(old: FoundList, { cards, total }: ClosedData): FoundList {
  const has = new Set(old.cards.map(({ id }) => id));
  return { ...old, total, cards: [...old.cards, ...cards.filter(({ id }) => !has.has(id))] };
}

type Moved = { id: string; columnId: string; by: 1 | -1; savedAt?: number };

/** The moves that an answer, asked for at `askedAt`, doesn't know of. */
export const movedSince = <T extends Moved>(moved: T[], columnId: string, askedAt = -Infinity): T[] =>
  moved.filter((one) => one.columnId === columnId && (one.savedAt ?? Infinity) > askedAt);

/**
 * Which cards a filter leaves. In a closed column that was searched, `found`, those are the ones that the server gave, and
 * those that this person moved there since. The server also knows numbers from before, so it has the last word on Find.
 */
export function leftBy(filter: Filter, columns: BoardColumn[], found: Record<string, FoundList>, moved: Moved[]): (card: Card) => boolean {
  const searched = new Map(Object.entries(found).map(([columnId, { cards, askedAt }]) => {
    const came = movedSince(moved, columnId, askedAt).filter(({ by }) => by === 1);
    return [columnId, { given: new Set(cards.map(({ id }) => id)), came: new Set(came.map(({ id }) => id)) }];
  }));
  return (card) => {
    const list = searched.get(columnOn(card, columns)?.id ?? "");
    if (list?.given.has(card.id)) return matches(card, { ...filter, find: "" });
    return (!list || list.came.has(card.id)) && matches(card, filter);
  };
}

/** How many tickets of a searched column match, when `shown` of them are on the page. Those that came or went since count too. */
export const foundTotal = ({ cards, total }: FoundList, shown: number) => Math.max(total + shown - cards.length, shown);

/** How many tickets of a closed column were sent, and how many there are. Null while nobody has counted them. */
export type ClosedCount = {
  loaded: number;
  all: number | null;
  /** Without a filter, too. */
  whole: number | null;
  /** The filter's answer is on its way. */
  isLooking: boolean;
  /** The filter got no answer, as when the network was gone. */
  isUnanswered: boolean;
};

/** How many of a board's tickets a filter leaves, and whether that and the number of all of them are known. */
export function countLeft({ columns, cards }: BoardData, passes: (card: Card) => boolean, closed: Record<string, ClosedCount>) {
  const open = cards.filter((card) => !closed[columnOn(card, columns)?.id ?? ""]);
  const counts = Object.values(closed);
  const sum = (some: number[]) => some.reduce((all, one) => all + one, 0);
  return {
    many: sum([open.filter(passes).length, ...counts.map(({ all, loaded }) => all ?? loaded)]),
    isAll: counts.every(({ all }) => all !== null),
    of: sum([open.length, ...counts.map(({ whole, loaded }) => whole ?? loaded)]),
    isWhole: counts.every(({ whole }) => whole !== null),
    isUnanswered: counts.some((count) => count.isUnanswered),
  };
}

/** "14", or "14+" while there can be more. Nothing is said of none until that is known. */
export const atLeast = (many: number, isAll: boolean) => (isAll ? String(many) : many ? `${many}+` : "…");
