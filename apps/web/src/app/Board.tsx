// The board of a team or a repo, as columns, in rows or as a list: its cards, moving them, and what is said about that.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Filter } from "@relay/shared";
import type { Change } from "../lib/change-request";
import { BoardRows } from "./board/BoardRows";
import { CardMenu, type List as Choice } from "./board/CardMenu";
import { atLeast } from "./board/closed";
import { columnAround, columnInUse } from "./board/column-in-use";
import { ColumnTabs, PANEL, tabId } from "./board/ColumnTabs";
import { Column, quietBar, type ColumnProps } from "./board/Column";
import type { Target } from "./board/drop";
import { NothingMatches } from "./board/FilterBar";
import { KeyList } from "./board/KeyList";
import { nextFocus, type Action } from "./board/keys";
import { movedByKey, whereWords, type List } from "./board/moves";
import { boxOf, dropShown } from "./board/new-tickets";
import { newlyOpened } from "./board/open-ticket";
import { sharedOrder, sortCards } from "./board/order";
import { withPending, type Refused } from "./board/pending";
import { dropChange, inRows, movedWords, rowChange, rowId, rowKey } from "./board/rows";
import { SelectionBar } from "./board/SelectionBar";
import { actsOn, MOST } from "./board/selection";
import { idText, marksIn, type Faces } from "./board/Stack";
import { firstColumn } from "./board/tabs";
import { TicketPanel } from "./board/TicketPanel";
import { ListColumn } from "./board/TicketList";
import { useAdding } from "./board/useAdding";
import type { useBoard } from "./board/useBoard";
import { useCardActions } from "./board/useCardActions";
import { useCardFocus } from "./board/useCardFocus";
import { useColumnMenu } from "./board/useColumnMenu";
import type { Display } from "./board/useDisplay";
import { useDrag } from "./board/useDrag";
import { useKeyRun } from "./board/useKeyRun";
import { useWide } from "./board/useMedia";
import { useNames } from "./board/useNames";
import { useOpenCard } from "./board/useOpenCard";
import { useSelection } from "./board/useSelection";
import type { OpenTicket } from "./board/useOpenTicket";
import { useKeptSpot, useSpot } from "./board/useSpot";
import { columnOn, count, inColumns } from "./logic";
import { Status } from "./parts";
import type { Card as Ticket } from "./types";

/** Around a page with a board: as high as the screen, less the frame's own space, so that the board fills the rest of it. */
export const fullScreen = "flex min-h-[calc(100dvh-7rem)] flex-col lg:min-h-[calc(100dvh-4rem)]";

/** How high the bar above every page is on a phone. */
const HEADER = 56;

/** The time, as it was at most a minute ago. */
function useMinute() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

type BoardProps = Pick<ReturnType<typeof useBoard>, "closed" | "passes" | "left" | "change" | "showMore" | "isChanging" | "address" | "reload"> & {
  board: NonNullable<ReturnType<typeof useBoard>["board"]>;
  /** What it is narrowed to, as `passes` has it. */
  filter: Filter;
  /** Takes all filters off. */
  onClear: () => void;
  display: Display;
  /** Whose columns these are, when they are one team's. */
  teamId?: string;
  /** The repo, on a repo's page. */
  repoId?: string;
  /** While a card is dragged or moved by key, or its menu is open. Then the board stays as it is. */
  isBusy: boolean;
  onBusy: (busy: boolean) => void;
  /** The ticket beside it. */
  beside: OpenTicket;
};

/** A ticket's number, or how many tickets it is. */
const nameOf = (cards: Ticket[]) => (cards.length === 1 ? (cards[0].number ?? cards[0].title) : count(cards.length, "ticket"));

/**
 * Fills what is left of the screen, with the open ticket beside it. Each column scrolls by itself, or rows and a list as a
 * whole, and so does the ticket. A phone shows one column, and the page scrolls.
 */
