// The board with rows: the columns' heads stay on top, and below them each row has its name and a cell for each column. All
// of it scrolls as one.
import { ChevronDown, Plus } from "lucide-react";
import { memo, useRef, useState, useSyncExternalStore, type FocusEvent, type KeyboardEvent } from "react";
import { takesNew } from "./adding";
import { Card, PriorityMark } from "./Card";
import { atLeast, type ClosedCount } from "./closed";
import { columnWidth, withCount } from "./Column";
import { ColumnHead, type Heads, type HeadState } from "./ColumnHead";
import type { Target } from "./drop";
import type { Names } from "./filters";
import type { List } from "./moves";
import { onNew, openBoxes } from "./new-tickets";
import { QuickAdd } from "./QuickAdd";
import { rowId, takesTickets, type By, type RowOfCells } from "./rows";
import type { Spot } from "./spots";
import { AT_ONCE, hasOthers, marksIn, moreOf, Stack, useMoreAtEnd, type Faces, type Marks } from "./Stack";
import type { Adds } from "./useAdding";

/** How many cards the rows that are drawn first have together, at least, and how many rows are added when the end is near. */
const CARDS_AT_ONCE = 40;
const MORE_ROWS = 3;

type Shared = {
  by: By;
  closed: Record<string, ClosedCount>;
  /** The board has its team's order. Closed columns never do. */
  ordered: boolean;
  faces: Faces;
  adds: Adds;
  /** On a board that was come back to. */
  start: Spot | null;
};

type Props = Shared & {
  /** The columns, whole. */
  lists: List[];
  rows: RowOfCells[];
  names: Names;
  /** By `rowId`. */
  collapsed: string[];
  onToggle: (id: string) => void;
  manyIn: (columnId: string, here: number) => string;
  over: Target | null;
  marks: Marks;
  heads: Heads;
  stateOf: (columnId: string) => HeadState;
  showMore: (columnId: string) => Promise<unknown>;
};

/** How many rows it takes to have enough cards. */
function firstRows(rows: RowOfCells[], isOpen: (row: RowOfCells) => boolean) {
  let cards = 0;
  const last = rows.findIndex((row) => {
    if (isOpen(row)) cards += row.lists.reduce((sum, list) => sum + Math.min(list.cards.length, AT_ONCE), 0);
    return cards >= CARDS_AT_ONCE;
  });
  return last < 0 ? rows.length : last + 1;
}

