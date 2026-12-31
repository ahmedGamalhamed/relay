// The changes a person makes on a board, from the moment they show until the board has them from the server. They are sent
// one after the other, as each depends on what the one before it left. It needs no browser, so the tests can run it.
import { CLOSED_STATUSES, type WorkStatus } from "@relay/shared";
import type { Asks, Change, Undo } from "../../lib/change-request.ts";
import type { Changed } from "../../lib/change-work.ts";
import { columnOn, count, type BoardColumn } from "../logic.ts";
import type { Message } from "../messages.ts";
import type { BoardData, Card } from "../types.ts";
import { neighbours } from "./order.ts";
import { notMoved, settled, withPending, type NotMoved, type Pending, type Refused } from "./pending.ts";

/**
 * What the server asks before a change of `many` tickets loses something. `from` is the column that the first one was in, and
 * `hadRepo` whether it had a repo. `leavesRepo`: the change takes them out of their repo, and gives them no other.
 */
export type Question = { key: number; asks: Asks; many: number; from?: string; hadRepo: boolean; leavesRepo: boolean; answer: (yes: boolean) => void };
/** A ticket that a change took into or out of a closed column, until that column is counted again. */
export type Crossing = { key: number; id: string; columnId: string; by: 1 | -1; savedAt?: number };
export type State = { pending: Pending[]; crossings: Crossing[]; question: Question | null };
export const NO_CHANGES: State = { pending: [], crossings: [], question: null };

export type Words = {
  /** What to say once it is saved, for the tickets that it was saved for. */
  says: string | ((done: string[]) => string);
  /** Puts focus on the ticket. For when it goes back to where it was. */
  back?: () => void;
  /** Tickets that can't take part, which are said with those that fail. */
  left?: Refused[];
  /** Hears which tickets weren't changed, as soon as that is known. Not after a no to the question. */
  onLeft?: (ids: string[]) => void;
};

/** What a change does to some of the cards, before the server has said anything. */
type Step = Omit<Pending, "key" | "savedAt">;

type Page = {
  /** The board as it is shown. */
  board: () => BoardData | null;
  /** The board as the server last sent it, without the changes that are on their way. */
  sent: () => BoardData | null;
  /** The cards of a board as the server sends it, which has only the latest closed ones, with the older ones that were loaded. */
  withOlder: (cards: Card[]) => Card[];
  /** The status of any team's column. A board of statuses doesn't have those. */
  statusOf: (columnId: string) => WorkStatus | undefined;
  post: (path: "change" | "undo", body: unknown) => Promise<Changed>;
  draw: (state: State) => void;
  say: (message: Message | null) => void;
  /** The server answered, so what the page has is old. `triage`: a ticket went into or out of it. `closed`: columns whose number of tickets changed. */
  answered: (change: { triage: boolean; closed: string[] }) => void;
};

/** How long a failure is still said after a change to another ticket. */
const STILL_NEWS = 10_000;
/** How long a change of several tickets takes before the message says that it is being saved. */
const SLOW = 700;
const LEFT = "That would clear proof, and you left the board before saying yes to it.";
const NONE: Changed = { done: [], failed: [] };

/** A change that ended without an answer from the server. The next board shows whether it was saved. */
type Lost = { key: number; steps: Step[]; before: BoardData; says: (done: string[]) => string; left: Refused[]; onLeft?: Words["onLeft"]; triage: boolean; closed: string[] };
type Failure = NotMoved & { id: string; at: number; lost: Lost; again?: () => void };

const isClosed = (column: BoardColumn | undefined) => column !== undefined && CLOSED_STATUSES.includes(column.status);

/** Without a status there was no answer, and with these the server broke off, maybe after saving. */
const isLost = (cause: unknown) => {
  const { status } = cause as { status?: number };
  return !status || status >= 500;
};

/** Whether a ticket is as this change wanted it. */
function isSaved(id: string, { steps, before }: Lost, { columns, cards }: BoardData): boolean {
  const { ids, at, change } = steps.find((step) => step.ids.includes(id))!;
  const card = cards.find((one) => one.id === id);
  // In another repo it can be on another board. Else a board leaves out only finished tickets that weren't changed lately.
  if (!card) return change.repoId !== undefined;
  const { columnId, status: _, updatedAt: __, ...fields } = change;
  const column = columnOn(card, columns)?.id;
  if (columnId && column !== columnId) return false;
  if (Object.entries(fields).some(([name, value]) => name in card && card[name as keyof Card] !== value)) return false;
  const old = before.cards.find((one) => one.id === id);
  if (!at || (old && columnOn(old, before.columns)?.id !== column)) return true;
  // Within its column only the place has changed. Others can have put a ticket on one side of it since.
  const list = cards.filter((one) => columnOn(one, columns)?.id === column);
  const now = neighbours(list, list.indexOf(card), new Set(ids));
  if (!at.after && !at.before) return !now.after;
  return Boolean((at.after && now.after === at.after) || (at.before && now.before === at.before));
}