export const Board = memo(function Board({ board, closed, passes, left, filter, onClear, display, teamId, repoId, address, reload, change, showMore, isChanging, isBusy, onBusy, beside }: BoardProps) {
  const root = useRef<HTMLDivElement>(null);
  const isWide = useWide();
  const now = useMinute();
  const names = useNames();
  const { prefs: { layout, order, rows, show, collapsed, column: remembered }, change: changeDisplay } = display;
  const by = layout === "board" && isWide ? rows : "none";
  const hasRows = by !== "none";
  const isAlone = layout === "board" && !isWide; // One column at a time.
  const spot = useSpot();
  const [opened, setOpened] = useState<string[]>(spot.start?.opened ?? []); // Hidden columns that are shown for now, the last one opened last.
  const { columns, shared } = board;
  const isNone = left !== null && left.isAll && !left.many;
  const ordered = shared && order === "shared";
  const hasOrder = (columnId: string) => ordered && !closed[columnId];

  const { run, go, endNow } = useKeyRun((run) => {
    onBusy(false);
    const moving = cardsOf(movedByKey(run, board.cards, columns));
    const list = lists.find(({ column }) => column.id === run.columnId);
    if (moving.length && list) act(firstOf(run.id, cardsOf(run.ids)), moving, to(run.columnId, run.at), moved(moving, list, placeOf(moving, list)));
  });
  /** The ones of these that were in a column before a key began to move them. */
  const wereIn = (columnId: string, ids: string[]) => new Set(board.cards.filter((card) => ids.includes(card.id) && columnOn(card, columns)?.id === columnId).map(({ id }) => id));
  const cards = useMemo(() => {
    const column = run && columns.find(({ id }) => id === run.columnId);
    return column ? withPending(board.cards, [{ key: 0, ids: run.ids, at: run.at, change: { columnId: column.id, status: column.status, updatedAt: Date.now() } }]) : board.cards;
  }, [board, run]);
  const byId = useMemo(() => new Map(cards.map((card) => [card.id, card])), [cards]);
  const cardsOf = (ids: string[]) => ids.flatMap((id) => byId.get(id) ?? []);
  /** The one that the person has hold of is first, as focus goes with it. */
  const firstOf = (id: string, some: Ticket[]) => [...some].sort((a, b) => Number(b.id === id) - Number(a.id === id));
  /** These as they go to a new place, also in the middle of a move by key. */
  const inOrder = (ids: string[]) => sharedOrder(ids, board.cards, columns);
  const lists = useMemo(
    () => inColumns(columns, cards.filter((card) => run?.ids.includes(card.id) || passes(card))).map(({ column, items }) => ({ column, cards: sortCards(items, closed[column.id] ? "updated" : order) })),
    [cards, passes, order],
  );
  const all = useMemo(() => new Map(inColumns(columns, cards).map(({ column, items }) => [column.id, items.map(({ id }) => id)])), [cards]);

  /**
   * Saves a change that is `meant` for these tickets and says what came of it. `moving` are those that it changes. Of them,
   * the selected ones aren't any more, unless they weren't changed. Focus goes with the first one, also back when it can't stay
   * where it went.
   */
  async function act(meant: Ticket[], moving: Ticket[], what: Omit<Change, "ids">, says: (done: Ticket[]) => string, left: Refused[] = []) {
    const [card] = meant;
    const was = new Set(selection.ids);
    const taken = meant.flatMap(({ id }) => (was.has(id) ? [id] : []));
    selection.leaveOut(taken);
    const all = new Map(moving.map((one) => [one.id, one]));
    const { done, failed } = await change({ ids: [...all.keys()], ...what }, {
      says: (ids) => says(ids.map((id) => all.get(id)!)),
      back: () => follow(card.id),
      left,
      onLeft: (ids) => selection.putBack(ids.filter((id) => taken.includes(id)), was),
    });
    if (!done.length && !failed.length) selection.putBack(taken, was); // The person said no, so nothing happened.
  }
  const to = (columnId: string, at?: Change["at"]) => (shared ? { columnId, ...(at && { at }) } : { status: columns.find(({ id }) => id === columnId)!.status });
  const idsOf = (some: Ticket[]) => new Set(some.map(({ id }) => id));
  const placeOf = (moving: Ticket[], list: List) => list.cards.findIndex(({ id }) => idsOf(moving).has(id));
  /** The column, and for one ticket the place in it. With rows on that isn't the place that the person sees. */
  const where = (moving: Ticket[], list: List, index: number | null) => whereWords(list, moving.length === 1 && hasOrder(list.column.id) && !hasRows ? index : null, idsOf(moving), left !== null);
  /** What to say of tickets that go to a column, once it is known which of them did, and to a row. */
  const moved = (moving: Ticket[], list: List, index: number | null, row?: Parameters<typeof movedWords>[2]) => {
    const wereThere = wereIn(list.column.id, moving.map(({ id }) => id));
    return (done: Ticket[]) => {
      const stay = done.every(({ id }) => wereThere.has(id));
      if (stay && !row && done.length > 1) return `Moved ${nameOf(done)} within ${list.column.name}.`;
      return movedWords(nameOf(done), row && stay ? null : where(moving, list, index), row, done.length > 1);
    };
  };

  /** Gives tickets a person, a priority or a repo, or none. */
  const give = (meant: Ticket[], what: "person" | "priority" | "repo", key: string | null) =>
    void act(meant, meant.filter((card) => rowKey(card, what) !== key), rowChange(what, key), (done) => movedWords(nameOf(done), null, { by: what, key, names }, done.length > 1));

  const hidden = lists.filter(({ column }) => column.hidden);
  const shown = useMemo(
    () => [...lists.filter(({ column }) => !column.hidden), ...opened.flatMap((id) => lists.find(({ column }) => column.hidden && column.id === id) ?? [])],
    [lists, opened],
  );

  // The column that a phone shows. Which one it starts on is settled once it has something to show: with a filter on, finished
  // tickets come later than the others.
  const tabs = useMemo(() => (isAlone ? [...lists.filter(({ column }) => !column.hidden), ...hidden] : []), [lists, isAlone]);
  const [tab, setTab] = useState<{ id: string; isSettled: boolean } | null>(null);
  const showsIn = (id: string | null | undefined) => left === null || Boolean(tabs.find(({ column }) => column.id === id)?.cards.length);
  function startTab() {
    // An address with a filter starts on a column that shows something. What matches in a closed one can still be on its way.
    const kept = tabs.find(({ column }) => column.id === spot.start?.column)?.column;
    const isKept = kept && (showsIn(kept.id) || kept.status === "released" || kept.status === "dropped");
    // From a wider window, where something can be typed, or from a ticket.
    const back = tab ? undefined : (columnInUse() ?? columnAround(root.current?.querySelector("[data-adding]")) ?? (isKept ? kept.id : undefined));
    if (back && tabs.some(({ column }) => column.id === back)) return { id: back, isSettled: true };
    const id = firstColumn(tabs.map(({ column }) => column), tabs.flatMap(({ cards }) => cards), showsIn(remembered) ? remembered : undefined);
    return { id, isSettled: showsIn(id) };
  }
  const isThere = tabs.some(({ column }) => column.id === tab?.id);
  const nowTab = !isAlone ? null : tab && isThere && (tab.isSettled || showsIn(tab.id)) ? tab : startTab();
  if (nowTab?.id !== tab?.id || nowTab?.isSettled !== tab?.isSettled) setTab(nowTab);
  const alone = tabs.find(({ column }) => column.id === nowTab?.id);
  /** The columns that are drawn. */
  const drawn = isAlone ? (alone ? [alone] : []) : shown;

  const bands = useMemo(() => (by === "none" ? [] : inRows(shown, by, names)), [shown, by, names]);
  /** The cards at a target, or null when it went while a card was on its way there. */
  const listAt = ({ columnId, row }: Target): List | null =>
    (row === undefined ? lists : (bands.find(({ key }) => key === row)?.lists ?? [])).find(({ column }) => column.id === columnId) ?? null;

  // A board that goes in the middle of something never hears that it ended.
  useEffect(() => () => onBusy(false), [onBusy]);
  const [heard, setHeard] = useState(""); // For a screen reader, while a card is on its way.
  const { lifted, over } = useDrag({
    root,
    ordered,
    goingWith: (id) => actsOn(selection.ids, id),
    onLift: ({ ids }) => {
      endNow();
      onBusy(true);
      setHeard(`Picked up ${nameOf(cardsOf(ids))}.`);
    },
    accepts: ({ ids }, target) => (dropped(ids, target) ? target : null),
    onEnd: ({ id, ids }, target) => {
      onBusy(false);
      const going = cardsOf(ids);
      const drop = target && dropped(ids, target);
      setHeard(going.length && !drop ? `Put ${nameOf(going)} back.` : ""); // The message says where they landed.
      if (!drop) return;
      const moving = cardsOf(drop.ids);
      const list = lists.find(({ column }) => column.id === target.columnId)!;
      const row = target.row !== undefined && moving.some((card) => rowKey(card, by) !== target.row) ? { by, key: target.row, names } : undefined;
      void act(firstOf(id, going), moving, drop.what, moved(moving, list, target.index, row), drop.left);
    },
  });
  function dropped(ids: string[], target: Target) {
    const list = listAt(target);
    return list && dropChange(cardsOf(inOrder(ids)), target, { columns, cell: list.cards, by, names, shared });
  }
  useEffect(() => {
    const list = over && listAt(over);
    if (lifted && list) setHeard(`${whereWords(list, over.index, new Set(lifted.ids), left !== null)}.`);
  }, [over]);

  const isCollapsed = (key: string | null) => collapsed.includes(rowId(by, key));
  const cells = (some: List[]) => some.map((list) => list.cards.map(({ id }) => id));
  // By row, and the cards that are below each other: in a column, through all its rows, or in the whole list.
  const grid = hasRows ? bands.filter(({ key }) => !isCollapsed(key)).map((row) => cells(row.lists)) : [cells(drawn)];
  const stacks = layout === "list" ? [grid[0].flat()] : drawn.map((_, column) => grid.flatMap((cells) => cells[column]));
  const { stop, follow, goTo, onFocus } = useCardFocus({
    root,
    columns: stacks,
    standsFor: (id) => {
      const card = cards.find((one) => one.id === id);
      const its = card && columnOn(card, columns);
      if (!its || isAlone) return null; // On a phone the person stays in their column.
      const isShown = shown.some(({ column }) => column === its);
      return isShown ? `[data-row-name="${CSS.escape(rowId(by, rowKey(card, by)))}"]` : `button[data-drop="${CSS.escape(its.id)}"]`;
    },
    isMoving: run !== null,
  });

  const { ticket, isNew, open, close } = beside;
  const selection = useSelection({ root, stacks: isAlone ? cells(tabs) : layout === "list" ? cells(drawn) : stacks, isHeld: isBusy, endNow, open });
  const many = selection.ids.length;
  const openCard = useOpenCard({ root, cards, ticket, stop, follow });
  useKeptSpot(root, spot, opened, alone?.column.id);

  const toggled = useRef<(id: string) => void>(null!);
  toggled.current = (id) => changeDisplay({ collapsed: collapsed.includes(id) ? collapsed.filter((one) => one !== id) : [...collapsed, id] });
  const toggleRow = useCallback((id: string) => toggled.current(id), []);

  const { menu, openList, onMenu, closeMenu, onContextMenu, listsKeys, closeKeys } = useCardActions({
    root,
    columns,
    cards,
    listsAround: (card) => bands.find(({ key }) => key === rowKey(card, by))?.lists ?? (alone && !shown.includes(alone) ? [...shown, alone] : shown),
    nextTo: (id: string, action: Action) => nextFocus(stacks, id, action, grid),
    whole: all,
    inOrder,
    hasOrder,
    isDragging: lifted !== null,
    selection,
    onBusy,
    closeTicket: ticket === null ? null : close,
    go,
    endNow,
    follow,
    goTo,
  });
  const inColumn = menu ? columns.find((column) => menu.cards.every((card) => columnOn(card, columns) === column)) : undefined;
  const adds = useAdding({ columns, teamId, repoId, filter, names, address, reload });
  const columnMenu = useColumnMenu({ root, columns, teamId, onAdd: ({ id }) => adds.open(id, null), onBusy, setOpened });
  useEffect(() => dropShown(new Set(board.cards.map(({ id }) => id))), [board]);
  // A teammate can hide a column while something is typed in it.
  useEffect(() => {
    const typedIn = columns.filter(({ id, hidden }) => hidden && boxOf(adds.nameOf(id)).get()?.title.trim()).map(({ id }) => id);
    if (typedIn.some((id) => !opened.includes(id))) setOpened([...new Set([...opened, ...typedIn])]);
  }, [columns]);

  // Each tab has its own place on the page. The tabs stay where they are when the column changes.
  const places = useRef(new Map<string, { top: number; drawn: number }>());
  const wasAlone = useRef<string | undefined>(undefined);
  function chooseTab(id: string) {
    if (alone) {
      // As many cards as reach its place: a long column would take long to draw as a whole.
      const reach = [...root.current!.querySelectorAll("[data-card]")].findIndex((card) => card.getBoundingClientRect().top > innerHeight);
      places.current.set(alone.column.id, { top: scrollY, drawn: reach < 0 ? alone.cards.length : reach + 1 });
    }
    if (columns.find((column) => column.id === id)?.hidden && !opened.includes(id)) setOpened([...opened, id]); // So it shows in a wider window too.
    setTab({ id, isSettled: true });
    if (id !== remembered) changeDisplay({ column: id });
  }
  useLayoutEffect(() => {
    const was = wasAlone.current;
    wasAlone.current = alone?.column.id;
    if (!was || !alone || was === alone.column.id) return;
    const top = scrollY + root.current!.getBoundingClientRect().top - HEADER;
    if (scrollY > top - 1) window.scrollTo({ top: Math.max(top, places.current.get(alone.column.id)?.top ?? 0), behavior: "instant" });
  }, [alone?.column.id]);

  // Each step of a card that is moved by key.
  useEffect(() => {
    const card = run && cards.find(({ id }) => id === run.id);
    const list = card && listAt({ columnId: run.columnId, index: null, ...(hasRows && { row: rowKey(card, by) }) });
    const moving = run ? cardsOf(movedByKey(run, board.cards, columns)) : [];
    if (list && moving.length) setHeard(`${whereWords(list, hasOrder(run!.columnId) ? placeOf(moving, list) : null, idsOf(moving), left !== null)}.`);
    else if (!lifted) setHeard("");
  }, [run]);

  const openedBefore = useRef(opened);
  useEffect(() => {
    const id = newlyOpened(openedBefore.current, opened);
    openedBefore.current = opened;
    if (id && !isAlone) root.current?.querySelector(`[data-column="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [opened]);

  /** How many tickets a column has, in words, and with a filter how many of them it leaves. */
  const manyIn = (id: string, here: number) => {
    const count = closed[id];
    const many = atLeast(count?.all ?? here, count?.all !== null);
    const whole = atLeast(count?.whole ?? all.get(id)?.length ?? here, count?.whole !== null);
    return many === whole ? many : `${many} of ${whole}`;
  };

  // The button for more goes when they come, or moves down. Whoever pressed it goes on at the first of them.
  const [asked, setAsked] = useState<{ columnId: string; had: Set<string> } | null>(null);
  const idsIn = (columnId: string) => new Set(lists.find(({ column }) => column.id === columnId)?.cards.map(({ id }) => id));
  const asks = useRef<ColumnProps["showMore"]>(null!);
  asks.current = async (columnId) => {
    const had = idsIn(columnId);
    await showMore(columnId);
    setAsked({ columnId, had });
  };
  const askMore = useCallback((columnId: string) => asks.current(columnId), []);
  useEffect(() => {
    if (!asked) return;
    setAsked(null);
    const here = idsIn(asked.columnId);
    const first = stacks.flat().find((id) => here.has(id) && !asked.had.has(id));
    if (first) follow(first);
  }, [asked]);

  const personOf = useCallback(({ assigneeId }: Ticket) => (assigneeId ? (names.people.get(assigneeId) ?? "Unknown") : undefined), [names]);
  const faces = useMemo<Faces>(() => ({ show, now, personOf, repoNames: names.repos, onCard: selection.onCard, onBox: selection.onBox, onMenu }), [show, now, personOf, names, onMenu]);
  const marks = { lifted: lifted ? idText(lifted.ids) : "", stop, menu: menu?.id ?? null, openId: openCard.id, selected: idText(selection.ids) };
  const ListOrColumn = layout === "list" ? ListColumn : Column;
  const isBeside = isWide && layout === "board"; // Where the hidden columns are. Otherwise they are below.
  const strip = !isAlone && !!hidden.length && (
    <section aria-label="Hidden columns" className={`shrink-0 ${isBeside ? "sticky top-0 w-44" : ""}`}>
      <h2 className={`text-[13px] text-faint ${isBeside ? "p-2.5" : "py-2.5"}`}>Hidden:</h2>
      <div className={`gap-1 ${isBeside ? "grid" : "flex flex-wrap"}`}>
        {hidden.map(({ column, cards: list }) => {
          const isOpen = opened.includes(column.id);
          return (
            <button
              key={column.id}
              type="button"
              aria-pressed={isOpen}
              data-drop={column.off ? undefined : column.id}
              data-unordered=""
              onClick={() => setOpened(isOpen ? opened.filter((id) => id !== column.id) : [...opened, column.id])}
              className={`flex min-h-11 max-w-full cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-left text-sm md:min-h-9 ${over?.columnId === column.id ? "relative z-60 border-handoff bg-raised text-fg" : isOpen ? "border-line bg-raised text-fg" : "border-transparent text-muted transition-colors hover:bg-raised hover:text-fg"}`}
            >
              <span className="mr-auto min-w-0"><Status status={column.status} label={column.name} /></span>
              <span className="shrink-0 text-[13px] text-faint">{manyIn(column.id, list.length)}</span>
            </button>
          );
        })}
      </div>
    </section>
  );

  return (
    // A phone's page is high enough for the tabs to stay at its top, however few cards a column has.
    <div className={`flex gap-4 ${isAlone ? "min-h-[calc(100dvh-3.5rem)] flex-1" : "min-h-[75dvh] flex-[1_1_0] md:min-h-[26rem]"}`}>
      <div ref={root} data-selecting={many ? "" : undefined} onContextMenu={onContextMenu} onFocus={onFocus} onPointerDownCapture={selection.onPointerDown} className={`group/board relative flex min-w-0 flex-1 flex-col ${isAlone ? "" : "gap-3"}`}>
        <p role="status" className="sr-only">{heard}</p>
        <p role="status" className="sr-only">{many > 0 && `${many} selected${selection.isFull ? `. ${MOST} is the most at once` : ""}.`}</p>
        {alone && <ColumnTabs tabs={tabs.map(({ column, cards }) => ({ column, many: manyIn(column.id, cards.length) }))} current={alone.column.id} onChoose={chooseTab} />}
        <div
          key={layout + by} // Another view starts at the top.
          data-scroller=""
          data-scrolls={layout === "list" || hasRows ? "" : undefined}
          {...(alone ? { id: PANEL, role: "tabpanel", "aria-labelledby": tabId(alone.column.id) } : { role: "region", "aria-label": "Board" })}
          tabIndex={stop ? -1 : 0}
          className={isAlone ? "flex-1 pb-2 focus-visible:-outline-offset-2" : `-ml-5 min-h-0 flex-[1_1_0] overscroll-x-contain pb-2 pl-5 ${quietBar} focus-visible:-outline-offset-2 lg:-ml-9 lg:pl-9 ${ticket === null ? "-mr-5 pr-5 lg:-mr-9 lg:pr-9" : ""} ${layout === "list" ? "flex scroll-pt-14 flex-col overflow-x-hidden overflow-y-auto" : hasRows ? "flex scroll-pt-14 items-start gap-3 overflow-auto" : "flex gap-3 overflow-x-auto"}`}
        >
          {!drawn.length && <p className="flex-1 self-start rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">Every column is hidden</p>}
          {hasRows && !!shown.length && (
            <BoardRows
              lists={shown}
              rows={bands}
              names={names}
              by={by}
              collapsed={collapsed}
              onToggle={toggleRow}
              closed={closed}
              manyIn={manyIn}
              ordered={ordered}
              over={over}
              marks={marks}
              faces={faces}
              adds={adds}
              heads={columnMenu.heads}
              stateOf={columnMenu.stateOf}
              showMore={askMore}
              start={spot.start}
            />
          )}
          {!hasRows && drawn.map(({ column, cards: list }) => (
            <ListOrColumn
              key={column.id}
              column={column}
              cards={list}
              many={manyIn(column.id, list.length)}
              saysNone={left !== null && !isNone && !list.length && !!all.get(column.id)?.length && closed[column.id]?.all !== null}
              count={closed[column.id]}
              isOrdered={hasOrder(column.id)}
              // The number is all that a column's line depends on, so that only two columns are drawn again when it moves.
              over={over?.columnId === column.id ? (over.index ?? "all") : null}
              drawn={places.current.get(column.id)?.drawn ?? spot.start?.columns[column.id]?.[1]}
              faces={faces}
              adds={adds}
              isAlone={isAlone}
              heads={columnMenu.heads}
              state={columnMenu.stateOf(column.id)}
              showMore={askMore}
              {...marksIn(list, marks)}
            />
          ))}
          {isBeside && strip}
        </div>
        {isNone && <div className="pointer-events-none absolute inset-x-0 top-28 flex justify-center px-4 *:pointer-events-auto"><NothingMatches onClear={onClear} /></div>}
        {!isBeside && strip}
        {menu && (
          <CardMenu
            key={`${menu.id} ${menu.start}`}
            cards={menu.cards}
            isSelection={menu.isSelection}
            name={nameOf(menu.cards)}
            columns={columns.filter((column) => !column.off || column === inColumn)}
            column={inColumn}
            start={menu.start}
            at={menu.at}
            onColumn={(column) => {
              const drop = dropped(menu.ids, { columnId: column.id, index: null });
              if (!drop) return;
              const moving = cardsOf(drop.ids);
              void act(menu.cards, moving, drop.what, moved(moving, lists.find((list) => list.column === column)!, 0));
            }}
            onAssignee={(assigneeId) => give(menu.cards, "person", assigneeId)}
            onPriority={(priority) => give(menu.cards, "priority", priority)}
            onRepo={(repoId) => give(menu.cards, "repo", repoId)}
            onSelect={selection.isFull ? undefined : () => selection.select(menu.id!, false)}
            onClear={selection.clear}
            onOpen={() => open(menu.cards[0])}
            onClose={closeMenu}
          />
        )}
        {many > 0 && <SelectionBar many={many} isFull={selection.isFull} hasRepos={names.repos.size > 0} open={menu?.button ? (menu.start as Choice) : null} onList={openList} onClear={selection.clear} />}
        {columnMenu.opened}
        {listsKeys && <KeyList onClose={closeKeys} />}
      </div>
      {ticket !== null && <TicketPanel key={ticket} ticket={ticket} isNew={isNew} number={openCard.number} isChanging={openCard.id !== null && isChanging(openCard.id)} onItem={openCard.onItem} open={open} close={close} />}
    </div>
  );
});
