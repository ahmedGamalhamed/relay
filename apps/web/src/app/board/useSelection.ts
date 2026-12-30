// The selected cards of a board, and what a press on a card does while there are any.
import { useCallback, useRef, useState, type MouseEvent, type RefObject } from "react";
import type { Card } from "../types";
import { clickSelects, keepShown, MOST, NO_SELECTION, putBack, selectTo, toggle, without } from "./selection";
import { onTicketClick, type OpenTicket } from "./useOpenTicket";

type Options = {
  root: RefObject<HTMLElement | null>;
  /** The ids of the cards that are below each other on screen. A range goes through one of them. */
  stacks: string[][];
  /** The board is held as it is, so a card that comes back to its place isn't on screen yet. */
  isHeld: boolean;
  /** Ends a move by key, with the cards that were selected when it began. */
  endNow: () => void;
  open: OpenTicket["open"];
};

export function useSelection({ root, stacks, isHeld, endNow, open }: Options) {
  const [kept, setKept] = useState(NO_SELECTION);
  const onScreen = kept.ids.size ? stacks.flat() : [];
  const selection = kept.ids.size ? keepShown(kept, new Set(onScreen)) : kept;
  if (selection !== kept && !isHeld) setKept(selection); // A card that comes back later isn't selected again.
  const ids = onScreen.filter((id) => selection.ids.has(id));

  const pointer = useRef("mouse"); // What the last press on the board was made with. Not every browser says so of a click.
  const below = useRef(stacks);
  below.current = stacks;
  function select(id: string, isRange: boolean) {
    endNow(); // That can change what is selected and where the cards are.
    setKept((now) => (isRange ? selectTo(now, id, below.current.find((stack) => stack.includes(id)) ?? []) : toggle(now, id)));
  }
  const press = useRef<{ card: (event: MouseEvent, card: Card) => void; box: (event: MouseEvent, id: string) => void }>(null!);
  /** The keys that work on a card should work on this one next. */
  const focus = (id: string) => root.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  press.current = {
    card(event, card) {
      // A key press counts as a click too, and has no detail.
      const isTap = event.detail > 0 && pointer.current !== "mouse";
      if (!clickSelects(event) && !(isTap && ids.length)) return onTicketClick(event, card, open);
      event.preventDefault();
      select(card.id, event.shiftKey);
      focus(card.id);
    },
    box(event, id) {
      select(id, event.shiftKey);
      focus(id);
    },
  };

  return {
    /** The selected cards, in the order on screen: from the top down, column by column. */
    ids,
    isFull: ids.length >= MOST,
    /** One more or one less, or everything from the last one to this one. */
    select,
    clear: () => setKept(NO_SELECTION),
    /** While they are being changed. */
    leaveOut: (some: string[]) => setKept((now) => without(now, some)),
    /** Selects them again after that, unless the person has selected others than `was`. */
    putBack: (some: string[], was: Set<string>) => setKept((now) => putBack(now, some, was)),
    onPointerDown: useCallback((event: { pointerType: string }) => {
      pointer.current = event.pointerType;
    }, []),
    /** A click on a card, and on its box. Always the same functions, so that no card is drawn again for them. */
    onCard: useCallback((event: MouseEvent, card: Card) => press.current.card(event, card), []),
    onBox: useCallback((event: MouseEvent, id: string) => press.current.box(event, id), []),
  };
}
