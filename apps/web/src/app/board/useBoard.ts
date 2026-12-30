// The board's data: what the server last sent, with the changes that are on their way laid over it.
import type { Filter } from "@relay/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Page } from "../../lib/board";
import type { Changed } from "../../lib/change-work";
import { api, useApi, useWorkspace } from "../api";
import { columnOn } from "../logic";
import { useMessage } from "../Message";
import { inPlace } from "../messages";
import type { BoardData, Card } from "../types";
import { keepChanges, NO_CHANGES } from "./changes";
import { countLeft, foundTotal, leftBy, movedSince, totalOf, withClosed, type ClosedCount, type ClosedList } from "./closed";
import { queryOf } from "./filters";
import { boardCame } from "./new-tickets";
import { withPending } from "./pending";
import { isClosed, useClosed } from "./useClosed";

/** Changes wait for each other, so one that never gets an answer can't be waited for. */
export const SAVE_LIMIT = 60_000;

/** While `busy`, in the middle of a drag or with a menu open, nothing on the board changes by itself. */
export function useBoard(page: Page, busy: boolean, filter: Filter) {
  const { me, version, refresh } = useWorkspace();
  const say = useMessage();
  const address = new URLSearchParams(page).toString();
  const [{ pending, crossings, question }, draw] = useState(NO_CHANGES);
  const [answered, setAnswered] = useState(0); // Changes that the server has answered.
  const reloaded = useRef(0); // How many of those the board was asked for again.
  const sorted = useRef(false); // One of them took a ticket into or out of Triage, which the sidebar counts.

  // Changes go on after the board has left the page, so what they need is looked up when they need it.
  const now = useRef<{ board: BoardData | null; sent: BoardData | null; older: ClosedList[]; statusOf: (id: string) => Card["status"] | undefined; answered: (change: { triage: boolean; closed: string[] }) => void }>(null!);
  const [changes] = useState(() =>
    keepChanges({
      board: () => now.current.board,
      sent: () => now.current.sent,
      withOlder: (cards) => withClosed(cards, now.current.older),
      statusOf: (id) => now.current.statusOf(id),
      post: (path, body) => api<Changed>(`work/${path}`, { method: "POST", body, signal: AbortSignal.timeout(SAVE_LIMIT) }),
      draw,
      say: (message) => say(inPlace(message)),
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
  const onShown = useCallback((askedAt: number, board: BoardData) => {
    changes.shown(askedAt, board);
    boardCame(address, askedAt, board.cards);
  }, [address]);
  const { data, error, reload } = useApi<BoardData>(`board?${address}`, { live: true, paused, onShown });
  useEffect(() => {
    if (paused || reloaded.current === answered) return;
    reloaded.current = answered;
    void (sorted.current ? refresh() : reload()); // Refreshing loads this too.
    sorted.current = false;
  }, [paused, answered]);

  // Another tab changed the workspace, and the other one has a board at this address too. The page around it and the sidebar
  // don't load again by themselves.
  const isElsewhere = data !== null && data.workspaceId !== me.workspace.id;
  useEffect(() => {
    if (isElsewhere) void refresh();
  }, [isElsewhere]);

  const query = useMemo(() => queryOf(filter, "repo" in page), [filter]);
  const { lists, found, failed, full, load, search, again, recount } = useClosed({ data, address, query, version, onCounted: changes.counted });

  const drawn = useRef(new Map<string, { card: Card; text: string }>());
  const cards = useMemo(() => {
    // A card that says the same as before stays the same object, so that it isn't drawn again.
    const same = (card: Card) => {
      const [text, old] = [JSON.stringify(card), drawn.current.get(card.id)];
      if (old?.text === text) return old.card;
      drawn.current.set(card.id, { card, text });
      return card;
    };
    return data?.cards.map(same);
  }, [data]);
  const isFiltered = query !== "";
  const older = useMemo(() => [...Object.values(lists), ...(isFiltered ? Object.values(found) : [])], [lists, found, isFiltered]);
  const sent = useMemo(() => data && { ...data, cards: withClosed(cards!, older) }, [data, older]);
  const view = useMemo(() => {
    if (!sent) return null;
    const { columns } = sent;
    const board: BoardData = { ...sent, cards: withPending(sent.cards, pending) };
    const answers = Object.fromEntries(Object.entries(found).filter(([, list]) => list.query === query));
    const passes = leftBy(filter, columns, answers, crossings);
    const cardsIn = (cards: Card[], columnId: string) => cards.filter((card) => columnOn(card, columns)?.id === columnId);
    const counts = columns.filter(isClosed).map(({ id }): [string, ClosedCount] => {
      const here = cardsIn(board.cards, id);
      const change = movedSince(crossings, id, lists[id]?.askedAt).reduce((sum, { by }) => sum + by, 0);
      const whole = totalOf({ full: full.includes(id), shown: here.length, total: lists[id]?.total, change });
      if (!isFiltered) return [id, { loaded: cardsIn(sent.cards, id).length, all: whole, whole, isLooking: false, isUnanswered: false }];
      const [list, shown] = [answers[id], here.filter(passes).length];
      const isUnanswered = !list && failed[id] === query;
      return [id, { loaded: shown, all: list ? foundTotal(list, shown) : null, whole, isLooking: !list && !isUnanswered, isUnanswered }];
    });
    const closed = Object.fromEntries(counts);
    return { board, closed, passes, left: isFiltered ? countLeft(board, passes, closed) : null };
  }, [sent, pending, crossings, full, lists, found, failed, filter]);
  const held = useRef(view);
  if (!busy) held.current = view;
  const { board = null, closed = {}, passes = () => true, left = null } = held.current ?? {};

  /** Gets the next 50 tickets of a closed column. Always the same function, so a column isn't drawn again for it. */
  const showMore = useCallback(
    (columnId: string) => {
      const { closed, left } = held.current!;
      return (left ? search : load)(columnId, closed[columnId].loaded);
    },
    [load, search],
  );

  now.current = {
    board,
    sent,
    older,
    statusOf: (id) => me.columns.find((column) => column.id === id)?.status,
    answered: ({ triage, closed }) => {
      if (hasLeft.current) return void refresh(); // The page that is open now can show the ticket too.
      if (triage) sorted.current = true;
      setAnswered((n) => n + 1);
      recount(closed);
    },
  };

  return {
    /** As the server is asked for this board. */
    address,
    /** The cards as they are with every change that is on its way. Null until it has loaded. */
    board,
    /** By the ids of the closed columns. */
    closed,
    /** Whether the filter leaves a card. */
    passes,
    /** How many tickets it leaves, of how many. Null without a filter. */
    left,
    /** Saves a change and says what came of it, with Undo. Always the same function. */
    change: changes.change,
    showMore,
    /** Looks once more in the closed columns where the filter got no answer. */
    again,
    reload,
    error,
    /** What to ask the person before a change goes on. Not in the middle of something else. */
    question: busy ? null : question,
    /** Whether the cards are ahead of the server. */
    ahead: pending.length > 0,
    /** Whether a change still waits for the server, or for the person's answer. */
    isSaving,
    /** The same for a change to this ticket. */
    isChanging: useCallback((id: string) => pending.some(({ ids, savedAt }) => savedAt === undefined && ids.includes(id)), [pending]),
  };
}
