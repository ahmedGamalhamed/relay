// Where a key moves a card, and the words for where cards are, what they lose and what was done.
import type { Neighbours } from "../../lib/place.ts";
import type { BoardColumn } from "../logic.ts";
import type { Card } from "../types.ts";
import type { Question } from "./changes.ts";
import type { Action } from "./keys.ts";
import { neighbours } from "./order.ts";

/** A column with its cards as they are shown, or with rows on one of its cells, with the row's name. */
export type List = { column: BoardColumn; cards: Card[]; row?: string };
/** Without `at`, the top of a column that it comes to. */
export type Spot = { columnId: string; at?: Neighbours };

/**
 * Null when the card is there already, or has nowhere to go. `whole` are the ids of its column in their order, with those
 * that a filter hides. `ordered`: people set the order of that column.
 */
export function keyMove(action: Action, id: string, { shown, whole, ordered }: { shown: List[]; whole: string[]; ordered: boolean }): Spot | null {
  const from = shown.findIndex(({ cards }) => cards.some((card) => card.id === id));
  if (from < 0) return null;
  if (action === "moveLeft" || action === "moveRight") {
    const beside = action === "moveLeft" ? shown.slice(0, from).reverse() : shown.slice(from + 1);
    const to = beside.find(({ column }) => !column.off);
    return to ? { columnId: to.column.id } : null;
  }
  if (!ordered) return null;
  const { column, cards } = shown[from];
  const at = cards.findIndex((card) => card.id === id);
  const spot = (at: Neighbours) => ({ columnId: column.id, at });
  if (action === "moveUp") return at > 0 ? spot(neighbours(cards, at - 1, new Set([id]))) : null;
  if (action === "moveDown") return at < cards.length - 1 ? spot(neighbours(cards, at + 2, new Set([id]))) : null;
  if (action === "moveTop") return whole[0] === id ? null : spot({});
  if (action === "moveBottom") return whole.at(-1) === id ? null : spot({ after: whole.at(-1) });
  return null;
}

/** "Active, 2 of 5". `index` is a place in the list as it is shown, with the moving cards still in it. Null: it has no order. */
export function whereWords({ column, cards, row }: List, index: number | null, moving: Set<string>, isFiltered = false): string {
  const name = row === undefined ? column.name : `${column.name}, ${row}`;
  if (index === null || isFiltered) return name; // Among only some of the cards, a place says little.
  const stay = (some: Card[]) => some.filter(({ id }) => !moving.has(id)).length;
  return `${name}, ${stay(cards.slice(0, index)) + 1} of ${stay(cards) + 1}`;
}

/** What to ask before proof or a merge is lost. */
export function askWords({ asks: { verified, repo }, many, from }: Pick<Question, "asks" | "many" | "from">): { title: string; text: string; yes: string } {
  if (many === 1) {
    const fromOldRepo = "Its proof and merge are from the old repo and won't count here.";
    if (verified.length) return { title: `Move ${verified[0]}${from ? ` out of ${from}` : ""}?`, text: repo.length ? fromOldRepo : "Its proof will be cleared.", yes: "Move it" };
    return { title: `Change the repo of ${repo[0]}?`, text: fromOldRepo, yes: "Change repo" };
  }
  const have = (numbers: string[]) => `${numbers.length} of these ${numbers.length === 1 ? "has" : "have"}`;
  const text = [
    verified.length && `${have(verified)} proof that will be cleared.`,
    repo.length && `${have(repo)} proof or a merge that won't count in the new repo.`,
  ];
  return { title: verified.length ? `Move ${many} tickets?` : `Change the repo of ${many} tickets?`, text: text.filter(Boolean).join(" "), yes: verified.length ? "Move them" : "Change repo" };
}
