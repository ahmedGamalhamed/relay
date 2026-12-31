// A column of the board, which scrolls by itself.
import { memo } from "react";
import type { BoardColumn } from "../logic";
import type { Card as Ticket } from "../types";
import { Card } from "./Card";
import type { ClosedCount } from "./closed";
import { ColumnHead, type Heads, type HeadState } from "./ColumnHead";
import { QuickAdd } from "./QuickAdd";
import { moreOf, Stack, type Faces, type Marks } from "./Stack";
import type { Adds } from "./useAdding";

/** The same for a column's head and its cells, so that they stay below each other. */
export const columnWidth = "w-[272px] max-w-[380px] min-w-0 shrink-0 grow";
export const quietBar = "[scrollbar-color:rgb(255_255_255/0.18)_transparent] [scrollbar-width:thin]";

/** What a screen reader says of a column or a row. */
export const withCount = (name: string, many: string) => `${name}, ${many} ${many === "1" ? "ticket" : "tickets"}`;

/** What a column needs, on the board and in the list. */
export type ColumnProps = Marks & {
  column: BoardColumn;
  cards: Ticket[];
  /** How many tickets it has, in words. */
  many: string;
  /** Says so when a filter leaves none of its cards. */
  saysNone: boolean;
  count?: ClosedCount;
  isOrdered: boolean;
  /** Where the dragged card would land: before the card with this index, or in the column as a whole. */
  over: number | "all" | null;
  /** How many cards to draw to begin with, on a board that was come back to. */
  drawn?: number;
  faces: Faces;
  heads: Heads;
  adds: Adds;
  /** The only one on the screen, below its tab. The page scrolls, and not the column. */
  isAlone?: boolean;
  state: HeadState;
  showMore: (columnId: string) => Promise<unknown>;
};

export const Column = memo(function Column({ column, cards, many, saysNone, count, isOrdered, over, faces, heads, adds, isAlone, state, showMore, ...marks }: ColumnProps) {
  return (
    <section
      aria-label={withCount(column.name, many)}
      data-column={column.id}
      data-drop={column.off ? undefined : column.id}
      data-unordered={isOrdered ? undefined : ""}
      className={`flex flex-col ${isAlone ? "" : `rounded-xl border bg-surface ${columnWidth} ${over === "all" ? "border-handoff" : "border-line"}`}`}
    >
      <ColumnHead column={column} many={many} heads={heads} state={state} hasTab={isAlone} />
      <QuickAdd columnId={column.id} adds={adds} cards={cards} className={isAlone ? "pb-2" : `max-h-[60%] overflow-y-auto px-2 pt-0.5 pb-1 ${quietBar}`} />
      <Stack
        {...marks}
        id={column.id}
        cards={cards}
        over={over === "all" ? null : over}
        faces={faces}
        Look={Card}
        scrolls={!isAlone}
        none={saysNone ? "Nothing matches" : isAlone && many === "0" && "No tickets here"}
        more={moreOf(count, column.id, showMore)}
        className={isAlone ? "flex flex-col gap-2" : `flex min-h-0 flex-[1_1_0] flex-col gap-2 overflow-x-hidden overflow-y-auto px-2 pt-1.5 pb-3 ${quietBar}`}
      />
    </section>
  );
});
