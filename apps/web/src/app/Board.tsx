// The board of a team or a repo, as columns, in rows or as a list: its cards, moving them, and what is said about that.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Change } from "../lib/change-request";
import { BoardRows } from "./board/BoardRows";
import { CardMenu } from "./board/CardMenu";
import { atLeast } from "./board/closed";
import { Column, quietBar, type ColumnProps } from "./board/Column";
import type { Target } from "./board/drop";
import { NothingMatches } from "./board/FilterBar";
import { KeyList } from "./board/KeyList";
import { nextFocus, type Action } from "./board/keys";
import { whereWords, type List } from "./board/moves";
import { newlyOpened } from "./board/open-ticket";
import { sortCards } from "./board/order";
import { withPending } from "./board/pending";
import { dropChange, inRows, movedWords, rowId, rowKey } from "./board/rows";
import { marksIn, type Faces } from "./board/Stack";
import { TicketPanel } from "./board/TicketPanel";
import { ListColumn } from "./board/TicketList";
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
import type { OpenTicket } from "./board/useOpenTicket";
import { useKeptSpot, useSpot } from "./board/useSpot";
import { columnOn, inColumns, type BoardColumn } from "./logic";
import { Status } from "./parts";
import type { Card as Ticket } from "./types";

/** Around a page with a board: as high as the screen, less the frame's own space, so that the board fills the rest of it. */
export const fullScreen = "flex min-h-[calc(100dvh-7rem)] flex-col lg:min-h-[calc(100dvh-4rem)]";

/** The time, as it was at most a minute ago. */
function useMinute() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

type BoardProps = Pick<ReturnType<typeof useBoard>, "closed" | "passes" | "left" | "change" | "showMore" | "isChanging"> & {
  board: NonNullable<ReturnType<typeof useBoard>["board"]>;
  /** Takes all filters off. */
  onClear: () => void;
  display: Display;
  /** Whose columns these are, when they are one team's. */
  teamId?: string;
  /** While a card is dragged or moved by key, or its menu is open. */
  onBusy: (busy: boolean) => void;
  onAdd: (column: BoardColumn) => void;
  /** The ticket beside it. */
  beside: OpenTicket;
};

const nameOf = ({ number, title }: Ticket) => number ?? title;

