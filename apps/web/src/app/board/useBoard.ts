// The board's data: what the server last sent, with the changes that are on their way laid over it.
import { CLOSED_STATUSES } from "@relay/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Page } from "../../lib/board";
import type { Changed } from "../../lib/change-work";
import { api, useApi, useWorkspace } from "../api";
import { columnOn } from "../logic";
import { useMessage } from "../Message";
import type { BoardData, Card, ClosedData } from "../types";
import { keepChanges, NO_CHANGES } from "./changes";
import { isFull, totalOf, withClosed, withList, type ClosedList } from "./closed";
import { withPending } from "./pending";

/** How many tickets of a closed column were sent, and how many there are. Null while nobody has counted them. */
export type ClosedCount = { loaded: number; all: number | null };

/** Changes wait for each other, so one that never gets an answer can't be waited for. */
const SAVE_LIMIT = 60_000;

const isClosed = ({ status }: { status: Card["status"] }) => CLOSED_STATUSES.includes(status);

/** While `busy`, in the middle of a drag or with a menu open, nothing on the board changes by itself. */
export function useBoard(page: Page, busy: boolean) {
  const { me, version, refresh } = useWorkspace();
  const say = useMessage();
  const address = new URLSearchParams(page).toString();
  const [{ pending, crossings, question }, draw] = useState(NO_CHANGES);
  const [lists, setLists] = useState<Record<string, ClosedList>>({});
  const [answered, setAnswered] = useState(0); // Changes that the server has answered.
  const reloaded = useRef(0); // How many of those the board was asked for again.
  const sorted = useRef(false); // One of them took a ticket into or out of Triage, which the sidebar counts.

  // Changes go on after the board has left the page, so what they need is looked up when they need it.
  const now = useRef<{ board: BoardData | null; sent: BoardData | null; statusOf: (id: string) => Card["status"] | undefined; answered: (change: { triage: boolean; closed: string[] }) => void }>(null!);
  const [changes] = useState(() =>
    keepChanges({
      board: () => now.current.board,
      sent: () => now.current.sent,
      statusOf: (id) => now.current.statusOf(id),
      post: (path, body) => api<Changed>(`work/${path}`, { method: "POST", body, signal: AbortSignal.timeout(SAVE_LIMIT) }),
      draw,
      say,
      answered: (change) => now.current.answered(change),
    }),
  );
  const hasLeft = useRef(false);
  useEffect(
    () => () => {
      hasLeft.current = true;
      changes.leave();
    },
    [],
  );
  const isSaving = pending.some(({ savedAt }) => savedAt === undefined);
  useEffect(() => {
    if (!isSaving) return;
    // What waits would be lost with the tab.
    const stay = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [isSaving]);

  const paused = busy || isSaving;
  const { data, error, reload } = useApi<BoardData>(`board?${address}`, { live: true, paused, onShown: changes.shown });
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
      changes.counted(columnId, askedAt);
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

  now.current = {
    board,
    sent,
    statusOf: (id) => me.columns.find((column) => column.id === id)?.status,
    answered: ({ triage, closed }) => {
      if (hasLeft.current) return void refresh(); // The page that is open now can show the ticket too.
      if (triage) sorted.current = true;
      setAnswered((n) => n + 1);
      closed.forEach((id) => full.includes(id) && count(id));
    },
  };

  return {
    /** The cards as they are with every change that is on its way. Null until it has loaded. */
    board,
    /** By the ids of the closed columns. */
    closed,
    /** Saves a change and says what came of it, with Undo. Always the same function. */
    change: changes.change,
    showMore,
    reload,
    error,
    /** What to ask the person before a change goes on. Not in the middle of something else. */
    question: busy ? null : question,
    /** Whether the cards are ahead of the server. */
    ahead: pending.length > 0,
    /** Whether a change still waits for the server, or for the person's answer. */
    isSaving,
    /** The same for a change to this ticket. */
    isChanging: (id: string) => pending.some(({ ids, savedAt }) => savedAt === undefined && ids.includes(id)),
  };
}
