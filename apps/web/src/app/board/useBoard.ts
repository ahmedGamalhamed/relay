// The board's data, and the changes made on it. A change shows at once and is saved behind that.
import { CLOSED_STATUSES } from "@relay/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Page } from "../../lib/board";
import type { Asks, Change } from "../../lib/change-request";
import type { Changed } from "../../lib/change-work";
import { api, ApiError, useApi, useWorkspace } from "../api";
import { columnOn } from "../logic";
import type { BoardData, Card, ClosedData } from "../types";
import { isFull, totalOf, withClosed, withList, type ClosedList } from "./closed";
import { notMoved, settled, withPending, type NotMoved, type Pending } from "./pending";

/** What the server asks before a change that loses something. `from` is the column that the first ticket was in. */
export type Question = { key: number; asks: Asks; from?: string; answer: (yes: boolean) => void };
/** How many tickets of a closed column were sent, and how many there are. Null while nobody has counted them. */
export type ClosedCount = { loaded: number; all: number | null };

/** A ticket that a change took into or out of a closed column, until that column is counted again. */
type Crossing = { key: number; id: string; columnId: string; by: 1 | -1; savedAt?: number };

const isClosed = ({ status }: { status: Card["status"] }) => CLOSED_STATUSES.includes(status);

/** While `busy`, in the middle of a drag or with a menu open, nothing on the board changes by itself. */
export function useBoard(page: Page, busy: boolean) {
  const { version, refresh } = useWorkspace();
  const address = new URLSearchParams(page).toString();
  const [pending, setPending] = useState<Pending[]>([]);
  const [crossings, setCrossings] = useState<Crossing[]>([]);
  const [lists, setLists] = useState<Record<string, ClosedList>>({});
  const [questions, setQuestions] = useState<Question[]>([]);
  const [failed, setFailed] = useState<NotMoved[]>([]);
  const [answered, setAnswered] = useState(0); // Changes that the server has answered.
  const reloaded = useRef(0); // How many of those the board was asked for again.
  const sorted = useRef(false); // One of them took a ticket into or out of Triage, which the sidebar counts.
  const lastKey = useRef(0);

  const paused = busy || pending.some(({ savedAt }) => savedAt === undefined);
  const onShown = useCallback((askedAt: number) => setPending((list) => settled(list, askedAt)), []);
  const { data, error, reload } = useApi<BoardData>(`board?${address}`, { live: true, paused, onShown });
  useEffect(() => {
    if (paused || reloaded.current === answered) return;
    reloaded.current = answered;
    void (sorted.current ? refresh() : reload()); // Refreshing loads this too.
    sorted.current = false;
  }, [paused, answered]);

  const loadClosed = useCallback(
    async (columnId: string, shared: boolean, skip = 0) => {
      const askedAt = performance.now();
      const which = new URLSearchParams({ [shared ? "column" : "status"]: columnId, skip: String(skip) });
      const answer = await api<ClosedData>(`board/closed?${address}&${which}`);
      setLists((old) => ({ ...old, [columnId]: withList(old[columnId], answer, askedAt) }));
      setCrossings((list) => {
        const left = settled(list.filter((one) => one.columnId === columnId), askedAt);
        return list.filter((one) => one.columnId !== columnId || left.includes(one));
      });
    },
    [address],
  );
  // Without a total, the column says "50+".
  const count = (columnId: string) => void loadClosed(columnId, data!.shared).catch(() => undefined);
  // The board has all tickets of the other closed columns.
  const full = useMemo(() => (data ? data.columns.filter((column) => isClosed(column) && isFull(data.cards, column.status)).map(({ id }) => id) : []), [data]);
  useEffect(() => full.forEach(count), [full.join(), version]);

  const drawn = useRef(new Map<string, { card: Card; text: string }>());
  const sent = useMemo(() => {
    if (!data) return null;
    // A card that says the same as before stays the same object, so that it isn't drawn again.
    const same = (card: Card) => {
      const [text, old] = [JSON.stringify(card), drawn.current.get(card.id)];
      if (old?.text === text) return old.card;
      drawn.current.set(card.id, { card, text });
      return card;
    };
    return { ...data, cards: withClosed(data.cards.map(same), Object.values(lists)) };
  }, [data, lists]);
  const view = useMemo(() => {
    if (!sent) return null;
    const { columns } = sent;
    const board: BoardData = { ...sent, cards: withPending(sent.cards, pending) };
    const many = (cards: Card[], columnId: string) => cards.filter((card) => columnOn(card, columns)?.id === columnId).length;
    const counts = columns.filter(isClosed).map(({ id }): [string, ClosedCount] => {
      const change = crossings.reduce((sum, one) => (one.columnId === id ? sum + one.by : sum), 0);
      return [id, { loaded: many(sent.cards, id), all: totalOf({ full: full.includes(id), shown: many(board.cards, id), total: lists[id]?.total, change }) }];
    });
    return { board, closed: Object.fromEntries(counts) };
  }, [sent, pending, crossings, full, lists]);
  const held = useRef(view);
  if (!busy) held.current = view;
  const { board = null, closed = {} } = held.current ?? {};

  /** Gets the next 50 tickets of a closed column. Always the same function, so a column isn't drawn again for it. */
  const showMore = useCallback(
    (columnId: string) => {
      const { board, closed } = held.current!;
      return loadClosed(columnId, board.shared, closed[columnId].loaded);
    },
    [loadClosed],
  );

  /** Saves a change of 1 to 100 tickets. Null when it wasn't saved, or the person said no to what it would lose. */
  async function change(wanted: Change): Promise<Changed | null> {
    if (!board) return null;
    const key = ++lastKey.current;
    const { ids, at, agreed: _, ...fields } = wanted;
    const inColumn = (card: Card) => columnOn(card, board.columns);
    const cards = board.cards.filter(({ id }) => ids.includes(id));
    const to = board.columns.find(({ id }) => id === (wanted.columnId ?? wanted.status));
    const moving = cards.filter((card) => to && inColumn(card)?.id !== to.id);
    const crossing = moving.flatMap((card): Crossing[] =>
      [{ column: inColumn(card), by: -1 as const }, { column: to, by: 1 as const }].flatMap(({ column, by }) => (column && isClosed(column) ? [{ key, id: card.id, columnId: column.id, by }] : [])),
    );
    /** Takes the change off the cards it wasn't saved for. The rest waits for the board's next answer. */
    const end = (saved: string[]) => {
      const savedAt = performance.now();
      const isSaved = (id: string) => saved.includes(id);
      setPending((list) => list.flatMap((one) => (one.key !== key ? [one] : saved.length ? [{ ...one, ids: one.ids.filter(isSaved), savedAt }] : [])));
      setCrossings((list) => list.flatMap((one) => (one.key !== key ? [one] : isSaved(one.id) ? [{ ...one, savedAt }] : [])));
    };

    setFailed([]);
    setPending((list) => [...list, { key, ids, at, change: { ...fields, ...(to && { columnId: to.id, status: to.status }), ...(moving.length && { updatedAt: Date.now() }) } }]);
    setCrossings((list) => [...list, ...crossing]);
    const save = (agreed?: Asks) => api<Changed>("work/change", { method: "POST", body: { ...wanted, agreed } });
    try {
      let result = await save();
      while (result.asks) {
        const { asks } = result;
        const yes = await new Promise<boolean>((answer) => setQuestions((list) => [...list, { key, asks, from: cards[0] && inColumn(cards[0])?.name, answer }]));
        setQuestions((list) => list.filter((one) => one.key !== key));
        if (!yes) {
          end([]);
          return null;
        }
        result = await save(asks);
      }
      end(result.done);
      setFailed((list) => [...list, ...result.failed]);
      if (moving.some((card) => card.status === "inbox" || to?.status === "inbox")) sorted.current = true;
      setAnswered((n) => n + 1);
      new Set(crossing.map(({ columnId }) => columnId)).forEach((id) => full.includes(id) && count(id));
      return result;
    } catch (cause) {
      end([]);
      const why = cause instanceof Error ? cause.message : "Something went wrong. Try again.";
      setFailed((list) => [...list, ...cards.map(({ number, title }) => ({ number: number ?? title, why }))]);
      // Without a connection there is nothing to ask. The next refresh shows what became of it.
      if (cause instanceof ApiError && cause.status) setAnswered((n) => n + 1);
      return null;
    }
  }

  return {
    /** The cards as they are with every change that is on its way. Null until it has loaded. */
    board,
    /** By the ids of the closed columns. */
    closed,
    change,
    showMore,
    reload,
    error,
    /** What to ask the person before a change goes on. */
    question: questions[0] ?? null,
    /** Which tickets the last changes didn't move, and why. */
    problem: notMoved(failed),
    dismiss: () => setFailed([]),
    /** Whether the cards are ahead of the server. */
    ahead: pending.length > 0,
  };
}
