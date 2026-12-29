// What can be done with a card without dragging it: by key, or from its menu.
import { useCallback, useEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import { columnOn, type BoardColumn } from "../logic";
import type { Card } from "../types";
import type { MenuPage } from "./CardMenu";
import { boardAction, closesTicket, keysAreTaken, type Action } from "./keys";
import type { Anchor } from "./Menu";
import { keyMove, type List } from "./moves";
import { cardAt, type useCardFocus } from "./useCardFocus";
import type { useKeyRun } from "./useKeyRun";

type Options = Pick<ReturnType<typeof useKeyRun>, "go" | "endNow"> & Pick<ReturnType<typeof useCardFocus>, "follow" | "goTo"> & {
  root: RefObject<HTMLElement | null>;
  columns: BoardColumn[];
  cards: Card[];
  /** The columns as they are shown for a card: with rows on, the cells of its row. */
  listsAround: (card: Card) => List[];
  /** The card that an arrow goes to from this one. */
  nextTo: (id: string, action: Action) => string;
  /** The ids of all cards of a column, with those that a filter hides. */
  whole: Map<string, string[]>;
  hasOrder: (columnId: string) => boolean;
  isDragging: boolean;
  onBusy: (busy: boolean) => void;
  /** Closes the ticket beside the board, if one is open. */
  closeTicket: (() => void) | null;
};

export function useCardActions({ root, columns, cards, listsAround, nextTo, whole, hasOrder, isDragging, onBusy, closeTicket, go, endNow, follow, goTo }: Options) {
  const [menu, setMenu] = useState<{ id: string; start: MenuPage; at: Anchor } | null>(null);
  const openMenu = useCallback((id: string, start: MenuPage, at: Anchor) => {
    endNow();
    onBusy(true);
    setMenu({ id, start, at });
  }, [onBusy]);
  const closeMenu = () => {
    onBusy(false);
    setMenu(null);
    if (menu) follow(menu.id);
  };
  const onMenu = useCallback((id: string, button: HTMLElement) => openMenu(id, "all", button.getBoundingClientRect()), [openMenu]);
  const card = menu && cards.find(({ id }) => id === menu.id);
  const column = card && columnOn(card, columns);
  useEffect(() => {
    if (menu && !column) closeMenu(); // The ticket left the board.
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
    if (event.defaultPrevented || isDragging || menu) return;
    const action = boardAction(event);
    // Not while the key is held, as it can have closed a dialog, nor for a word that is still being composed.
    if (action === "close" && closeTicket && !event.repeat && !event.isComposing && closesTicket(event.target)) {
      event.preventDefault();
      return closeTicket();
    }
    if (keysAreTaken(event.target)) return;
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
      const spot = keyMove(action, id, { shown: listsAround(card), whole: whole.get(columnId) ?? [], ordered: hasOrder(columnId) });
      if (!spot) return;
      onBusy(true);
      go({ id, ...spot });
    } else if (action === "up" || action === "down" || action === "left" || action === "right") {
      event.preventDefault();
      goTo(nextTo(id, action));
    }
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return {
    /** The open menu, with the card it is for. */
    menu: menu && card && column ? { ...menu, card, column } : null,
    /** Always the same function, so that a card isn't drawn again for it. */
    onMenu,
    closeMenu,
    onContextMenu,
    /** Whether the list of keys is open. */
    listsKeys,
    closeKeys: () => setListsKeys(false),
  };
}
