// The board of a team or a repo: its columns and cards, moving them, and what is asked and said about that.
import { PRIORITIES, WORK_TYPES } from "@relay/shared";
import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { Button, dimmed } from "../components/ui/Button";
import { Select } from "../components/ui/controls";
import Dialog from "../components/ui/Dialog";
import { ErrorNote } from "../components/ui/feedback";
import type { Change } from "../lib/change-request";
import { useAction, useWorkspace } from "./api";
import { Card } from "./board/Card";
import { CardMenu, type Anchor, type MenuPage } from "./board/CardMenu";
import type { Question } from "./board/changes";
import { ColumnHead } from "./board/ColumnHead";
import { KeyList } from "./board/KeyList";
import { boardAction, keysAreTaken, nextFocus } from "./board/keys";
import { askWords, keyMove, whereWords } from "./board/moves";
import { neighbours, sortCards, staysPut } from "./board/order";
import { withPending } from "./board/pending";
import type { ClosedCount, useBoard } from "./board/useBoard";
import { cardAt, useCardFocus } from "./board/useCardFocus";
import { useDrag } from "./board/useDrag";
import { useKeyRun } from "./board/useKeyRun";
import { capitalize, columnOn, inColumns, latestOf, type BoardColumn } from "./logic";
import { Status } from "./parts";
import type { Card as Ticket } from "./types";

export type Filter = { type: string; priority: string; assignee: string };
export const NO_FILTER: Filter = { type: "", priority: "", assignee: "" };

export const passes = (card: Ticket, { type, priority, assignee }: Filter) =>
  (!type || card.type === type) &&
  (!priority || card.priority === priority) &&
  (!assignee || (assignee === "none" ? !card.assigneeId : card.assigneeId === assignee));

export function Filters({ filter, onChange, issuesOnly, children }: { filter: Filter; onChange: (filter: Filter) => void; issuesOnly?: boolean; children: ReactNode }) {
  const { me } = useWorkspace();
  const size = "w-auto! max-md:min-h-11";
  return (
    <div className="mb-5 flex flex-wrap gap-2">
      {!issuesOnly && (
        <Select aria-label="Type" className={size} value={filter.type} onChange={(event) => onChange({ ...filter, type: event.target.value })}>
          <option value="">All types</option>
          {WORK_TYPES.map((type) => <option key={type} value={type}>{capitalize(type)}</option>)}
        </Select>
      )}
      <Select aria-label="Priority" className={size} value={filter.priority} onChange={(event) => onChange({ ...filter, priority: event.target.value })}>
        <option value="">Any priority</option>
        {PRIORITIES.map((priority) => <option key={priority} value={priority}>{capitalize(priority)}</option>)}
      </Select>
      <Select aria-label="Assignee" className={`${size} max-w-[200px]`} value={filter.assignee} onChange={(event) => onChange({ ...filter, assignee: event.target.value })}>
        <option value="">Anyone</option>
        <option value="none">Unassigned</option>
        {me.members.map((member) => member.user && <option key={member.id} value={member.user.id}>{member.user.name}</option>)}
      </Select>
      {children}
    </div>
  );
}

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

type BoardProps = Pick<ReturnType<typeof useBoard>, "closed" | "change" | "showMore" | "question"> & {
  board: NonNullable<ReturnType<typeof useBoard>["board"]>;
  filter: Filter;
  /** Cards name their repo. */
  repos?: boolean;
  /** While a card is dragged or moved by key, or its menu is open. */
  onBusy: (busy: boolean) => void;
  onAdd: (column: BoardColumn) => void;
};

const nameOf = ({ number, title }: Ticket) => number ?? title;