/** Fills what is left of the screen, with the open ticket beside it. Each column scrolls by itself, or rows and a list as a whole, and so does the ticket. */
export const Board = memo(function Board({ board, closed, passes, left, onClear, display, teamId, change, showMore, isChanging, onBusy, onAdd, beside }: BoardProps) {
  const root = useRef<HTMLDivElement>(null);
  const isWide = useWide();
  const now = useMinute();
  const names = useNames();
  const { prefs: { layout, order, rows, show, collapsed }, change: changeDisplay } = display;
  const by = layout === "board" && isWide ? rows : "none";
  const hasRows = by !== "none";
  const spot = useSpot();
  const [opened, setOpened] = useState<string[]>(spot.start?.opened ?? []); // Hidden columns that are shown for now, the last one opened last.
  const { columns, shared } = board;
  const isNone = left !== null && left.isAll && !left.many;
  const ordered = shared && order === "shared";
  const hasOrder = (columnId: string) => ordered && !closed[columnId];

  const { run, go, endNow } = useKeyRun(({ id, columnId, at }) => {
    onBusy(false);
    const card = cards.find((one) => one.id === id);
    const list = lists.find(({ column }) => column.id === columnId);
    if (card && list) act(card, to(columnId, at), moved(card, list, list.cards.indexOf(card)));
  });
  const cards = useMemo(() => {
    const column = run && columns.find(({ id }) => id === run.columnId);
    return column ? withPending(board.cards, [{ key: 0, ids: [run.id], at: run.at, change: { columnId: column.id, status: column.status, updatedAt: Date.now() } }]) : board.cards;
  }, [board, run]);
  const lists = useMemo(
    () => inColumns(columns, cards.filter((card) => card.id === run?.id || passes(card))).map(({ column, items }) => ({ column, cards: sortCards(items, closed[column.id] ? "updated" : order) })),
    [cards, passes, order],
  );
  const all = useMemo(() => new Map(inColumns(columns, cards).map(({ column, items }) => [column.id, items.map(({ id }) => id)])), [cards]);

  /** Saves a change of one ticket. Focus goes with it, also back when it can't stay where it went. */
  const act = (card: Ticket, what: Omit<Change, "ids">, says: string) => void change({ ids: [card.id], ...what }, { says, back: () => follow(card.id) });
  const to = (columnId: string, at?: Change["at"]) => (shared ? { columnId, ...(at && { at }) } : { status: columns.find(({ id }) => id === columnId)!.status });
  /** The column, and the place in it. With rows on that isn't the place that the person sees. */
  const where = (card: Ticket, list: List, index: number | null) => whereWords(list, hasOrder(list.column.id) && !hasRows ? index : null, new Set([card.id]), left !== null);
  const moved = (card: Ticket, list: List, index: number | null) => movedWords(nameOf(card), where(card, list, index));

  const hidden = lists.filter(({ column }) => column.hidden);
  const shown = useMemo(
    () => [...lists.filter(({ column }) => !column.hidden), ...opened.flatMap((id) => lists.find(({ column }) => column.hidden && column.id === id) ?? [])],
    [lists, opened],
  );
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
    onLift: (id) => {
      endNow();
      onBusy(true);
      setHeard(`Picked up ${nameOf(cards.find((card) => card.id === id)!)}.`);
    },
    accepts: (id, target) => (dropped(id, target) ? target : null),
    onEnd: (id, target) => {
      onBusy(false);
      const card = cards.find((one) => one.id === id);
      const what = target && dropped(id, target);
      setHeard(card && !what ? `Put ${nameOf(card)} back.` : ""); // The message says where it landed.
      if (!card || !what) return;
      const list = lists.find(({ column }) => column.id === target.columnId)!;
      const row = target.row !== undefined && target.row !== rowKey(card, by) ? { by, key: target.row, names } : undefined;
      act(card, what, movedWords(nameOf(card), row && columnOn(card, columns) === list.column ? null : where(card, list, target.index), row));
    },
  });
  function dropped(id: string, target: Target) {
    const card = cards.find((one) => one.id === id);
    const list = listAt(target);
    return card && list && dropChange(card, target, { columns, cell: list.cards, by, names, shared });
  }
  useEffect(() => {
    const list = over && listAt(over);
    if (lifted && list) setHeard(`${whereWords(list, over.index, new Set([lifted]), left !== null)}.`);
  }, [over]);

  const isCollapsed = (key: string | null) => collapsed.includes(rowId(by, key));
  const idsOf = (some: List[]) => some.map((list) => list.cards.map(({ id }) => id));
  // By row, and the cards that are below each other: in a column, through all its rows, or in the whole list.
  const grid = hasRows ? bands.filter(({ key }) => !isCollapsed(key)).map((row) => idsOf(row.lists)) : [idsOf(shown)];
  const stacks = layout === "list" ? [grid[0].flat()] : shown.map((_, column) => grid.flatMap((cells) => cells[column]));
  const { stop, follow, goTo, onFocus } = useCardFocus({
    root,
    columns: stacks,
    standsFor: (id) => {
      const card = cards.find((one) => one.id === id);
      const its = card && columnOn(card, columns);
      if (!its) return null;
      const isShown = shown.some(({ column }) => column === its);
      return isShown ? `[data-row-name="${CSS.escape(rowId(by, rowKey(card, by)))}"]` : `button[data-drop="${CSS.escape(its.id)}"]`;
    },
    isMoving: run !== null,
  });

  const { ticket, isNew, open, close } = beside;
  const openCard = useOpenCard({ root, cards, ticket, stop, follow });
  useKeptSpot(root, spot, opened);

  const toggled = useRef<(id: string) => void>(null!);
  toggled.current = (id) => changeDisplay({ collapsed: collapsed.includes(id) ? collapsed.filter((one) => one !== id) : [...collapsed, id] });
  const toggleRow = useCallback((id: string) => toggled.current(id), []);

  const { menu, onMenu, closeMenu, onContextMenu, listsKeys, closeKeys } = useCardActions({
    root,
    columns,
    cards,
    listsAround: (card) => bands.find(({ key }) => key === rowKey(card, by))?.lists ?? shown,
    nextTo: (id: string, action: Action) => nextFocus(stacks, id, action, grid),
    whole: all,
    hasOrder,
    isDragging: lifted !== null,
    onBusy,
    closeTicket: ticket === null ? null : close,
    go,
    endNow,
    follow,
    goTo,
  });
  const columnMenu = useColumnMenu({ root, columns, teamId, onAdd, onBusy, setOpened });

  // Each step of a card that is moved by key.
  useEffect(() => {
    const card = run && cards.find(({ id }) => id === run.id);
    const list = card && listAt({ columnId: run.columnId, index: null, ...(hasRows && { row: rowKey(card, by) }) });
    if (list) setHeard(`${whereWords(list, hasOrder(run.columnId) ? list.cards.findIndex(({ id }) => id === run.id) : null, new Set([run.id]), left !== null)}.`);
    else if (!lifted) setHeard("");
  }, [run]);

  const openedBefore = useRef(opened);
  useEffect(() => {
    const id = newlyOpened(openedBefore.current, opened);
    openedBefore.current = opened;
    if (id) root.current?.querySelector(`[data-column="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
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
  const faces = useMemo<Faces>(() => ({ show, now, personOf, repoNames: names.repos, onOpen: open, onMenu }), [show, now, personOf, names, open, onMenu]);
  const marks = { lifted, stop, menu: menu?.id ?? null, openId: openCard.id };
  const ListOrColumn = layout === "list" ? ListColumn : Column;
  const isBeside = isWide && layout === "board"; // Where the hidden columns are. Otherwise they are below.
  const strip = !!hidden.length && (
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
    <div className="flex min-h-[75dvh] flex-[1_1_0] gap-4 md:min-h-[26rem]">
      <div ref={root} onContextMenu={onContextMenu} onFocus={onFocus} className="relative flex min-w-0 flex-1 flex-col gap-3">
        <p role="status" className="sr-only">{heard}</p>
        <div
          key={layout + by} // Another view starts at the top.
          data-scroller=""
          data-scrolls={layout === "list" || hasRows ? "" : undefined}
          role="region"
          aria-label="Board"
          tabIndex={stop ? -1 : 0}
          className={`-ml-5 min-h-0 flex-[1_1_0] overscroll-x-contain pb-2 pl-5 ${quietBar} focus-visible:-outline-offset-2 lg:-ml-9 lg:pl-9 ${ticket === null ? "-mr-5 pr-5 lg:-mr-9 lg:pr-9" : ""} ${layout === "list" ? "flex scroll-pt-14 flex-col overflow-x-hidden overflow-y-auto" : hasRows ? "flex scroll-pt-14 items-start gap-3 overflow-auto" : "flex gap-3 overflow-x-auto"}`}
        >
          {!shown.length && <p className="flex-1 self-start rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">Every column is hidden</p>}
          {hasRows && !!shown.length && (
            <BoardRows
              lists={shown}
              rows={bands}
              by={by}
              collapsed={collapsed}
              onToggle={toggleRow}
              closed={closed}
              manyIn={manyIn}
              ordered={ordered}
              over={over}
              marks={marks}
              faces={faces}
              heads={columnMenu.heads}
              stateOf={columnMenu.stateOf}
              showMore={askMore}
              start={spot.start}
            />
          )}
          {!hasRows && shown.map(({ column, cards: list }) => (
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
              drawn={spot.start?.columns[column.id]?.[1]}
              faces={faces}
              heads={columnMenu.heads}
              state={columnMenu.stateOf(column.id)}
              showMore={askMore}
              {...marksIn(list, marks)}
            />
          ))}
          {isBeside && strip}
        </div>
        {isNone && <div className="pointer-events-none absolute inset-x-0 top-24 flex justify-center px-4 *:pointer-events-auto"><NothingMatches onClear={onClear} /></div>}
        {!isBeside && strip}
        {menu && (
          <CardMenu
            key={`${menu.id} ${menu.start}`}
            card={menu.card}
            name={nameOf(menu.card)}
            person={personOf(menu.card)}
            columns={columns.filter((column) => !column.off || column === menu.column)}
            column={menu.column}
            start={menu.start}
            at={menu.at}
            onColumn={(column) => act(menu.card, to(column.id), moved(menu.card, lists.find((list) => list.column === column)!, 0))}
            onAssignee={(assigneeId, name) => act(menu.card, { assigneeId }, name ? `Assigned ${nameOf(menu.card)} to ${name}.` : `Unassigned ${nameOf(menu.card)}.`)}
            onPriority={(priority) => act(menu.card, { priority }, `Set the priority of ${nameOf(menu.card)} to ${priority}.`)}
            onOpen={() => open(menu.card)}
            onClose={closeMenu}
          />
        )}
        {columnMenu.opened}
        {listsKeys && <KeyList onClose={closeKeys} />}
      </div>
      {ticket !== null && <TicketPanel key={ticket} ticket={ticket} isNew={isNew} number={openCard.number} isChanging={openCard.id !== null && isChanging(openCard.id)} onItem={openCard.onItem} open={open} close={close} />}
    </div>
  );
});
