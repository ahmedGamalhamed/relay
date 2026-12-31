// Where a key moves a card, and the words for where cards are, what they lose and what was done.
import type { Neighbours } from "../../lib/place.ts";
import { columnOn, lostInRepo, type BoardColumn } from "../logic.ts";
import type { Card } from "../types.ts";
import type { Question } from "./changes.ts";
import type { Action } from "./keys.ts";
import { neighbours, sharedOrder, staysPut } from "./order.ts";

/** A column with its cards as they are shown, or with rows on one of its cells, with the row's name. */
export type List = { column: BoardColumn; cards: Card[]; row?: string };
/** Without `at`, the top of a column that it comes to. */
export type Spot = { columnId: string; at?: Neighbours };
/**
 * A move by key that isn't saved yet. `ids` are all that go with the card, in the shared order. `lasts`: it goes on until Alt
 * or Shift comes up, and not only the arrow.
 */
export type Run = Spot & { id: string; ids: string[]; lasts: boolean };

/** Which tickets a move key is for, and the one of them that it starts from. Those on their way come first: focus can be on another card by then. */
export function meantByKey(run: Pick<Run, "id" | "ids"> | null, focused: string | null, selected: string[]): Pick<Run, "id" | "ids"> | null {
  if (run) return { id: run.id, ids: run.ids };
  if (focused === null) return null;
  const ids = selected.length ? selected : [focused];
  return { id: ids.includes(focused) ? focused : ids[0], ids };
}

/** What `keyMove` looks at. */
type Lists = { shown: List[]; whole: string[]; ordered: boolean };

/** Whether a column has the same order with these tickets there. */
function isAsBefore(whole: string[], ids: string[], { after, before }: Neighbours) {
  const rest = whole.filter((one) => !ids.includes(one));
  const at = after !== undefined && rest.includes(after) ? rest.indexOf(after) + 1 : Math.max(rest.indexOf(before ?? ""), 0);
  return rest.toSpliced(at, 0, ...ids).join() === whole.join();
}

/**
 * Null when the card is there already, or has nowhere to go. `whole` are the ids of its column in their order, with those
 * that a filter hides. `ordered`: people set the order of that column. `ids` are all that go with the card, in the order they
 * keep: together, to its column or the one beside it, one place above the first of them that is there, or below the last.
 */
export function keyMove(action: Action, id: string, { shown, whole, ordered, ids = [id] }: Lists & { ids?: string[] }): Spot | null {
  const from = shown.findIndex(({ cards }) => cards.some((card) => card.id === id));
  if (from < 0) return null;
  if (action === "moveLeft" || action === "moveRight") {
    const beside = action === "moveLeft" ? shown.slice(0, from).reverse() : shown.slice(from + 1);
    const to = beside.find(({ column }) => !column.off);
    return to ? { columnId: to.column.id } : null;
  }
  if (!ordered) return null;
  const { column, cards } = shown[from];
  const moving = new Set(ids);
  const spot = (at: Neighbours) => (isAsBefore(whole, ids, at) ? null : { columnId: column.id, at });
  // With rows on, others of them can be in other cells of the column. This one shows whether there is anywhere to go.
  const here = new Set(cards.flatMap((card) => (moving.has(card.id) ? [card.id] : [])));
  const isAllHere = ids.every((one) => whole.includes(one));
  const beside = (index: number) => {
    if (isAllHere && staysPut(cards, index, here)) return null;
    const at = neighbours(cards, index, moving);
    // With no other card to be next to, the column's own keep their place, and those that come go to its top.
    return at.after || at.before ? spot(at) : { columnId: column.id };
  };
  if (action === "moveUp") return beside(Math.max(cards.findIndex((card) => moving.has(card.id)) - 1, 0));
  if (action === "moveDown") return beside(Math.min(cards.findLastIndex((card) => moving.has(card.id)) + 2, cards.length));
  if (action === "moveTop") return spot({});
  if (action === "moveBottom") {
    const after = whole.findLast((one) => !moving.has(one));
    return spot(after === undefined ? {} : { after });
  }
  return null;
}

/**
 * What a key does with these tickets, starting from the one with this `id`, or null when that is nothing. They keep their
 * shared order, whichever they are given in. `board` are all the cards as they were before the move began.
 */
export function runByKey(action: Action, { id, ids }: Pick<Run, "id" | "ids">, { board, columns, ...lists }: Lists & { board: Card[]; columns: BoardColumn[] }): Omit<Run, "lasts"> | null {
  const all = sharedOrder(ids, board, columns).map((card) => card.id);
  const spot = keyMove(action, id, { ...lists, ids: all });
  return spot && { id, ids: all, ...spot };
}

/**
 * Which tickets a move by key changes. Without a place to go to, those that are in the column already stay where they are.
 * `cards` are as they were before it.
 */
export function movedByKey({ ids, at, columnId }: Spot & { ids: string[] }, cards: Card[], columns: BoardColumn[]): string[] {
  if (at) return ids;
  const stay = new Set(cards.filter((card) => columnOn(card, columns)?.id === columnId).map(({ id }) => id));
  return ids.filter((id) => !stay.has(id));
}

/** "Active, 2 of 5", or "Active, 2 to 4 of 9" for several. `index` is a place in the list as it is shown, with the moving cards still in it. Null: it has no order. */
export function whereWords({ column, cards, row }: List, index: number | null, moving: Set<string>, isFiltered = false): string {
  const name = row === undefined ? column.name : `${column.name}, ${row}`;
  if (index === null || isFiltered) return name; // Among only some of the cards, a place says little.
  const stay = (some: Card[]) => some.filter(({ id }) => !moving.has(id)).length;
  const [first, many] = [stay(cards.slice(0, index)) + 1, moving.size];
  return `${name}, ${first}${many > 1 ? ` to ${first + many - 1}` : ""} of ${stay(cards) + many}`;
}

/** What to ask before proof or a merge is lost. */
export function askWords({ asks: { verified, repo }, many, from, hadRepo, leavesRepo }: Omit<Question, "key" | "answer">): { title: string; text: string; yes: string } {
  if (many === 1) {
    if (verified.length) return { title: `Move ${verified[0]}${from ? ` out of ${from}` : ""}?`, text: repo.length && hadRepo ? lostInRepo(true) : "Its proof will be cleared.", yes: "Move it" };
    return { title: `Change the repo of ${repo[0]}?`, text: lostInRepo(hadRepo), yes: "Change repo" };
  }
  const have = (numbers: string[]) => `${numbers.length} of these ${numbers.length === 1 ? "has" : "have"}`;
  const text = [
    verified.length && `${have(verified)} proof that will be cleared.`,
    repo.length && `${have(repo)} proof or a merge ${leavesRepo ? `from ${repo.length === 1 ? "its" : "their"} repo, which won't count any more` : "that won't count in the new repo"}.`,
  ];
  return { title: verified.length ? `Move ${many} tickets?` : `Change the repo of ${many} tickets?`, text: text.filter(Boolean).join(" "), yes: verified.length ? "Move them" : "Change repo" };
}

/** All the tickets that it is asked for. A yes covers only these, so none is left out. */
export const askedAbout = ({ verified, repo }: Question["asks"]) => [...new Set([...verified, ...repo])].join(", ");