/** Fills what is left of the screen. Each column scrolls by itself. */
export function Board({ board, closed, filter, repos, change, showMore, question, onBusy, onAdd }: BoardProps) {
  const { me } = useWorkspace();
  const root = useRef<HTMLDivElement>(null);
  const isWide = useWide();
  const now = useMinute();
  const personOf = usePerson();
  const repoNames = useMemo(() => (repos ? new Map(me.repos.map(({ id, name }) => [id, name])) : null), [repos, me.repos]);
  const [opened, setOpened] = useState<string[]>([]); // Hidden columns that are shown for now, the last one opened last.
  const { columns, shared } = board;
  const isFiltered = Object.values(filter).some(Boolean);
  const hasOrder = (columnId: string) => shared && !closed[columnId];

  const { run, go, end: endRun } = useKeyRun(({ id, columnId, at }) => {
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
    () => inColumns(columns, cards.filter((card) => passes(card, filter))).map(({ column, items }) => ({ column, cards: sortCards(items, hasOrder(column.id) ? "shared" : "updated") })),
    [cards, filter],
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
      endRun();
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

  const [menu, setMenu] = useState<{ id: string; start: MenuPage; at: Anchor } | null>(null);
  const openMenu = useCallback((id: string, start: MenuPage, at: Anchor) => {
    endRun();
    onBusy(true);
    setMenu({ id, start, at });
  }, [onBusy]);
  const closeMenu = () => {
    onBusy(false);
    setMenu(null);
    if (menu) follow(menu.id);
  };
  const onMenu = useCallback((id: string, button: HTMLElement) => openMenu(id, "all", button.getBoundingClientRect()), [openMenu]);
  const menuCard = menu && cards.find(({ id }) => id === menu.id);
  const menuColumn = menuCard && columnOn(menuCard, columns);
  useEffect(() => {
    if (menu && !menuColumn) closeMenu(); // The ticket left the board.
  });
  function onContextMenu(event: MouseEvent) {
    const target = event.target as Element;
    const id = cardAt(target);
    if (!id || event.defaultPrevented) return;
    event.preventDefault();
    if ((event.nativeEvent as PointerEvent).pointerType === "touch") return; // Holding a card lifts it.
    // The menu key and Shift with F10 have no place of their own.
    const { left, top, bottom } = target.getBoundingClientRect();
    const isPress = event.button === 2 || event.ctrlKey;
    openMenu(id, "all", isPress ? { left: event.clientX, top: event.clientY, bottom: event.clientY } : { left, top, bottom });
  }

  const [listsKeys, setListsKeys] = useState(false);
  const onKey = useRef<(event: KeyboardEvent) => void>(() => undefined);
  onKey.current = (event) => {
    if (event.defaultPrevented || lifted || menu || keysAreTaken(event.target)) return;
    const action = boardAction(event);
    if (action === "help") {
      event.preventDefault();
      return setListsKeys(true);
    }
    const target = event.target as HTMLElement;
    const id = root.current?.contains(target) && target.dataset?.card;
    const card = id && cards.find((one) => one.id === id);
    if (!action || !card) return;
    if (action === "column" || action === "assignee" || action === "priority") {
      event.preventDefault();
      if (!event.repeat) openMenu(id, action, target.getBoundingClientRect());
    } else if (action.startsWith("move")) {
      event.preventDefault();
      const columnId = columnOn(card, columns)!.id;
      const spot = keyMove(action, id, { shown, whole: all.get(columnId) ?? [], ordered: hasOrder(columnId) });
      if (!spot) return;
      onBusy(true);
      go({ id, ...spot });
    } else if (action === "up" || action === "down" || action === "left" || action === "right") {
      event.preventDefault();
      goTo(nextFocus(rows, id, action));
    }
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
  // Each step of a card that is moved by key.
  useEffect(() => {
    const list = run && lists.find(({ column }) => column.id === run.columnId);
    if (list) setHeard(`${whereWords(list, hasOrder(run.columnId) ? list.cards.findIndex(({ id }) => id === run.id) : null, new Set([run.id]))}.`);
    else if (!lifted) setHeard("");
  }, [run]);

  const last = opened.at(-1);
  useEffect(() => {
    if (last) root.current?.querySelector(`section[data-column="${CSS.escape(last)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [last]);

  /** How many tickets a column has, in words. */
  const manyIn = (id: string, here: number) => {
    const count = closed[id];
    const whole = all.get(id)?.length;
    if (isFiltered) return count || here === whole ? String(here) : `${here} of ${whole}`;
    return count && count.all === null ? `${here}+` : String(count?.all ?? here);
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
    <div
      ref={root}
      onContextMenu={onContextMenu}
      onFocus={onFocus}
      className="flex min-h-[75dvh] flex-[1_1_0] flex-col gap-3 md:min-h-[26rem]"
    >
      <p role="status" className="sr-only">{heard}</p>
      <div data-scroller="" role="region" aria-label="Board" tabIndex={stop ? -1 : 0} className={`-mx-5 flex min-h-0 flex-[1_1_0] gap-3 overflow-x-auto overscroll-x-contain px-5 pb-2 ${quietBar} focus-visible:-outline-offset-2 lg:-mx-9 lg:px-9`}>
        {!shown.length && <p className="flex-1 self-start rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">Every column is hidden</p>}
        {shown.map(({ column, cards: list }) => (
          <Column
            key={column.id}
            column={column}
            cards={list}
            many={manyIn(column.id, list.length)}
            isFiltered={isFiltered}
            isEmpty={!all.get(column.id)?.length}
            count={closed[column.id]}
            isOrdered={hasOrder(column.id)}
            // The number is all that a column's line depends on, so that only two columns are drawn again when it moves.
            over={over?.columnId === column.id ? (over.index ?? "all") : null}
            lifted={list.some(({ id }) => id === lifted) ? lifted : null}
            stop={list.some(({ id }) => id === stop) ? stop : null}
            menu={list.some(({ id }) => id === menu?.id) ? menu!.id : null}
            onMenu={onMenu}
            now={now}
            personOf={personOf}
            repoNames={repoNames}
            onAdd={onAdd}
            showMore={showMore}
          />
        ))}
        {isWide && strip}
      </div>
      {!isWide && strip}
      {menu && menuCard && menuColumn && (
        <CardMenu
          key={`${menu.id} ${menu.start}`}
          card={menuCard}
          name={nameOf(menuCard)}
          person={personOf(menuCard)}
          columns={columns.filter((column) => !column.off || column === menuColumn)}
          column={menuColumn}
          start={menu.start}
          at={menu.at}
          onColumn={(column) => act(menuCard, to(column.id), moved(menuCard, lists.find((list) => list.column === column)!, hasOrder(column.id) ? 0 : null))}
          onAssignee={(assigneeId, name) => act(menuCard, { assigneeId }, name ? `Assigned ${nameOf(menuCard)} to ${name}.` : `Unassigned ${nameOf(menuCard)}.`)}
          onPriority={(priority) => act(menuCard, { priority }, `Set the priority of ${nameOf(menuCard)} to ${priority}.`)}
          onClose={closeMenu}
        />
      )}
      {listsKeys && <KeyList onClose={() => setListsKeys(false)} />}
      {question && <AskFirst key={question.key} question={question} />}
    </div>
  );
}

/** Before proof or a merge is lost. Closing it means no. */
function AskFirst({ question }: { question: Question }) {
  const { title, text, yes } = askWords(question);
  return (
    <Dialog title={title} onClose={() => question.answer(false)}>
      <p className="text-sm text-muted">{text}</p>
      <div data-first className="mt-6 flex justify-end gap-2">
        <Button kind="quiet" onClick={() => question.answer(false)}>Cancel</Button>
        <Button onClick={() => question.answer(true)}>{yes}</Button>
      </div>
    </Dialog>
  );
}

/** How many cards a column draws to begin with, and how many it adds at a time when its end is near. */
const AT_ONCE = 15;
const MORE = 6;

type ColumnProps = {
  column: BoardColumn;
  cards: Ticket[];
  many: string;
  isFiltered: boolean;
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
  now: number;
  personOf: (card: Ticket) => string | undefined;
  repoNames: Map<string, string> | null;
  onAdd: (column: BoardColumn) => void;
  showMore: (columnId: string) => Promise<unknown>;
};

const Column = memo(function Column({ column, cards, many, isFiltered, isEmpty, count, isOrdered, over, lifted, stop, menu, onMenu, now, personOf, repoNames, onAdd, showMore }: ColumnProps) {
  const [limit, setLimit] = useState(AT_ONCE);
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
  const latest = isFiltered && count && count.all !== null && latestOf({ shown: cards.length, loaded: count.loaded, all: count.all });
  return (
    <section
      aria-label={`${column.name}, ${many} ${many === "1" ? "ticket" : "tickets"}`}
      data-column={column.id}
      data-drop={column.off ? undefined : column.id}
      data-unordered={isOrdered ? undefined : ""}
      className={`flex w-[82vw] max-w-[300px] min-w-0 shrink-0 flex-col rounded-xl border bg-surface md:w-[272px] md:max-w-[380px] md:grow ${over === "all" ? "border-handoff" : "border-line"}`}
    >
      <ColumnHead column={column} many={many} onAdd={onAdd} />
      {latest && <p className="px-3.5 pb-1.5 text-xs text-faint">{capitalize(latest)}</p>}
      <ul ref={list} data-list="" tabIndex={-1} className={`flex min-h-0 flex-[1_1_0] flex-col gap-2 overflow-x-hidden overflow-y-auto px-2 pt-1.5 pb-3 ${quietBar}`}>
        {!cards.length && (
          <li className="relative px-1.5 text-[13px] text-faint">
            {over === 0 && <DropLine className="inset-x-0 top-0" />}
            {isFiltered && !isEmpty && "Nothing matches the filters"}
          </li>
        )}
        {drawn.map((card, index) => (
          <li key={card.id} className="relative">
            {over === index && <DropLine className="inset-x-0 -top-[5.5px]" />}
            <Card card={card} person={personOf(card)} repo={card.repoId ? repoNames?.get(card.repoId) : undefined} now={card.state?.kind === "agent" ? now : 0} lifted={card.id === lifted} isStop={card.id === stop} isMenuOpen={card.id === menu} onMenu={onMenu} />
            {over === index + 1 && index === drawn.length - 1 && <DropLine className="inset-x-0 -bottom-[5.5px]" />}
          </li>
        ))}
        {isCut && <li ref={end} aria-hidden className="h-px shrink-0" />}
        {!isCut && count && (count.all === null || count.all > count.loaded) && <li data-more=""><ShowMore onMore={loadMore} /></li>}
      </ul>
    </section>
  );
});

/** Over the card that is dragged, which would hide it. */
const DropLine = ({ className }: { className: string }) => <span aria-hidden className={`pointer-events-none absolute z-60 h-[3px] rounded-full bg-handoff ${className}`} />;

/** Gets the next closed tickets. */
export function ShowMore({ onMore }: { onMore: () => Promise<unknown> }) {
  const { run, busy, error } = useAction();
  return (
    <>
      <Button kind="quiet" aria-disabled={busy} className={`w-full max-md:min-h-11 ${dimmed}`} onClick={() => !busy && void run(onMore)}>{busy ? "Loading…" : "Show 50 more"}</Button>
      <ErrorNote message={error} className="mt-2" />
    </>
  );
}
