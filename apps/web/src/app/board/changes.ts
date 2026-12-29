// The changes a person makes on a board, from the moment they show until the board has them from the server. They are sent
// one after the other, as each depends on what the one before it left. It needs no browser, so the tests can run it.
import { CLOSED_STATUSES, type WorkStatus } from "@relay/shared";
import type { Asks, Change, Undo } from "../../lib/change-request.ts";
import type { Changed } from "../../lib/change-work.ts";
import { columnOn, count, type BoardColumn } from "../logic.ts";
import type { Message } from "../Message.tsx";
import type { BoardData, Card } from "../types.ts";
import { notMoved, settled, type NotMoved, type Pending } from "./pending.ts";

/** What the server asks before a change of `many` tickets loses something. `from` is the column that the first one was in. */
export type Question = { key: number; asks: Asks; many: number; from?: string; answer: (yes: boolean) => void };
/** A ticket that a change took into or out of a closed column, until that column is counted again. */
export type Crossing = { key: number; id: string; columnId: string; by: 1 | -1; savedAt?: number };
export type State = { pending: Pending[]; crossings: Crossing[]; question: Question | null };
export const NO_CHANGES: State = { pending: [], crossings: [], question: null };

export type Words = {
  /** What to say once it is saved. */
  says: string;
  /** Puts focus on the ticket. For when it goes back to where it was. */
  back?: () => void;
};

/** What a change does to some of the cards, before the server has said anything. */
type Step = Omit<Pending, "key" | "savedAt">;

type Page = {
  /** The board as it is shown. */
  board: () => BoardData | null;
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
const LEFT = "That would clear proof, and you left the board before saying yes to it.";
const NONE: Changed = { done: [], failed: [] };

const isClosed = (column: BoardColumn | undefined) => column !== undefined && CLOSED_STATUSES.includes(column.status);

/** What a wanted change does to the cards. */
export function stepFor({ ids, at, columnId, status, agreed: _, ...fields }: Change, { columns, cards }: BoardData): Step {
  const to = columns.find(({ id }) => id === (columnId ?? status));
  const moves = to && cards.some((card) => ids.includes(card.id) && columnOn(card, columns)?.id !== to.id);
  // A place alone is no change to the ticket.
  const isEdited = moves || Object.keys(fields).length > 0;
  return { ids, at, change: { ...fields, ...(to && { columnId: to.id, status: to.status }), ...(isEdited && { updatedAt: Date.now() }) } };
}

export function keepChanges(page: Page) {
  let state = NO_CHANGES;
  let last: Promise<unknown> = Promise.resolve();
  let lastKey = 0;
  let asked = 0;
  let failures: (NotMoved & { id: string; at: number })[] = [];
  let hasLeft = false;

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

  /** Says what was done, with the failures that are still news. */
  function say(text?: string, undo?: () => void) {
    const problem = notMoved(failures);
    page.say(text || problem ? { ...(text && { text }), ...(problem && { problem, onDismiss: () => (failures = []) }), ...(undo && { undo }) } : null);
  }

  /** Shows the change, waits for the ones before it, saves it and says what came of it. */
  function carryOut(steps: Step[], save: () => Promise<Changed | null>, { says, not, back }: { says: (done: string[]) => string; not?: string; back?: () => void }): Promise<Changed> {
    const key = ++lastKey;
    const ids = steps.flatMap((step) => step.ids);
    const cards = page.board()!.cards.filter(({ id }) => ids.includes(id));
    const shown = show(key, steps);
    // One that came in the middle of this person's drag has hardly been read.
    failures = failures.filter(({ id, at }) => !ids.includes(id) && performance.now() - at < STILL_NEWS);
    say();

    const mine = last.then(async () => {
      let result: Changed | null;
      let isAnswered = true;
      try {
        result = await save();
      } catch (cause) {
        const why = cause instanceof Error ? cause.message : "Something went wrong. Try again.";
        result = { done: [], failed: cards.map(({ id, number, title }) => ({ id, number: number ?? title, why })) };
        // Without a connection there is nothing to ask. The next refresh shows what became of it.
        isAnswered = Boolean((cause as { status?: number }).status);
      }
      const { done, failed, undo } = result ?? NONE;
      shown.end(done);
      if (!done.length) back?.();
      failures.push(...failed.map((one) => ({ ...one, not, at: performance.now() })));
      // Undo and what was done are only about the latest change.
      if (key === lastKey && done.length) say(says(done), undo && (() => takeBack(undo, back)));
      else if (failed.length) say();
      if (result && isAnswered) page.answered({ triage: shown.triage, closed: shown.closed });
      return result ?? NONE;
    });
    last = mine;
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
  function change(wanted: Change, { says, back }: Words): Promise<Changed> {
    const board = page.board()!;
    const first = board.cards.find(({ id }) => wanted.ids.includes(id));
    const from = first && columnOn(first, board.columns)?.name;
    const moves = [wanted.columnId, wanted.status, wanted.at].some((value) => value !== undefined);
    const save = async () => {
      let result = await page.post("change", { ...wanted, agreed: undefined });
      while (result.asks) {
        const { asks } = result;
        const yes = await ask({ key: ++asked, asks, many: wanted.ids.length, from });
        if (yes === null) return { done: [], failed: board.cards.filter(({ id }) => wanted.ids.includes(id)).map(({ id, number, title }) => ({ id, number: number ?? title, why: LEFT })) };
        if (!yes) return null;
        result = await page.post("change", { ...wanted, agreed: asks });
      }
      return result;
    };
    return carryOut([stepFor(wanted, board)], save, { says: () => says, back, ...(!moves && { not: "changed" }) });
  }

  /** Puts tickets back as they were before a change, each on its own, as they can come from different columns. */
  function takeBack(undo: Undo[], back?: () => void) {
    const { columns, cards } = page.board()!;
    const steps = undo.map(({ id, before: { columnId, at, assigneeId, priority } }): Step => {
      const column = columns.find((one) => one.id === columnId) ?? columns.find((one) => one.id === page.statusOf(columnId ?? ""));
      return { ids: [id], at, change: { assigneeId, priority, updatedAt: Date.now(), ...(column && { columnId: column.id, status: column.status }) } };
    });
    const nameOf = (id: string) => cards.find((card) => card.id === id)?.number ?? "the ticket";
    const says = (done: string[]) => `Undid the change to ${done.length === 1 ? nameOf(done[0]) : count(done.length, "ticket")}.`;
    void carryOut(steps, () => page.post("undo", { undo }), { says, not: "changed back" });
    back?.();
  }

  return {
    change,
    /** The board shows an answer that was asked for at `askedAt`, by performance.now. */
    shown(askedAt: number) {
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
