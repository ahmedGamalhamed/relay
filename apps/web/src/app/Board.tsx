// The board of a team or a repo: its columns and cards, moving them, and what is asked and said about that.
import { PRIORITIES, WORK_TYPES } from "@relay/shared";
import { X } from "lucide-react";
import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button, dimmed } from "../components/ui/Button";
import { Select } from "../components/ui/controls";
import Dialog from "../components/ui/Dialog";
import { ErrorNote } from "../components/ui/feedback";
import { useAction, useWorkspace } from "./api";
import { Card } from "./board/Card";
import { ColumnHead } from "./board/ColumnHead";
import type { Target } from "./board/drop";
import { neighbours, sortCards, staysPut } from "./board/order";
import type { ClosedCount, Question, useBoard } from "./board/useBoard";
import { useDrag } from "./board/useDrag";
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

type BoardProps = Pick<ReturnType<typeof useBoard>, "closed" | "change" | "showMore" | "question" | "problem" | "dismiss"> & {
  board: NonNullable<ReturnType<typeof useBoard>["board"]>;
  filter: Filter;
  /** Cards name their repo. */
  repos?: boolean;
  /** While a card is dragged. */
  onBusy: (busy: boolean) => void;
  onAdd: (column: BoardColumn) => void;
};

/** Fills what is left of the screen. Each column scrolls by itself. */
export function Board({ board, closed, filter, repos, change, showMore, question, problem, dismiss, onBusy, onAdd }: BoardProps) {
  const { me } = useWorkspace();
  const root = useRef<HTMLDivElement>(null);
  const isWide = useWide();
  const now = useMinute();
  const personOf = usePerson();
  const repoNames = useMemo(() => (repos ? new Map(me.repos.map(({ id, name }) => [id, name])) : null), [repos, me.repos]);
  const [opened, setOpened] = useState<string[]>([]); // Hidden columns that are shown for now, the last one opened last.
  const { columns, cards, shared } = board;
  const isFiltered = Object.values(filter).some(Boolean);
  const lists = useMemo(
    () => inColumns(columns, cards.filter((card) => passes(card, filter))).map(({ column, items }) => ({ column, cards: sortCards(items, shared && !closed[column.id] ? "shared" : "updated") })),
    [board, filter],
  );
  const all = useMemo(() => new Map(inColumns(columns, cards).map(({ column, items }) => [column.id, items.length])), [board]);

  // A board that goes in the middle of a drag never hears that it ended.
  useEffect(() => () => onBusy(false), [onBusy]);
  const { lifted, over } = useDrag({
    root,
    ordered: shared,
    onLift: () => onBusy(true),
    accepts: (id, target) => {
      const card = cards.find((one) => one.id === id);
      const list = lists.find(({ column }) => column.id === target.columnId);
      if (!card || !list) return null; // It went while the card was on its way.
      const stays = target.index === null ? columnOn(card, columns) === list.column : staysPut(list.cards, target.index, new Set([id]));
      return stays ? null : target;
    },
    onEnd: (id, target) => {
      onBusy(false);
      if (target) void change({ ids: [id], ...to(id, target) }).then((saved) => saved || setBack(id));
    },
  });
  // Focus goes back with a card that couldn't stay where it was dropped, unless the person has moved on.
  const [back, setBack] = useState<string | null>(null);
  useEffect(() => {
    if (!back) return;
    setBack(null);
    const active = document.activeElement;
    if (active === document.body || active?.matches("button[data-drop]")) root.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(back)}"]`)?.focus({ preventScroll: true });
  }, [back]);
  function to(id: string, { columnId, index }: Target) {
    const list = lists.find(({ column }) => column.id === columnId)!;
    if (!shared) return { status: list.column.status };
    return { columnId, ...(index !== null && { at: neighbours(list.cards, index, new Set([id])) }) };
  }

  const hidden = lists.filter(({ column }) => column.hidden);
  const shown = [...lists.filter(({ column }) => !column.hidden), ...opened.flatMap((id) => hidden.find(({ column }) => column.id === id) ?? [])];
  const last = opened.at(-1);
  useEffect(() => {
    if (last) root.current?.querySelector(`section[data-column="${CSS.escape(last)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [last]);

  /** How many tickets a column has, in words. */
  const manyIn = (id: string, here: number) => {
    const count = closed[id];
    if (isFiltered) return count || here === all.get(id) ? String(here) : `${here} of ${all.get(id)}`;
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
    <div ref={root} className="flex min-h-[75dvh] flex-[1_1_0] flex-col gap-3 md:min-h-[26rem]">
      <div data-scroller="" role="region" aria-label="Board" tabIndex={0} className={`-mx-5 flex min-h-0 flex-[1_1_0] gap-3 overflow-x-auto overscroll-x-contain px-5 pb-2 ${quietBar} focus-visible:-outline-offset-2 lg:-mx-9 lg:px-9`}>
        {!shown.length && <p className="flex-1 self-start rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">Every column is hidden</p>}
        {shown.map(({ column, cards: list }) => (
          <Column
            key={column.id}
            column={column}
            cards={list}
            many={manyIn(column.id, list.length)}
            isFiltered={isFiltered}
            isEmpty={!all.get(column.id)}
            count={closed[column.id]}
            isOrdered={shared && !closed[column.id]}
            // The number is all that a column's line depends on, so that only two columns are drawn again when it moves.
            over={over?.columnId === column.id ? (over.index ?? "all") : null}
            lifted={list.some(({ id }) => id === lifted) ? lifted : null}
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
      {question && <AskFirst key={`${question.key} ${question.asks.verified}`} question={question} />}
      {problem && (
        <div className="fixed inset-x-5 bottom-5 z-30 mx-auto flex max-w-[560px] items-start gap-1 rounded-lg bg-surface shadow-lift">
          <ErrorNote message={problem} className="flex-1 pr-11" />
          <button type="button" aria-label="Dismiss" onClick={dismiss} className="absolute top-0 right-0 flex size-11 cursor-pointer items-center justify-center rounded-lg text-muted hover:text-fg"><X aria-hidden className="size-4" /></button>
        </div>
      )}
    </div>
  );
}

/** Before a Verified verdict is lost. Closing it means no. */
function AskFirst({ question: { asks, from, answer } }: { question: Question }) {
  return (
    <Dialog title={`Move ${asks.verified.join(", ")} out of ${from}?`} onClose={() => answer(false)}>
      <p className="text-sm text-muted">Its proof will be cleared.</p>
      <div data-first className="mt-6 flex justify-end gap-2">
        <Button kind="quiet" onClick={() => answer(false)}>Cancel</Button>
        <Button onClick={() => answer(true)}>Move it</Button>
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
  now: number;
  personOf: (card: Ticket) => string | undefined;
  repoNames: Map<string, string> | null;
  onAdd: (column: BoardColumn) => void;
  showMore: (columnId: string) => Promise<unknown>;
};

const Column = memo(function Column({ column, cards, many, isFiltered, isEmpty, count, isOrdered, over, lifted, now, personOf, repoNames, onAdd, showMore }: ColumnProps) {
  const [limit, setLimit] = useState(AT_ONCE);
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
      <ul ref={list} data-list="" className={`flex min-h-0 flex-[1_1_0] flex-col gap-2 overflow-x-hidden overflow-y-auto px-2 pt-1.5 pb-3 ${quietBar}`}>
        {!cards.length && (
          <li className="relative px-1.5 text-[13px] text-faint">
            {over === 0 && <DropLine className="inset-x-0 top-0" />}
            {isFiltered && !isEmpty && "Nothing matches the filters"}
          </li>
        )}
        {drawn.map((card, index) => (
          <li key={card.id} className="relative">
            {over === index && <DropLine className="inset-x-0 -top-[5.5px]" />}
            <Card card={card} person={personOf(card)} repo={card.repoId ? repoNames?.get(card.repoId) : undefined} now={card.state?.kind === "agent" ? now : 0} lifted={card.id === lifted} />
            {over === index + 1 && index === drawn.length - 1 && <DropLine className="inset-x-0 -bottom-[5.5px]" />}
          </li>
        ))}
        {isCut && <li ref={end} aria-hidden className="h-px shrink-0" />}
        {!isCut && count && (count.all === null || count.all > count.loaded) && <li><ShowMore onMore={() => showMore(column.id)} /></li>}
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
