// The cards below each other in a column, in a cell of a row, or under a heading of the list. Only those near the screen are
// drawn when there are many.
import { startTransition, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Button, dimmed } from "../../components/ui/Button";
import { ErrorNote } from "../../components/ui/feedback";
import { useAction } from "../api";
import type { Card as Ticket } from "../types";
import type { CardProps } from "./Card";
import type { ClosedCount } from "./closed";
import { AT_ONCE, mostAfter } from "./drawn";
import type { Shown } from "./prefs";

/** How many cards are added at a time when the end is near. */
const MORE = 6;

/**
 * The cards that something is going on with, by id: those that are dragged, the one that Tab goes to, the one with the open
 * menu, the one whose ticket is open, and those that are selected. Several ids are one text, which is the same whenever they are.
 */
export type Marks = { lifted: string; stop: string | null; menu: string | null; openId: string | null; selected: string };

/** Ids as one text, and back. */
export const idText = (ids: string[]) => ids.join(" ");
const idsIn = (text: string) => new Set(text ? text.split(" ") : []);

/** The ids of these cards that something is going on with, so that what has none of them isn't drawn again when they change. */
export function marksIn(cards: Ticket[], marks: Marks): Marks {
  const here = (id: string | null) => (id !== null && cards.some((card) => card.id === id) ? id : null);
  const those = (text: string) => {
    const ids = idsIn(text);
    return ids.size ? idText(cards.flatMap(({ id }) => (ids.has(id) ? [id] : []))) : "";
  };
  return { lifted: those(marks.lifted), stop: here(marks.stop), menu: here(marks.menu), openId: here(marks.openId), selected: those(marks.selected) };
}

/** What all cards of a board need. The same object until something in it changes. */
export type Faces = Pick<CardProps, "onCard" | "onBox" | "onMenu"> & {
  show: Shown[];
  now: number;
  personOf: (card: Ticket) => string | undefined;
  repoNames: Map<string, string>;
};

type Props = Marks & {
  /** What its place is kept by. */
  id: string;
  /** For a screen reader, where no heading is right above it. */
  label?: string;
  cards: Ticket[];
  /** Where the dragged card would land: before the card with this index. */
  over: number | null;
  faces: Faces;
  Look: ComponentType<CardProps>;
  /** How many cards to draw to begin with, on a board that was come back to. */
  drawn?: number;
  /** It scrolls by itself. */
  scrolls?: boolean;
  className?: string;
  /** Without room between the cards. */
  isDense?: boolean;
  /** What is there without any card. */
  none?: ReactNode;
  /** What comes after the last card. */
  more?: ReactNode;
};

export function Stack({ id, label, cards, over, lifted, stop, menu, openId, selected, faces, Look, drawn: atFirst = AT_ONCE, scrolls, className = "", isDense, none, more }: Props) {
  const [limit, setLimit] = useState(Math.max(atFirst, AT_ONCE));
  // When many leave at once, as many others would be drawn in their place. Those too are added as the end comes near.
  const [was, setWas] = useState({ cards, most: Infinity });
  if (was.cards !== cards) setWas({ cards, most: mostAfter(was.cards, cards, limit, was.most) });
  const many = Math.min(limit, was.most);
  const draw = (many: number) => {
    setLimit((limit) => Math.max(limit, many));
    setWas((was) => ({ ...was, most: Math.max(was.most, many) }));
  };
  // Focus can only go to a card that is drawn.
  const stopAt = stop ? cards.findIndex((card) => card.id === stop) : -1;
  if (stopAt >= many) draw(stopAt + MORE);
  const end = useRef<HTMLLIElement>(null);
  const isCut = cards.length > many;
  useMoreAtEnd(end, isCut, many, () => draw(many + MORE));
  const drawn = cards.slice(0, many);
  const { show, now, personOf, repoNames, onCard, onBox, onMenu } = faces;
  const [areLifted, areSelected] = [idsIn(lifted), idsIn(selected)];
  const [above, below] = isDense ? ["-top-[2px]", "-bottom-[2px]"] : ["-top-[5.5px]", "-bottom-[5.5px]"];
  return (
    <ul data-list={id} data-scrolls={scrolls ? "" : undefined} aria-label={label} tabIndex={-1} className={className}>
      {!cards.length && (none || over === 0) && (
        <li className="relative px-1.5 text-[13px] text-faint">
          {over === 0 && <DropLine className="inset-x-0 top-0" />}
          {none}
        </li>
      )}
      {drawn.map((card, index) => (
        <li key={card.id} className="relative">
          {over === index && <DropLine className={`inset-x-0 ${above}`} />}
          <Look
            card={card}
            person={show.includes("person") ? personOf(card) : undefined}
            repo={show.includes("repo") && card.repoId ? repoNames.get(card.repoId) : undefined}
            show={show}
            now={card.state?.kind === "agent" ? now : 0}
            lifted={areLifted.has(card.id)}
            isSelected={areSelected.has(card.id)}
            isStop={card.id === stop}
            isMenuOpen={card.id === menu}
            isOpen={card.id === openId}
            onCard={onCard}
            onBox={onBox}
            onMenu={onMenu}
          />
          {over === index + 1 && index === drawn.length - 1 && <DropLine className={`inset-x-0 ${below}`} />}
        </li>
      ))}
      {isCut ? <li ref={end} aria-hidden className="h-px shrink-0" /> : more && <li>{more}</li>}
    </ul>
  );
}

