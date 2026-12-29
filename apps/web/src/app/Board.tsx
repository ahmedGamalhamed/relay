// The board of a team or a repo: its columns and cards, moving them, and what is said about that.
import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button, dimmed } from "../components/ui/Button";
import { ErrorNote } from "../components/ui/feedback";
import type { Change } from "../lib/change-request";
import { useAction, useWorkspace } from "./api";
import { Card } from "./board/Card";
import { CardMenu } from "./board/CardMenu";
import { atLeast, type ClosedCount } from "./board/closed";
import { ColumnHead } from "./board/ColumnHead";
import { NothingMatches } from "./board/FilterBar";
import { KeyList } from "./board/KeyList";
import { whereWords } from "./board/moves";
import { neighbours, sortCards, staysPut } from "./board/order";
import { withPending } from "./board/pending";
import { newlyOpened } from "./board/open-ticket";
import { TicketPanel } from "./board/TicketPanel";
import type { useBoard } from "./board/useBoard";
import { useCardActions } from "./board/useCardActions";
import { useCardFocus } from "./board/useCardFocus";
import { useDrag } from "./board/useDrag";
import { useKeyRun } from "./board/useKeyRun";
import { useOpenCard } from "./board/useOpenCard";
import type { OpenTicket } from "./board/useOpenTicket";
import { useKeptSpot, useSpot } from "./board/useSpot";
import { columnOn, inColumns, type BoardColumn } from "./logic";
import { Status } from "./parts";
import type { Card as Ticket } from "./types";

/** Who a ticket is assigned to. Someone who left has no name here any more. */
export function usePerson() {
  const { me } = useWorkspace();
  const names = useMemo(() => new Map(me.members.map(({ user }) => [user?.id, user?.name])), [me.members]);
  return useCallback(({ assigneeId }: Ticket) => (assigneeId ? (names.get(assigneeId) ?? "Unknown") : undefined), [names]);
}

/** Around a page with a board: as high as the screen, less the frame's own space, so that the board fills the rest of it. */
export const fullScreen = "flex min-h-[calc(100dvh-7rem)] flex-col lg:min-h-[calc(100dvh-4rem)]";

const quietBar = "[scrollbar-color:rgb(255_255_255/0.18)_transparent] [scrollbar-width:thin]";

const wide = typeof matchMedia === "undefined" ? null : matchMedia("(min-width: 768px)");
const onWide = (changed: () => void) => {
  wide?.addEventListener("change", changed);
  return () => wide?.removeEventListener("change", changed);
};
const useWide = () => useSyncExternalStore(onWide, () => wide?.matches ?? true);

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
  /** Cards name their repo. */
  repos?: boolean;
  /** While a card is dragged or moved by key, or its menu is open. */
  onBusy: (busy: boolean) => void;
  onAdd: (column: BoardColumn) => void;
  /** The ticket beside it. */
  beside: OpenTicket;
};

const nameOf = ({ number, title }: Ticket) => number ?? title;

