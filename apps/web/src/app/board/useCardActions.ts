// What can be done with a card without dragging it: by key, or from its menu.
import { useCallback, useEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import { columnOn, type BoardColumn } from "../logic";
import type { Card } from "../types";
import type { List as Choice, MenuPage } from "./CardMenu";
import { boardAction, closesTicket, keysAreTaken, type Action } from "./keys";
import type { Anchor } from "./Menu";
import { keyMove, meantByKey, type List } from "./moves";
import { cardAt, type useCardFocus } from "./useCardFocus";
import { actsOn } from "./selection";
import type { useKeyRun } from "./useKeyRun";
import type { useSelection } from "./useSelection";

type Options = Pick<ReturnType<typeof useKeyRun>, "runNow" | "go" | "endNow"> & Pick<ReturnType<typeof useCardFocus>, "follow" | "goTo"> & {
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
  /** These tickets as they go to a new place. */
  inOrder: (ids: string[]) => string[];
  /** One column at a time: a card that goes to another one isn't on the screen any more. */
  isAlone: boolean;
  isDragging: boolean;
  selection: Pick<ReturnType<typeof useSelection>, "ids" | "select" | "clear">;
  onBusy: (busy: boolean) => void;
  /** Closes the ticket beside the board, if one is open. */
  closeTicket: (() => void) | null;
};

/** `ids` are the tickets it was opened for. Focus goes back to the card with this `id`, or to the button it was opened with. */
type Open = { ids: string[]; isSelection: boolean; id: string | null; button?: HTMLElement; start: MenuPage; at: Anchor };

export function useCardActions({ root, columns, cards, listsAround, nextTo, whole, inOrder, hasOrder, isAlone, isDragging, selection, onBusy, closeTicket, runNow, go, endNow, follow, goTo }: Options) {
  const [menu, setMenu] = useState<Open | null>(null);
  const chosen = useRef(selection.ids);
  chosen.current = selection.ids;
  const openFor = useCallback((next: Open) => {
    onBusy(true);
    setMenu(next);
  }, [onBusy]);
  /** `byKey`: with some selected, a key is for those, also on another card. */
  const openMenu = useCallback((id: string, start: MenuPage, at: Anchor, byKey = false) => {
    endNow();
    const now = chosen.current;
    openFor({ ids: byKey && now.length ? now : actsOn(now, id), isSelection: now.length > 0 && (byKey || now.includes(id)), id, start, at });
  }, [openFor]);
  const closeMenu = () => {
    onBusy(false);
    setMenu(null);
    if (menu?.id) follow(menu.id);
    menu?.button?.focus();
  };
  const onMenu = useCallback((id: string, button: HTMLElement) => openMenu(id, "all", button.getBoundingClientRect()), [openMenu]);
  const cardsOf = menu?.ids.flatMap((id) => {
    const card = cards.find((one) => one.id === id);
    return card && columnOn(card, columns) ? [card] : [];
  });
  useEffect(() => {
    if (cardsOf && !cardsOf.length) closeMenu(); // They left the board.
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
    const close = selection.ids.length ? selection.clear : closeTicket;
    if (action === "close" && close && !event.repeat && !event.isComposing && closesTicket(event.target)) {
      event.preventDefault();
      return close();
    }
    if (keysAreTaken(event.target)) return;
    if (action === "help") {
      event.preventDefault();
      return setListsKeys(true);
    }
    const target = event.target as HTMLElement;
    const id = root.current?.contains(target) && target.dataset?.card;
    const card = id && cards.find((one) => one.id === id);
    if (action?.startsWith("move")) {
      const meant = meantByKey(runNow(), card ? id : null, selection.ids);
      const first = meant && cards.find((one) => one.id === meant.id);
      const column = first && columnOn(first, columns);
      if (!column) return;
      event.preventDefault();
      const ids = inOrder(meant.ids);
      const spot = keyMove(action, first.id, { shown: listsAround(first), whole: whole.get(column.id) ?? [], ordered: hasOrder(column.id), ids });
      if (!spot) return;
      onBusy(true);
      return go({ id: first.id, ids, lasts: isAlone || selection.ids.length > 0, ...spot });
    }
    if (!action || !card) return;
    if (action === "column" || action === "assignee" || action === "priority") {
      event.preventDefault();
      if (!event.repeat) openMenu(id, action, target.getBoundingClientRect(), true);
    } else if (action === "select" || action === "selectTo") {
      event.preventDefault();
      if (!event.repeat) selection.select(id, action === "selectTo");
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
    /** The open menu, with the cards it is for. */
    menu: menu && cardsOf?.length ? { ...menu, cards: cardsOf } : null,
    /** Opens one of its lists for the selected cards, from a button for that. */
    openList: (list: Choice, button: HTMLElement) => {
      const { left, top, bottom } = button.getBoundingClientRect();
      openFor({ ids: selection.ids, isSelection: true, id: null, button, start: list, at: { left, top, bottom } });
    },
    /** Always the same function, so that a card isn't drawn again for it. */
    onMenu,
    closeMenu,
    onContextMenu,
    /** Whether the list of keys is open. */
    listsKeys,
    closeKeys: () => setListsKeys(false),
  };
}