export function BoardRows({ by, lists, rows, names, collapsed, onToggle, closed, manyIn, ordered, over, marks, faces, adds, heads, stateOf, showMore, start }: Props) {
  const isOpen = (row: RowOfCells) => !collapsed.includes(rowId(by, row.key));
  const [limit, setLimit] = useState(() => Math.max(firstRows(rows, isOpen), start?.rows ?? 0));
  const stopRow = rows.findIndex((row) => row.cards.some(({ id }) => id === marks.stop));
  if (stopRow >= limit) setLimit(stopRow + 1);
  const end = useRef<HTMLDivElement>(null);
  const isCut = rows.length > limit;
  useMoreAtEnd(end, isCut, limit, () => setLimit(limit + MORE_ROWS));
  const drawn = rows.slice(0, limit);

  // Tab goes to one row's name, as it goes to one card: the last that had focus, or else that of the card.
  const [named, setNamed] = useState<string | null>(null);
  const ids = drawn.map((row) => rowId(by, row.key));
  const nameStop = named !== null && ids.includes(named) ? named : (ids[stopRow] ?? ids[0]);
  function onFocus({ target }: FocusEvent) {
    const name = target.closest<HTMLElement>("[data-row-name]")?.dataset.rowName;
    if (name !== undefined) setNamed(name);
    else if (target.closest("[data-card]")) setNamed(null);
  }
  function onKeyDown(event: KeyboardEvent) {
    const name = (event.target as Element).closest<HTMLElement>("[data-row-name]");
    if (!name || (event.key !== "ArrowDown" && event.key !== "ArrowUp") || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const all = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-row-name]"));
    all[all.indexOf(name) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
  }

  // The box for new tickets is in the cell that it was opened in. When that isn't on the page, it is above all rows.
  const open = useSyncExternalStore(onNew, () => openBoxes(adds.page)).split(" ").filter(Boolean);
  const boxOf = (columnId: string) => open.find((box) => box.startsWith(`${columnId}:`))?.slice(columnId.length + 1);
  const openRows = new Set(drawn.filter(isOpen).map(({ key }) => rowId(by, key)));
  const onTop = new Set(lists.flatMap(({ column: { id } }) => (boxOf(id) !== undefined && !openRows.has(boxOf(id)!) ? [id] : [])));

  const isWhole = !lists.some(({ column }) => hasOthers(closed[column.id]));
  const more = lists.map(({ column }) => moreOf(closed[column.id], column.id, showMore));
  return (
    <div onFocus={onFocus} onKeyDown={onKeyDown} className="flex w-max shrink-0 grow flex-col">
      <div className="sticky top-0 z-20 flex gap-3 bg-bg pb-1">
        {lists.map(({ column, cards }) => (
          <div
            key={column.id}
            data-column={column.id}
            data-drop={column.off ? undefined : column.id}
            data-unordered=""
            className={`grid content-center rounded-xl border bg-surface ${columnWidth} ${over?.columnId === column.id && over.row === undefined ? "border-handoff" : "border-line"}`}
          >
            <ColumnHead column={column} many={manyIn(column.id, cards.length)} heads={heads} state={stateOf(column.id)} />
          </div>
        ))}
      </div>
      {onTop.size > 0 && (
        <div className="flex gap-3 pt-1 pb-2">
          {lists.map(({ column, cards }) => <div key={column.id} data-column={column.id} className={columnWidth}>{onTop.has(column.id) && <QuickAdd columnId={column.id} adds={adds} cards={cards} />}</div>)}
        </div>
      )}
      {drawn.map((row, index) => (
        <Band
          key={ids[index]}
          id={ids[index]}
          row={row}
          by={by}
          isWhole={isWhole}
          isOpen={isOpen(row)}
          isStop={ids[index] === nameStop}
          onToggle={onToggle}
          closed={closed}
          ordered={ordered}
          over={over?.row === row.key ? over : null}
          faces={faces}
          adds={adds}
          takesNew={takesTickets(by, row.key, names)}
          boxes={lists.flatMap(({ column: { id } }) => (boxOf(id) === ids[index] ? [id] : [])).join(" ")}
          start={start}
          {...marksIn(row.cards, marks)}
        />
      ))}
      {isCut && <div ref={end} aria-hidden className="h-px shrink-0" />}
      {!isCut && more.some(Boolean) && (
        <div className="flex gap-3 pt-3">
          {lists.map(({ column }, index) => <div key={column.id} className={columnWidth}>{more[index]}</div>)}
        </div>
      )}
    </div>
  );
}

type BandProps = Shared & Marks & {
  id: string;
  row: RowOfCells;
  /** All tickets of the shown columns are here, so that a row's number is no guess. */
  isWhole: boolean;
  isOpen: boolean;
  /** Tab goes to its name. */
  isStop: boolean;
  onToggle: (id: string) => void;
  /** A new ticket can belong to it. */
  takesNew: boolean;
  /** The columns whose box for new tickets is in this row, as one text. */
  boxes: string;
  /** The place in this row where the dragged card would land. */
  over: Target | null;
};

const Band = memo(function Band({ id, row, by, isWhole, isOpen, isStop, onToggle, closed, ordered, over, faces, adds, takesNew: takesRow, boxes, start, ...marks }: BandProps) {
  const firstPlus = takesRow ? row.lists.find(({ column }) => takesNew(column))?.column.id : undefined;
  const many = atLeast(row.cards.length, isWhole);
  return (
    <section aria-label={withCount(row.name, many)} data-band="" className="flex flex-col">
      <h3 className="sticky left-0 w-fit max-w-[min(100%,32rem)]">
        <button
          type="button"
          data-row-name={id}
          aria-expanded={isOpen}
          tabIndex={isStop ? 0 : -1}
          onClick={() => onToggle(id)}
          className="group flex min-h-11 max-w-full cursor-pointer items-center gap-2 rounded-lg pr-2 pl-1 text-left text-sm font-medium focus-visible:-outline-offset-2"
        >
          <ChevronDown aria-hidden className={`size-4 shrink-0 text-faint transition-transform group-hover:text-fg motion-reduce:transition-none ${isOpen ? "" : "-rotate-90"}`} />
          {by === "priority" && row.key && <span aria-hidden className="text-muted"><PriorityMark priority={row.key} /></span>}
          <span className="truncate">{row.name}</span>
          <span className="shrink-0 text-[13px] font-normal text-faint">{many}</span>
        </button>
      </h3>
      <div onKeyDown={onPlusKey} className="flex gap-3">
        {row.lists.map(({ column, cards }) => (
          <Cell
            key={column.id}
            id={`${column.id} ${id}`}
            columnId={column.id}
            label={column.name}
            row={row.key}
            by={by}
            takesDrops={!column.off}
            plus={!takesRow || !takesNew(column) ? null : isStop && column.id === firstPlus ? 0 : -1}
            hasBox={boxes.split(" ").includes(column.id)}
            adds={adds}
            rowName={row.name}
            isOrdered={ordered && !closed[column.id]}
            isOpen={isOpen}
            many={atLeast(cards.length, !hasOthers(closed[column.id]))}
            cards={cards}
            over={over?.columnId === column.id ? (over.index ?? "all") : null}
            faces={faces}
            drawn={start?.columns[`${column.id} ${id}`]?.[1]}
            {...marksIn(cards, marks)}
          />
        ))}
      </div>
    </section>
  );
});

/** Tab goes to the first plus of one row, and the arrows to the others beside it. */
function onPlusKey(event: KeyboardEvent) {
  const plus = (event.target as Element).closest<HTMLElement>("[data-add]");
  if (!plus || (event.key !== "ArrowLeft" && event.key !== "ArrowRight") || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  const all = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-add]"));
  all[all.indexOf(plus) + (event.key === "ArrowRight" ? 1 : -1)]?.focus();
}

type CellProps = Marks & {
  id: string;
  columnId: string;
  label: string;
  row: string | null;
  rowName: string;
  by: By;
  /** The tabindex of its button for a new ticket. Null: it has none. */
  plus: number | null;
  /** The box for new tickets is open here. */
  hasBox: boolean;
  adds: Adds;
  takesDrops: boolean;
  isOrdered: boolean;
  /** Its row is. Otherwise it only says how many tickets it has, and takes drops. */
  isOpen: boolean;
  many: string;
  cards: List["cards"];
  over: number | "all" | null;
  faces: Faces;
  drawn?: number;
};

const Cell = memo(function Cell({ id, columnId, label, row, rowName, by, plus, hasBox, adds, takesDrops, isOrdered, isOpen, many, cards, over, faces, drawn, ...marks }: CellProps) {
  return (
    <div
      data-drop={takesDrops ? columnId : undefined}
      data-row={row ?? ""}
      data-unordered={isOrdered && isOpen ? undefined : ""}
      // A closed one is lower than the card that is dragged over it, which would hide it.
      className={`group/cell relative flex flex-col rounded-xl border ${columnWidth} ${over !== "all" ? "border-line/60 bg-surface/60" : isOpen ? "border-handoff bg-surface" : "z-60 border-handoff bg-raised"}`}
    >
      {isOpen && hasBox && <QuickAdd columnId={columnId} adds={adds} cards={cards} isInRow className="px-2 pt-2" />}
      {isOpen ? (
        <>
          <Stack {...marks} id={id} label={label} cards={cards} over={over === "all" ? null : over} faces={faces} Look={Card} drawn={drawn} className={`flex flex-1 flex-col gap-2 px-2 pt-2 ${plus === null ? "min-h-14 pb-2" : "min-h-6 pb-0.5"}`} />
          {/* Its icon is only without a colour until the pointer is here, as on a card. */}
          {plus !== null && (
            <button type="button" data-add="" tabIndex={plus} aria-label={`Add a ticket to ${label}, ${rowName}`} title={`Add a ticket to ${label}, ${rowName}`} onClick={() => adds.open(columnId, { by, key: row })} className="flex h-8 cursor-pointer items-center justify-center rounded-lg text-transparent transition-colors group-hover/cell:text-faint hover:text-fg! focus-visible:text-fg focus-visible:-outline-offset-2 any-pointer-coarse:h-11 any-pointer-coarse:text-faint">
              <Plus aria-hidden className="size-4 overflow-visible" />
            </button>
          )}
        </>
      ) : <p className="px-3.5 py-1.5 text-[13px] text-faint"><span className="sr-only">{label}: </span>{many}</p>}
    </div>
  );
});