/** Fills what is left of the screen, with the open ticket beside the columns. Each column scrolls by itself, and so does the ticket. */
export const Board = memo(function Board({ board, closed, passes, left, onClear, repos, change, showMore, isChanging, onBusy, onAdd, beside }: BoardProps) {
  const { me } = useWorkspace();
  const root = useRef<HTMLDivElement>(null);
  const isWide = useWide();
  const now = useMinute();
  const personOf = usePerson();
  const repoNames = useMemo(() => (repos ? new Map(me.repos.map(({ id, name }) => [id, name])) : null), [repos, me.repos]);
  const spot = useSpot();
  const [opened, setOpened] = useState<string[]>(spot.start?.opened ?? []); // Hidden columns that are shown for now, the last one opened last.
  const { columns, shared } = board;
  const isNone = left !== null && left.isAll && !left.many;
  const hasOrder = (columnId: string) => shared && !closed[columnId];

  const { run, go, endNow } = useKeyRun(({ id, columnId, at }) => {
    onBusy(false);
    const card = cards.find((one) => one.id === id);
    const list = lists.find(({ column }) => column.id === columnId);
    if (card && list) act(card, to(columnId, at), moved(card, list, hasOrder(columnId) ? list.cards.indexOf(card) : null));
  });
  const cards = useMemo(() => {
    const column = run && columns.find(({ id }) => id === run.columnId);
    return column ? withPending(board.cards, [{ key: 0, ids: [run.id], at: run.at, change: { columnId: column.id, status: column.status, updatedAt: Date.now() } }]) : board.cards;
  }, [board, run]);
  const lists = useMemo(
    () => inColumns(columns, cards.filter((card) => card.id === run?.id || passes(card))).map(({ column, items }) => ({ column, cards: sortCards(items, hasOrder(column.id) ? "shared" : "updated") })),
    [cards, passes],
  );
  const all = useMemo(() => new Map(inColumns(columns, cards).map(({ column, items }) => [column.id, items.map(({ id }) => id)])), [cards]);

  /** Saves a change of one ticket. Focus goes with it, also back when it can't stay where it went. */
  const act = (card: Ticket, what: Omit<Change, "ids">, says: string) => void change({ ids: [card.id], ...what }, { says, back: () => follow(card.id) });
  const to = (columnId: string, at?: Change["at"]) => (shared ? { columnId, ...(at && { at }) } : { status: columns.find(({ id }) => id === columnId)!.status });
  const moved = (card: Ticket, list: (typeof lists)[number], index: number | null) => `Moved ${nameOf(card)} to ${whereWords(list, index, new Set([card.id]))}.`;

  // A board that goes in the middle of something never hears that it ended.
  useEffect(() => () => onBusy(false), [onBusy]);
  const [heard, setHeard] = useState(""); // For a screen reader, while a card is on its way.
  const { lifted, over } = useDrag({
    root,
    ordered: shared,
    onLift: (id) => {
      endNow();
      onBusy(true);
      setHeard(`Picked up ${nameOf(cards.find((card) => card.id === id)!)}.`);
    },
    accepts: (id, target) => {
      const card = cards.find((one) => one.id === id);
      const list = lists.find(({ column }) => column.id === target.columnId);
      if (!card || !list) return null; // It went while the card was on its way.
      const stays = target.index === null ? columnOn(card, columns) === list.column : staysPut(list.cards, target.index, new Set([id]));
      return stays ? null : target;
    },
    onEnd: (id, target) => {
      onBusy(false);
      const card = cards.find((one) => one.id === id);
      const list = target && lists.find(({ column }) => column.id === target.columnId);
      setHeard(card && !list ? `Put ${nameOf(card)} back.` : ""); // The message says where it landed.
      if (card && list) act(card, to(target.columnId, target.index === null ? undefined : neighbours(list.cards, target.index, new Set([id]))), moved(card, list, target.index));
    },
  });
  useEffect(() => {
    const list = over && lists.find(({ column }) => column.id === over.columnId);
    if (lifted && list) setHeard(`${whereWords(list, over.index, new Set([lifted]))}.`);
  }, [over]);

  const hidden = lists.filter(({ column }) => column.hidden);
  const shown = [...lists.filter(({ column }) => !column.hidden), ...opened.flatMap((id) => hidden.find(({ column }) => column.id === id) ?? [])];

  const rows = shown.map((list) => list.cards.map(({ id }) => id));
  const { stop, follow, goTo, onFocus } = useCardFocus({ root, rows, columnOf: (id) => cards.find((card) => card.id === id)?.columnId, isMoving: run !== null });

  const { ticket, isNew, open, close } = beside;
  const openCard = useOpenCard({ root, cards, ticket, stop, follow });
  useKeptSpot(root, spot, opened);

  const { menu, onMenu, closeMenu, onContextMenu, listsKeys, closeKeys } = useCardActions({ root, columns, cards, shown, rows, whole: all, hasOrder, isDragging: lifted !== null, onBusy, closeTicket: ticket === null ? null : close, go, endNow, follow, goTo });
  // Each step of a card that is moved by key.
  useEffect(() => {
    const list = run && lists.find(({ column }) => column.id === run.columnId);
    if (list) setHeard(`${whereWords(list, hasOrder(run.columnId) ? list.cards.findIndex(({ id }) => id === run.id) : null, new Set([run.id]))}.`);
    else if (!lifted) setHeard("");
  }, [run]);

  const openedBefore = useRef(opened);
  useEffect(() => {
    const id = newlyOpened(openedBefore.current, opened);
    openedBefore.current = opened;
    if (id) root.current?.querySelector(`section[data-column="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [opened]);

  /** How many tickets a column has, in words, and with a filter how many of them it leaves. */
  const manyIn = (id: string, here: number) => {
    const count = closed[id];
    const many = atLeast(count?.all ?? here, count?.all !== null);
    const whole = atLeast(count?.whole ?? all.get(id)?.length ?? here, count?.whole !== null);
    return many === whole ? many : `${many} of ${whole}`;
  };
  const strip = !!hidden.length && (
    <section aria-label="Hidden columns" className="shrink-0 md:w-44">
      <h2 className="py-2.5 text-[13px] text-faint md:px-2.5">Hidden:</h2>
      <div className="flex flex-wrap gap-1 md:grid">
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
        <div data-scroller="" role="region" aria-label="Board" tabIndex={stop ? -1 : 0} className={`-ml-5 flex min-h-0 flex-[1_1_0] gap-3 overflow-x-auto overscroll-x-contain pb-2 pl-5 ${quietBar} focus-visible:-outline-offset-2 lg:-ml-9 lg:pl-9 ${ticket === null ? "-mr-5 pr-5 lg:-mr-9 lg:pr-9" : ""}`}>
          {!shown.length && <p className="flex-1 self-start rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">Every column is hidden</p>}
          {shown.map(({ column, cards: list }) => (
            <Column
              key={column.id}
              column={column}
              cards={list}
              many={manyIn(column.id, list.length)}
              saysNone={left !== null && !isNone}
              isEmpty={!all.get(column.id)?.length}
              count={closed[column.id]}
              isOrdered={hasOrder(column.id)}
              // The number is all that a column's line depends on, so that only two columns are drawn again when it moves.
              over={over?.columnId === column.id ? (over.index ?? "all") : null}
              lifted={list.some(({ id }) => id === lifted) ? lifted : null}
              stop={list.some(({ id }) => id === stop) ? stop : null}
              menu={list.some(({ id }) => id === menu?.id) ? menu!.id : null}
              onMenu={onMenu}
              openId={list.some(({ id }) => id === openCard.id) ? openCard.id : null}
              onOpen={open}
              drawn={spot.start?.columns[column.id]?.[1]}
              now={now}
              personOf={personOf}
              repoNames={repoNames}
              onAdd={onAdd}
              showMore={showMore}
            />
          ))}
          {isWide && strip}
        </div>
        {isNone && <div className="pointer-events-none absolute inset-x-0 top-24 flex justify-center px-4 *:pointer-events-auto"><NothingMatches onClear={onClear} /></div>}
        {!isWide && strip}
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
            onColumn={(column) => act(menu.card, to(column.id), moved(menu.card, lists.find((list) => list.column === column)!, hasOrder(column.id) ? 0 : null))}
            onAssignee={(assigneeId, name) => act(menu.card, { assigneeId }, name ? `Assigned ${nameOf(menu.card)} to ${name}.` : `Unassigned ${nameOf(menu.card)}.`)}
            onPriority={(priority) => act(menu.card, { priority }, `Set the priority of ${nameOf(menu.card)} to ${priority}.`)}
            onOpen={() => open(menu.card)}
            onClose={closeMenu}
          />
        )}
        {listsKeys && <KeyList onClose={closeKeys} />}
      </div>
      {ticket !== null && <TicketPanel key={ticket} ticket={ticket} isNew={isNew} number={openCard.number} isChanging={openCard.id !== null && isChanging(openCard.id)} onItem={openCard.onItem} open={open} close={close} />}
    </div>
  );
});

/** How many cards a column draws to begin with, and how many it adds at a time when its end is near. */
const AT_ONCE = 15;
const MORE = 6;

type ColumnProps = {
  column: BoardColumn;
  cards: Ticket[];
  many: string;
  /** Says so when a filter leaves none of its cards. The board does that when it leaves none at all. */
  saysNone: boolean;
  /** Without the filters, too. */
  isEmpty: boolean;
  count?: ClosedCount;
  isOrdered: boolean;
  /** Where the dragged card would land: before the card with this index, or in the column as a whole. */
  over: number | "all" | null;
  lifted: string | null;
  /** The card that Tab goes to, and the one whose menu is open, if they are here. */
  stop: string | null;
  menu: string | null;
  onMenu: (id: string, button: HTMLElement) => void;
  /** The card of the ticket that is open beside the board, if it is here. */
  openId: string | null;
  onOpen: OpenTicket["open"];
  /** How many cards to draw to begin with, on a board that was come back to. */
  drawn?: number;
  now: number;
  personOf: (card: Ticket) => string | undefined;
  repoNames: Map<string, string> | null;
  onAdd: (column: BoardColumn) => void;
  showMore: (columnId: string) => Promise<unknown>;
};

const Column = memo(function Column({ column, cards, many, saysNone, isEmpty, count, isOrdered, over, lifted, stop, menu, onMenu, openId, onOpen, drawn: atFirst = AT_ONCE, now, personOf, repoNames, onAdd, showMore }: ColumnProps) {
  const [limit, setLimit] = useState(Math.max(atFirst, AT_ONCE));
  // Focus can only go to a card that is drawn.
  const stopAt = stop ? cards.findIndex(({ id }) => id === stop) : -1;
  if (stopAt >= limit) setLimit(stopAt + MORE);
  const list = useRef<HTMLUListElement>(null);
  const end = useRef<HTMLLIElement>(null);
  const isCut = cards.length > limit;
  // Draws more before the end comes into view.
  useEffect(() => {
    if (!isCut) return;
    const watch = new IntersectionObserver((seen) => seen.some((one) => one.isIntersecting) && startTransition(() => setLimit(limit + MORE)), { root: list.current, rootMargin: "600px" });
    watch.observe(end.current!);
    return () => watch.disconnect();
  }, [isCut, limit]);
  const drawn = cards.slice(0, limit);
  // The button goes when more cards come, or moves down. Whoever pressed it goes on at the first of them.
  const [added, setAdded] = useState<number | null>(null);
  const loadMore = () => showMore(column.id).then(() => {
    setLimit((now) => Math.max(now, cards.length + MORE));
    setAdded(cards.length);
  });
  useEffect(() => {
    if (added === null) return;
    setAdded(null);
    const active = document.activeElement;
    if (active === document.body || active?.closest("[data-more]")) list.current?.querySelectorAll<HTMLElement>("[data-card]")[added]?.focus({ preventScroll: true });
  }, [added]);
  return (
    <section
      aria-label={`${column.name}, ${many} ${many === "1" ? "ticket" : "tickets"}`}
      data-column={column.id}
      data-drop={column.off ? undefined : column.id}
      data-unordered={isOrdered ? undefined : ""}
      className={`flex w-[82vw] max-w-[300px] min-w-0 shrink-0 flex-col rounded-xl border bg-surface md:w-[272px] md:max-w-[380px] md:grow ${over === "all" ? "border-handoff" : "border-line"}`}
    >
      <ColumnHead column={column} many={many} onAdd={onAdd} />
      <ul ref={list} data-list="" tabIndex={-1} className={`flex min-h-0 flex-[1_1_0] flex-col gap-2 overflow-x-hidden overflow-y-auto px-2 pt-1.5 pb-3 ${quietBar}`}>
        {!cards.length && !count?.isLooking && (
          <li className="relative px-1.5 text-[13px] text-faint">
            {over === 0 && <DropLine className="inset-x-0 top-0" />}
            {saysNone && !isEmpty && count?.all !== null && "Nothing matches"}
          </li>
        )}
        {drawn.map((card, index) => (
          <li key={card.id} className="relative">
            {over === index && <DropLine className="inset-x-0 -top-[5.5px]" />}
            <Card card={card} person={personOf(card)} repo={card.repoId ? repoNames?.get(card.repoId) : undefined} now={card.state?.kind === "agent" ? now : 0} lifted={card.id === lifted} isStop={card.id === stop} isMenuOpen={card.id === menu} isOpen={card.id === openId} onOpen={onOpen} onMenu={onMenu} />
            {over === index + 1 && index === drawn.length - 1 && <DropLine className="inset-x-0 -bottom-[5.5px]" />}
          </li>
        ))}
        {isCut && <li ref={end} aria-hidden className="h-px shrink-0" />}
        {!isCut && count?.isLooking && <li className="px-1.5 py-1 text-[13px] text-faint">Looking in all of them…</li>}
        {!isCut && count && !count.isLooking && (count.all === null || count.all > count.loaded) && <li data-more=""><ShowMore onMore={loadMore} isSearch={count.all === null && saysNone} /></li>}
      </ul>
    </section>
  );
});

/** Over the card that is dragged, which would hide it. */
const DropLine = ({ className }: { className: string }) => <span aria-hidden className={`pointer-events-none absolute z-60 h-[3px] rounded-full bg-handoff ${className}`} />;

/** Gets the next closed tickets. `isSearch`: what a filter finds among them, after that didn't load by itself. */
export function ShowMore({ onMore, isSearch }: { onMore: () => Promise<unknown>; isSearch?: boolean }) {
  const { run, busy, error } = useAction();
  return (
    <>
      <Button kind="quiet" aria-disabled={busy} className={`w-full max-md:min-h-11 ${dimmed}`} onClick={() => !busy && void run(onMore)}>{busy ? "Loading…" : isSearch ? "Look in all of them" : "Show 50 more"}</Button>
      <ErrorNote message={error} className="mt-2" />
    </>
  );
}
