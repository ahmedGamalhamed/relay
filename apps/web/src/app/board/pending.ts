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

/** A ticket that wasn't changed, and why. */
export type Refused = { id: string; number: string; why: string };
/**
 * `not` is what it wasn't, when that isn't "moved". `isUnsure`: the answer was lost, so it can have been saved. `isGone`: it isn't
 * on the board any more, so only the message can say which it was.
 */
export type NotMoved = Omit<Refused, "id"> & { not?: string; isUnsure?: boolean; isGone?: boolean };

/** So that a message stays short: how many tickets it names, unless more are gone, and how many reasons it gives. */
const MOST_NAMED = 5;
const MOST_REASONS = 3;

/** The reasons are about one ticket. */
const ofSeveral = (why: string) => why.replace(/^Someone changed it\b/, "Someone changed them").replace(/^It couldn't\b/, "They couldn't");

function listed(numbers: string[], gone: string[]) {
  const all = [...new Set([...gone, ...numbers])];
  const named = Math.max(MOST_NAMED, gone.length);
  const more = all.length - named;
  return more > (gone.length > MOST_NAMED ? 0 : 1) ? `${all.slice(0, named).join(", ")} and ${more} more` : numbers.join(", ");
}

/** What to say of tickets that weren't moved: each with its reason, and how many aren't named. */
export function notMoved(failed: NotMoved[]): string | null {
  const reasons = new Map<string, NotMoved[]>();
  for (const one of failed) {
    const reason = [one.not, one.isUnsure, one.why].join();
    reasons.set(reason, [...(reasons.get(reason) ?? []), one]);
  }
  const numbersOf = (some: NotMoved[]) => [...new Set(some.map(({ number }) => number))];
  const goneOf = (some: NotMoved[]) => numbersOf(some.filter(({ isGone }) => isGone));
  const all = [...reasons.values()];
  const words = all.slice(0, MOST_REASONS).map((some) => {
    const [{ not = "moved", isUnsure, why }, numbers] = [some[0], numbersOf(some)];
    const isOne = numbers.length === 1;
    const what = `${isUnsure ? "may not have been" : isOne ? "wasn't" : "weren't"} ${not}`;
    return isOne ? `${numbers[0]} ${what}. ${why}` : `${numbers.length} ${what}: ${listed(numbers, goneOf(some))}. ${ofSeveral(why)}`;
  });
  const others = all.slice(MOST_REASONS).flat();
  if (others.length) words.push(`${numbersOf(others).length} more had other problems${goneOf(others).length ? `, among them ${goneOf(others).join(", ")}` : ""}.`);
  return words.map((text, i) => (i < words.length - 1 && !/[.!?]$/.test(text) ? `${text}.` : text)).join(" ") || null;
}