/** Draws more before the end comes into view. `drawn` changes with each time that it did. */
export function useMoreAtEnd(end: { current: HTMLElement | null }, isCut: boolean, drawn: number, drawMore: () => void) {
  useEffect(() => {
    if (!isCut) return;
    const scroller = end.current!.closest<HTMLElement>("[data-scrolls]"); // Without one, the page scrolls.
    const watch = new IntersectionObserver((seen) => seen.some((one) => one.isIntersecting) && drawAround(scroller, drawMore), { root: scroller, rootMargin: "600px" });
    watch.observe(end.current!);
    return () => watch.disconnect();
  }, [isCut, drawn]);
}

/** In a cell with more cards, the rows below it go down. The card that has focus stays where it is on the screen. */
function drawAround(scroller: HTMLElement | null, drawMore: () => void) {
  if (!scroller) return startTransition(drawMore);
  const held = scroller.matches("[data-scroller]") && scroller.contains(document.activeElement) ? document.activeElement!.closest("li") : null;
  const before = held?.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  if (!held || !before || before.bottom < view.top || before.top > view.bottom) return startTransition(drawMore);
  scroller.style.overflowAnchor = "none"; // The browser would hold another one.
  flushSync(drawMore);
  scroller.scrollTop += held.getBoundingClientRect().top - before.top;
  requestAnimationFrame(() => (scroller.style.overflowAnchor = ""));
}

/** Over the card that is dragged, which would hide it. */
const DropLine = ({ className }: { className: string }) => <span aria-hidden className={`pointer-events-none absolute z-60 h-[3px] rounded-full bg-handoff ${className}`} />;

/** Whether a closed column can have tickets that aren't here. */
export const hasOthers = (count: ClosedCount | undefined) => count !== undefined && (count.all === null || count.all > count.loaded);

/** The end of a closed column: gets the next tickets, or says that a filter is still looking. Null when there is nothing to say. */
export function moreOf(count: ClosedCount | undefined, columnId: string, showMore: (columnId: string) => Promise<unknown>): ReactNode {
  if (count?.isLooking) return <p className="px-1.5 py-1 text-[13px] text-faint">Looking in all of them…</p>;
  return hasOthers(count) && !count?.isUnanswered ? <ShowMore onMore={() => showMore(columnId)} /> : null;
}

function ShowMore({ onMore }: { onMore: () => Promise<unknown> }) {
  const { run, busy, error } = useAction();
  return (
    <div data-more="">
      <Button kind="quiet" aria-disabled={busy} className={`w-full max-md:min-h-11 ${dimmed}`} onClick={() => !busy && void run(onMore)}>{busy ? "Loading…" : "Show 50 more"}</Button>
      <ErrorNote message={error} className="mt-2" />
    </div>
  );
}
