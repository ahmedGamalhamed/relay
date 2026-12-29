// Which card Tab goes to, and focus that goes with a card when it moves.
import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import { stillThere } from "./keys";

/** The card that something on the page belongs to: itself, or the button for its menu. */
export const cardAt = (element: Element | null) => element?.closest("li")?.querySelector<HTMLElement>("[data-card]")?.dataset.card ?? null;

type Options = {
  root: RefObject<HTMLElement | null>;
  /** The ids of the cards, by column, as they are shown. */
  rows: string[][];
  /** Where a card is, also one that isn't shown. */
  columnOf: (id: string) => string | undefined;
  /** A card is being moved by key, and has to stay in view. */
  isMoving: boolean;
};

export function useCardFocus({ root, rows, columnOf, isMoving }: Options) {
  const [current, setCurrent] = useState<string | null>(null); // The card that had focus last.
  const [following, setFollowing] = useState<string | null>(null);
  const was = useRef(rows);
  const stop = stillThere(was.current, rows, current);
  useEffect(() => {
    if (current && stop === current) was.current = rows;
  });

  /** Puts focus on a card, or on what stands for it: the name of the hidden column it is in, or else the card nearest to it. */
  function focusOn(id: string) {
    const places = [`[data-card="${CSS.escape(id)}"]`, `button[data-drop="${CSS.escape(columnOf(id) ?? "")}"]`, `[data-card="${CSS.escape(stop ?? "")}"]`, "[data-scroller]"];
    const place = places.map((which) => root.current!.querySelector<HTMLElement>(which)).find(Boolean)!;
    place.focus({ preventScroll: true });
    // Someone who used a mouse or a finger keeps the part of the board that they were looking at.
    if (place.matches(":focus-visible")) place.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }

  const focused = cardAt(document.activeElement); // Read while rendering: afterwards it can be gone.
  useLayoutEffect(() => {
    setFollowing(null);
    const active = document.activeElement;
    const isLost = active === document.body;
    // Not when the person has moved on. A drop in a hidden column leaves focus on its name.
    if (following) (isLost || active?.matches("button[data-drop]")) && focusOn(following);
    else if (focused && (isLost || isMoving)) focusOn(focused);
  });

  return {
    /** The one card that Tab goes to. When the one that had focus left the board, it is the one nearest to where that was. */
    stop,
    /** Puts focus on a card once the page shows where it is now. */
    follow(id: string) {
      const on = cardAt(document.activeElement);
      if (on && on !== id) return; // The person has gone on to another card.
      setCurrent(id);
      setFollowing(id);
    },
    goTo(id: string) {
      flushSync(() => setCurrent(id)); // A column draws a card that is further down before focus can go to it.
      focusOn(id);
    },
    onFocus: ({ target }: FocusEvent) => setCurrent((before) => cardAt(target) ?? before),
  };
}
