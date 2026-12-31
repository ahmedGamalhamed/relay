// Which card the ticket beside the board belongs to. The card stays where it is when the board gets narrower or wider, and
// gets focus when the ticket closes.
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Card, WorkItem } from "../types";
import { isCalled } from "./open-ticket";
import type { useCardFocus } from "./useCardFocus";

type Options = Pick<ReturnType<typeof useCardFocus>, "stop" | "follow"> & {
  root: RefObject<HTMLElement | null>;
  cards: Card[];
  /** What the address calls the open ticket. */
  ticket: string | null;
};

/** How far down a card is, or null when it can't be seen. */
function topOf(card: HTMLElement | null | undefined): number | null {
  if (!card) return null;
  const { left, top, right, bottom } = card.getBoundingClientRect();
  const isIn = (around: Element) => {
    const box = around.getBoundingClientRect();
    return left < box.right && right > box.left && top < box.bottom && bottom > box.top;
  };
  return ["[data-list]", "[data-scroller]"].every((around) => isIn(card.closest(around)!)) ? top : null;
}

export function useOpenCard({ root, cards, ticket, stop, follow }: Options) {
  const [known, setKnown] = useState<{ name: string; id: string } | null>(null); // A number from before only leads to an id once the ticket has loaded.
  const called = useRef(ticket);
  called.current = ticket;
  const onItem = useCallback(({ id }: WorkItem) => {
    const open = called.current;
    if (open !== null) setKnown((old) => (old?.name === open && old.id === id ? old : { name: open, id }));
  }, []);
  const card = useMemo(() => cards.find((one) => isCalled(one, ticket) || (known?.name === ticket && one.id === known.id)), [cards, ticket, known]);
  const id = ticket === null ? null : (card?.id ?? (known?.name === ticket ? known.id : null));

  const isOpen = ticket !== null;
  const shown = useRef({ isOpen, id });
  const find = (one: string) => root.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(one)}"]`);
  const held = shown.current.isOpen === isOpen ? null : (id ?? shown.current.id);
  const before = held === null ? null : topOf(find(held)); // Read while rendering: afterwards the columns have their new width.
  useLayoutEffect(() => {
    const was = shown.current;
    shown.current = { isOpen, id };
    if (was.isOpen === isOpen) return;
    const now = held !== null && before !== null ? find(held) : null;
    if (now) {
      now.closest("[data-scrolls]")!.scrollTop += now.getBoundingClientRect().top - before!;
      now.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    }
    if (!isOpen) follow(was.id ?? stop ?? "");
  });
  return { id, number: card?.number, onItem };
}
