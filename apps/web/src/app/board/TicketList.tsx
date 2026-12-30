// The board as a list: a heading for each column, with one line for each of its tickets.
import { memo } from "react";
import { Avatar, PriorityMark, StateLine, TicketShell, TypeIcon, type CardProps } from "./Card";
import { withCount, type ColumnProps } from "./Column";
import { ColumnHead } from "./ColumnHead";
import { QuickAdd } from "./QuickAdd";
import { moreOf, Stack } from "./Stack";

export const ListColumn = memo(function ListColumn({ column, cards, many, saysNone, count, isOrdered, over, faces, heads, adds, isAlone: _, state, showMore, ...marks }: ColumnProps) {
  const more = moreOf(count, column.id, showMore);
  const hasLines = cards.length > 0 || saysNone || more !== null;
  return (
    <section aria-label={withCount(column.name, many)} data-column={column.id} data-drop={column.off ? undefined : column.id} data-unordered={isOrdered ? undefined : ""} className="pb-4">
      <div data-head="" className="sticky top-0 z-20 bg-bg"><ColumnHead column={column} many={many} heads={heads} state={state} /></div>
      <QuickAdd columnId={column.id} adds={adds} cards={cards} className="max-w-xl pb-2" />
      <Stack
        {...marks}
        id={column.id}
        cards={cards}
        over={over === "all" ? null : over}
        faces={faces}
        Look={Line}
        isDense
        none={saysNone && <span className="block px-2 py-2.5">Nothing matches</span>}
        more={more && <div className="p-1.5">{more}</div>}
        className={`divide-y divide-line rounded-xl border [&>li:first-child_a]:rounded-t-[11px] [&>li:last-child_a]:rounded-b-[11px] ${over === "all" ? "border-handoff" : hasLines ? "border-line" : "border-transparent"} ${hasLines ? "bg-surface" : "min-h-2"}`}
      />
    </section>
  );
});

/**
 * One ticket. With room, everything is on one line and below the same thing of other tickets. In a narrow list the title comes
 * first, and its number and state are below it.
 */
const Line = memo(function Line(props: CardProps) {
  const { card, person, repo, show, now, isMenuOpen, isOpen, isSelected } = props;
  return (
    <TicketShell
      {...props}
      className={`@container block ${isSelected ? "bg-chosen" : `hover:bg-raised ${isMenuOpen || isOpen ? "bg-raised" : ""}`}`}
      boxClass="top-1"
      menuClass="top-1.5 right-1.5 size-8 max-md:top-0 max-md:right-0 max-md:size-11 any-pointer-coarse:top-0 any-pointer-coarse:right-0 any-pointer-coarse:size-11"
    >
      <span className="flex min-h-11 flex-wrap items-center gap-x-2.5 gap-y-1 py-2.5 pr-12 pl-3.5 text-xs text-faint @2xl:flex-nowrap @2xl:gap-x-3 @2xl:py-1.5">
        {show.includes("type") && <span className="order-1 @2xl:order-2"><TypeIcon type={card.type} /></span>}
        <span className="order-2 line-clamp-2 min-w-0 flex-1 text-sm leading-snug font-medium wrap-anywhere text-fg @2xl:order-3 @2xl:line-clamp-1">{card.title}</span>
        {show.includes("priority") && <span className={`order-3 text-muted @2xl:order-6 @2xl:w-3.5 ${card.priority ? "" : "max-@2xl:hidden"}`}>{card.priority && <PriorityMark priority={card.priority} />}</span>}
        {show.includes("person") && <span className={`order-3 @2xl:order-7 @2xl:w-5 ${person ? "" : "max-@2xl:hidden"}`}>{person && <Avatar name={person} />}</span>}
        <span aria-hidden className="order-4 h-0 basis-full @2xl:hidden" />
        <span className="order-5 shrink-0 whitespace-nowrap @2xl:order-1 @2xl:min-w-16">{card.number}</span>
        {card.state && <span className="order-6 min-w-0 @2xl:order-4 @2xl:max-w-[45%] @2xl:shrink-0"><StateLine state={card.state} now={now} /></span>}
        {show.includes("repo") && <span className={`order-7 min-w-0 truncate @2xl:order-5 @2xl:w-28 @2xl:shrink-0 ${repo ? "" : "max-@2xl:hidden"}`}>{repo}</span>}
      </span>
    </TicketShell>
  );
});
