// Changes that are on their way, laid over what the server last sent. So a move shows at once, and when saving it fails
// only that change is taken off.
import { CLOSED_STATUSES, type WorkStatus } from "@relay/shared";
import type { Neighbours } from "../../lib/place.ts";
import type { Card, CardState } from "../types.ts";

export type Pending = {
  key: number;
  /** In the order they should end up. */
  ids: string[];
  change: Partial<Card>;
  /** Where in the column. Without it, a card that changes column goes to the top and any other stays where it is. */
  at?: Neighbours;
  /** When the server said it was saved. The board can still have an answer from before that. */
  savedAt?: number;
};

/** The state line until the server says what it is. It judges proof, so only a release keeps a verdict. */
function stateAfter({ state, status }: Card, to: WorkStatus): CardState | null {
  if (to === status) return state;
  if (to === "blocked") return { kind: "blocked", reason: null, ...(state?.kind === "agent" && { claimed: true }) };
  if (state?.kind === "agent") return CLOSED_STATUSES.includes(to) ? null : state;
  return status === "built" && to === "released" ? state : null;
}

const changed = (card: Card, change: Partial<Card>): Card => ({ ...card, ...change, state: stateAfter(card, change.status ?? card.status) });

function apply(cards: Card[], { ids, change, at }: Pending): Card[] {
  const old = new Map(cards.map((card) => [card.id, card]));
  const all = ids.flatMap((id) => (old.has(id) ? [changed(old.get(id)!, change)] : []));
  const news = new Map(all.map((card) => [card.id, card]));
  const moved = all.filter((card) => at || card.columnId !== old.get(card.id)!.columnId);
  const rest = cards.filter((card) => !moved.includes(news.get(card.id)!)).map((card) => news.get(card.id) ?? card);
  if (!moved.length) return rest;
  // As the server does it: after the one above, or else before the one below, or else the top.
  const find = (id: string | undefined) => rest.findIndex((card) => card.id === id && card.columnId === moved[0].columnId);
  const [above, below] = [find(at?.after), find(at?.before)];
  return rest.toSpliced(above >= 0 ? above + 1 : Math.max(below, 0), 0, ...moved);
}

/** The cards as they will be, in the shared order. Cards that nothing changes are the same objects. */
export const withPending = (cards: Card[], pending: Pending[]): Card[] => pending.reduce(apply, cards);

/** What is still on its way once the page shows an answer that was asked for at `askedAt`. The same list when that is all of it. */
export function settled<T extends { savedAt?: number }>(list: T[], askedAt: number): T[] {
  const left = list.filter(({ savedAt }) => savedAt === undefined || savedAt > askedAt);
  return left.length === list.length ? list : left;
}

/** `not` is what it wasn't, when that isn't "moved". `isUnsure`: the answer was lost, so it can have been saved. */
export type NotMoved = { number: string; why: string; not?: string; isUnsure?: boolean };
/** What to say of tickets that weren't moved. */
export function notMoved(failed: NotMoved[]): string | null {
  const reasonOf = ({ why, not = "moved", isUnsure }: NotMoved) => `${isUnsure ? "may not have been " : ""}${not}. ${why}`;
  const words = [...new Set(failed.map(reasonOf))].map((reason) => {
    const numbers = [...new Set(failed.filter((one) => reasonOf(one) === reason).map(({ number }) => number))];
    const names = numbers.length > 1 ? `${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}` : numbers[0];
    return `${names} ${reason.startsWith("may ") ? "" : numbers.length > 1 ? "weren't " : "wasn't "}${reason}`;
  });
  return words.join(" ") || null;
}