/** What a wanted change does to the cards. */
export function stepFor({ ids, at, columnId, status, agreed: _, ...fields }: Change, { columns, cards }: BoardData): Step {
  const to = columns.find(({ id }) => id === (columnId ?? status));
  const moves = to && cards.some((card) => ids.includes(card.id) && columnOn(card, columns)?.id !== to.id);
  // A place alone is no change to the ticket.
  const isEdited = moves || Object.keys(fields).length > 0;
  return { ids, at, change: { ...fields, ...(to && { columnId: to.id, status: to.status }), ...(isEdited && { updatedAt: Date.now() }) } };
}

/** What to say and do once a change has ended. */
type Ending = Pick<Words, "back" | "left" | "onLeft"> & {
  says: (done: string[]) => string;
  not?: string;
  /** For an Undo: what it sends, and whether that was sent before without an answer. */
  undo?: Undo[];
  isAgain?: boolean;
};

export function keepChanges(page: Page) {
  let state = NO_CHANGES;
  let last: Promise<unknown> = Promise.resolve();
  let lastKey = 0;
  let asked = 0;
  let lastEnded = 0;
  let failures: Failure[] = [];
  let saved: { key: number; text: string; undo?: () => void; isSaid?: boolean } | null = null; // The newest one.
  let hasLeft = false;
  let latest: Card[] | null = null; // The board that came last.
  const names = new Map<string, string>(); // What the tickets that were changed here are called.
  const slow = new Map<number, { ids: string[]; isSaid: boolean; timer: ReturnType<typeof setTimeout> }>(); // Changes of several that are being saved.

  function draw(next: Partial<State>) {
    state = { ...state, ...next };
    page.draw(state);
  }

  /** Shows a change at once. Gives what ends it: it stays on the cards it was saved for until the board has them, and goes off the others. */
  function show(key: number, steps: Step[]) {
    const { columns, cards } = page.board()!;
    const moves = steps.flatMap(({ ids, change }) => {
      const to = columns.find(({ id }) => id === change.columnId);
      const moving = cards.filter((card) => ids.includes(card.id)).map((card) => ({ id: card.id, from: columnOn(card, columns), to }));
      return moving.filter(({ from }) => to && from?.id !== to.id);
    });
    const crossings = moves.flatMap(({ id, from, to }) =>
      [{ column: from, by: -1 as const }, { column: to, by: 1 as const }].flatMap(({ column, by }) => (isClosed(column) ? [{ key, id, columnId: column!.id, by }] : [])),
    );
    draw({ pending: [...state.pending, ...steps.map((step) => ({ ...step, key }))], crossings: [...state.crossings, ...crossings] });
    return {
      triage: moves.some(({ from, to }) => from?.status === "inbox" || to?.status === "inbox"),
      closed: [...new Set(crossings.map(({ columnId }) => columnId))],
      end(saved: string[]) {
        const savedAt = performance.now();
        draw({
          pending: state.pending.flatMap((one) => {
            if (one.key !== key) return [one];
            const ids = one.ids.filter((id) => saved.includes(id));
            return ids.length ? [{ ...one, ids, savedAt }] : [];
          }),
          crossings: state.crossings.flatMap((one) => (one.key !== key ? [one] : saved.includes(one.id) ? [{ ...one, savedAt }] : [])),
        });
      },
    };
  }

  const problemNow = () => {
    const here = new Set((latest ? page.withOlder(latest) : (page.sent()?.cards ?? [])).map(({ id }) => id));
    return notMoved(failures.map((one) => ({ ...one, isGone: !here.has(one.id) })));
  };
  let problemSaid: string | null = null;

  /** Says what failed, and once nothing is on its way also what was saved last. Undo is only about the latest change. */
  function say() {
    const isLast = lastEnded === lastKey;
    const done = isLast ? saved : null;
    if (done) done.isSaid = true;
    const problem = (problemSaid = problemNow());
    const undo = done ? done.undo : isLast ? failures.at(-1)?.again : undefined;
    const saving = new Set([...slow.values()].flatMap(({ ids, isSaid }) => (isSaid ? ids : []))).size;
    const text = done?.text ?? (saving ? `Saving ${count(saving, "ticket")}…` : undefined);
    const words = { ...(text && { text }), ...(saving && !done && { isSaving: true }), ...(problem && { problem, onDismiss: () => (failures = []) }), ...(undo && { undo }) };
    page.say(text || problem ? words : null);
  }

  /** One alone shows on its card. Of many, most aren't in view, and they take longer. */
  function startSaving(key: number, ids: string[]) {
    if (ids.length < 2) return;
    const one = { ids, isSaid: false, timer: setTimeout(() => {
      one.isSaid = true;
      say();
    }, SLOW) };
    slow.set(key, one);
  }
  /** Gives whether the message said it. */
  function stopSaving(key: number) {
    const one = slow.get(key);
    clearTimeout(one?.timer);
    slow.delete(key);
    return one?.isSaid ?? false;
  }

  /** Shows the change, waits for the ones before it, saves it and says what came of it. */
  function carryOut(steps: Step[], save: (key: number) => Promise<Changed | null>, { says, not, back, left = [], onLeft, undo: undone, isAgain }: Ending): Promise<Changed> {
    const key = ++lastKey;
    const ids = steps.flatMap((step) => step.ids);
    const before = page.board()!;
    const cards = before.cards.filter(({ id }) => ids.includes(id));
    for (const { id, number, title } of cards) names.set(id, number ?? title);
    const shown = show(key, steps);
    if (saved?.isSaid) saved = null;
    // One that came in the middle of this person's drag has hardly been read.
    failures = failures.filter(({ id, at }) => !ids.includes(id) && performance.now() - at < STILL_NEWS);
    say();
    startSaving(key, ids);

    const mine = last.then(async () => {
      let result: Changed | null;
      let hasNoAnswer = false;
      try {
        result = await save(key);
      } catch (cause) {
        const why = cause instanceof Error ? cause.message : "Something went wrong. Try again.";
        result = { done: [], failed: cards.map(({ id, number, title }) => ({ id, number: number ?? title, why })) };
        hasNoAnswer = isLost(cause);
      }
      // The first try of an Undo can have been saved after all, and then the server says that the ticket has changed since.
      const isUnsure = hasNoAnswer || isAgain;
      const refused = result ? left : [];
      // The server knows only the id of a ticket that was deleted, and by the time of an Undo the board has no card for it.
      const named = result?.failed.map((one) => (one.number === one.id ? { ...one, number: names.get(one.id) ?? one.number } : one)) ?? [];
      if (result) result = { ...result, failed: [...named, ...refused] };
      const { done, failed, undo } = result ?? NONE;
      lastEnded = key;
      const wasSaid = stopSaving(key);
      shown.end(done);
      if (!done.length) back?.();
      const stay = undo ? done.length - undo.length : 0; // It can't put those back.
      if (done.length) saved = { key, text: says(done) + (stay ? ` Undo leaves ${stay} of them as ${stay === 1 ? "it is" : "they are"}.` : ""), undo: undo && (() => takeBack(undo, back, stay)) };
      const { triage, closed } = shown;
      const lost: Lost = { key, steps, before, says, left, onLeft, triage, closed };
      // Only those that weren't saved after all are sent again.
      const again = undone && hasNoAnswer ? () => takeBack(undone.filter(({ id }) => failures.some((one) => one.id === id)), back, 0, true) : undefined;
      failures.push(...failed.map((one) => ({ ...one, not, isUnsure: isUnsure && !refused.includes(one), at: performance.now(), lost, again })));
      if (failed.length && !isUnsure) onLeft?.(failed.map(({ id }) => id));
      if (failed.length || wasSaid || (key === lastKey && saved && !saved.isSaid)) say();
      if (result) page.answered({ triage, closed });
      return result ?? NONE;
    });
    last = mine.catch(() => undefined); // The ones behind it are still sent.
    return mine;
  }

  /** Null when the person isn't there to ask. */
  const ask = (question: Omit<Question, "answer">) =>
    hasLeft ? null : new Promise<boolean | null>((resolve) => {
      const answer = (yes: boolean) => {
        draw({ question: null });
        resolve(hasLeft ? null : yes);
      };
      draw({ question: { ...question, answer } });
    });

  /**
   * Saves a change of 1 to 100 tickets. `done` has the ones that were saved: none when it failed, or when the person said
   * no to what it would lose.
   */
  function change(wanted: Change, { says, back, left, onLeft }: Words): Promise<Changed> {
    const board = page.board()!;
    /** Where the first ticket is now. The changes ahead of this one have ended, and those behind it are still to come. */
    const findFrom = (key: number) => {
      const { cards, columns } = page.sent()!;
      const first = withPending(cards, state.pending.filter((one) => one.key < key)).find(({ id }) => wanted.ids.includes(id));
      return { from: first && columnOn(first, columns)?.name, hadRepo: first?.repoId !== null };
    };
    const moves = [wanted.columnId, wanted.status, wanted.at].some((value) => value !== undefined);
    const save = async (key: number) => {
      let result = await page.post("change", { ...wanted, agreed: undefined });
      while (result.asks) {
        const { asks } = result;
        if (stopSaving(key)) say(); // It waits for the person now.
        const yes = await ask({ key: ++asked, asks, many: wanted.ids.length, ...findFrom(key), leavesRepo: wanted.repoId === null });
        if (yes === null) return { done: [], failed: board.cards.filter(({ id }) => wanted.ids.includes(id)).map(({ id, number, title }) => ({ id, number: number ?? title, why: LEFT })) };
        if (!yes) return null;
        startSaving(key, wanted.ids);
        result = await page.post("change", { ...wanted, agreed: asks });
      }
      return result;
    };
    return carryOut([stepFor(wanted, board)], save, { says: typeof says === "string" ? () => says : says, back, left, onLeft, ...(!moves && { not: "changed" }) });
  }

  /** Puts tickets back as they were before a change, each on its own, as they can come from different columns. `stay`: how many of that change it can't put back. */
  function takeBack(undo: Undo[], back?: () => void, stay = 0, isAgain = false) {
    const { columns, cards } = page.board()!;
    const steps = undo.map(({ id, before: { columnId, at, assigneeId, priority } }): Step => {
      const column = columns.find((one) => one.id === columnId) ?? columns.find((one) => one.id === page.statusOf(columnId ?? ""));
      return { ids: [id], at, change: { assigneeId, priority, updatedAt: Date.now(), ...(column && { columnId: column.id, status: column.status }) } };
    });
    const nameOf = (id: string) => cards.find((card) => card.id === id)?.number ?? "the ticket";
    const says = (done: string[]) => `Undid the change to ${done.length === 1 ? nameOf(done[0]) : count(done.length, "ticket")}.${stay ? ` ${stay} ${stay === 1 ? "stays as it is" : "stay as they are"}.` : ""}`;
    void carryOut(steps, () => page.post("undo", { undo }), { says, not: "changed back", undo, isAgain });
    back?.();
  }

  return {
    change,
    /** The page shows this board, that was asked for at `askedAt`, by performance.now. */
    shown(askedAt: number, board: BoardData) {
      latest = board.cards;
      const known = failures.filter(({ isUnsure, at }) => isUnsure && at < askedAt);
      const arrived = known.filter(({ id, lost }) => isSaved(id, lost, board));
      for (const lost of new Set(arrived.map((one) => one.lost))) {
        const { key, says, triage, closed } = lost;
        if (!saved || saved.key < key) saved = { key, text: says(arrived.filter((one) => one.lost === lost).map(({ id }) => id)) };
        page.answered({ triage, closed });
      }
      if (known.length) {
        failures = failures.filter((one) => !arrived.includes(one)).map((one) => (known.includes(one) ? { ...one, isUnsure: false } : one));
        for (const lost of new Set(known.map((one) => one.lost))) {
          const ids = [...known.filter((one) => one.lost === lost && !arrived.includes(one)), ...lost.left].map(({ id }) => id);
          if (ids.length) lost.onLeft?.(ids);
        }
        say();
      } else if (failures.length && problemNow() !== problemSaid) say(); // One of them has left the board, or is back.
      const pending = settled(state.pending, askedAt);
      if (pending !== state.pending) draw({ pending });
    },
    /** The same for the number of tickets in a closed column. */
    counted(columnId: string, askedAt: number) {
      const left = settled(state.crossings.filter((one) => one.columnId === columnId), askedAt);
      draw({ crossings: state.crossings.filter((one) => one.columnId !== columnId || left.includes(one)) });
    },
    /** The board left the page. What waits is still sent, and nobody can answer a question any more. */
    leave() {
      hasLeft = true;
      state.question?.answer(false);
    },
  };
}
