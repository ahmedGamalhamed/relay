// Dragging a card, with a mouse or by holding it on a touch screen. The card that follows the pointer is a copy that React
// doesn't know, so moving it draws nothing else again.
import { useEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { dropAt, heldStill, scrollSpeed, type Box, type ColumnBox, type Target } from "./drop";

/** How far a mouse goes before it is a drag, and how long a finger stays, within how much, before it lifts the card. */
const START = 5;
const HOLD = 300;
const STILL = 8;
const SETTLE = 160;
/** How long after a drag the browser's menu for the hold can still come. Windows opens it when the finger goes up. */
const MENU = 500;

/** What a drag carries: the card that was lifted, and all that go with it. Settled then, whatever happens to the selection meanwhile. */
export type Lifted = { id: string; ids: string[] };

type Options = {
  /**
   * Holds the columns or their cells ([data-drop], a cell with its [data-row] in a [data-band]; their lists [data-list]) and the
   * cards ([data-card]). What scrolls sideways is [data-scroller], and up and down [data-scrolls]: the same one, or each list.
   */
  root: RefObject<HTMLElement | null>;
  /** Whether a card is dropped at a place in a column. */
  ordered: boolean;
  /** The target, or null when a drop there would change nothing. */
  accepts: (lifted: Lifted, target: Target) => Target | null;
  /** The ids of all the cards that go with this one, itself included. Asked once, when it is lifted. */
  goingWith: (id: string) => string[];
  onLift: (lifted: Lifted) => void;
  /** The drag is over. Without a target it was cancelled, or changes nothing. */
  onEnd: (lifted: Lifted, target: Target | null) => void;
};

/** A press on a card. Once the card is lifted it has a `copy`, and a `cover` over the page so that nothing under the pointer reacts. */
type Press = Lifted & { pointer: number; touch: boolean; startX: number; startY: number; x: number; y: number; hold?: ReturnType<typeof setTimeout>; copy?: HTMLElement; cover?: HTMLElement; follow?: KeyframeEffect; turn?: string; at?: string };

/** Wider ones, as in a list, are carried straight: turned, their ends would be far from where the pointer has them. */
const TURNS = 480;

const boxOf = (element: Element, id: string, within?: DOMRect): Box => {
  const { left, right, bottom } = element.getBoundingClientRect();
  const { top } = (element.closest("[data-band]") ?? element).getBoundingClientRect(); // A cell takes what is dropped on its row's name too.
  // What is scrolled out of view can be under something else, such as the sidebar.
  return within
    ? { id, top: Math.max(top, within.top), bottom: Math.min(bottom, within.bottom), left: Math.max(left, within.left), right: Math.min(right, within.right) }
    : { id, left, top, right, bottom };
};
/** Where the cards of a column show: not under a heading that stays on top. */
function listOf(element: Element) {
  const list = element.querySelector("[data-list]")?.getBoundingClientRect();
  const head = element.querySelector("[data-head]")?.getBoundingClientRect();
  return list && { top: Math.max(list.top, head?.bottom ?? -Infinity), bottom: list.bottom };
}
const isSame = (a: Target | null, b: Target | null) => a?.columnId === b?.columnId && a?.row === b?.row && a?.index === b?.index;
const isCalm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function useDrag(options: Options) {
  const [lifted, setLifted] = useState<Lifted | null>(null);
  const [over, setOver] = useState<Target | null>(null);
  const now = useRef(options);
  now.current = options;

  useEffect(() => {
    const root = now.current.root.current!;
    let press: Press | null = null;
    let wasDragged = false;
    let frame = 0;
    let drawnAt = 0;
    let columns: { box: ColumnBox; element: HTMLElement }[] = [];
    let cards = new Map<Element, { boxes: Box[]; list: Element; top: number; links: HTMLCollection }>(); // By column or cell, for those that the pointer has been over.
    let parts: { whole: HTMLElement | null; board: HTMLElement | null; tabs: HTMLElement | null }; // Looked up once, as that takes long on a board with many cards.
    let measured = false;
    let target: Target | null = null;
    const layers = new Set<HTMLElement>(); // The lists that scroll in this drag.
    let menuTimer: ReturnType<typeof setTimeout>;

    const cardOf = (id: string) => root.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`);

    function measure() {
      const scroller = root.querySelector("[data-scroller]");
      const view = scroller?.getBoundingClientRect();
      columns = Array.from(root.querySelectorAll<HTMLElement>("[data-drop]"), (element) => ({
        element,
        // The first box counts, and the heads that stay on top come before the cells that scroll under them.
        box: {
          ...boxOf(element, element.dataset.drop!, scroller?.contains(element) ? view : undefined),
          ...(element.dataset.row !== undefined && { row: element.dataset.row || null }),
          unordered: element.dataset.unordered !== undefined,
          list: listOf(element),
        },
      }));
      cards = new Map();
      measured = true;
    }

    const placeOf = ({ columnId, row }: Omit<Target, "index">) => columns.find(({ box }) => box.id === columnId && box.row === row)!.element;

    function cardsIn(columnId: string, row?: string | null) {
      const element = placeOf({ columnId, row });
      const known = cards.get(element);
      // A column that scrolls only moves its cards. More of them are drawn as its end comes near.
      if (known && known.links.length === known.boxes.length) {
        const by = known.top - known.list.scrollTop;
        return by ? known.boxes.map((box) => ({ ...box, top: box.top + by, bottom: box.bottom + by })) : known.boxes;
      }
      const boxes = Array.from(element.querySelectorAll<HTMLElement>("[data-card]"), (card) => {
        const { left, top, right, bottom } = card.getBoundingClientRect();
        return { id: card.dataset.card!, left, top, right, bottom };
      });
      const list = element.querySelector("[data-list]") ?? element;
      cards.set(element, { boxes, list, top: list.scrollTop, links: list.getElementsByTagName("a") });
      return boxes;
    }

    function aim({ id, ids, x, y }: Press) {
      if (!measured) measure();
      const { ordered, accepts } = now.current;
      const found = dropAt({ x, y }, columns.map(({ box }) => box), cardsIn, ordered);
      return found && accepts({ id, ids }, found);
    }

    /** What scrolls up and down for this part of the board. */
    const scrollsFor = (element: Element | null | undefined) => element?.closest<HTMLElement>("[data-scrolls]") ?? element?.querySelector<HTMLElement>("[data-scrolls]");
    const listAt = (x: number) => parts.whole ?? scrollsFor(columns.find(({ box }) => x >= box.left && x < box.right)?.element);

    /** Else the browser goes through the whole page's layers each time that the list scrolls. */
    function giveLayer(list: HTMLElement) {
      if (layers.has(list)) return;
      layers.add(list);
      list.style.willChange = "scroll-position";
    }
    function dropLayers() {
      for (const list of layers) list.style.willChange = "";
      layers.clear();
    }

    /** Scrolls what the pointer is near the edge of: the column, then the page, and the board sideways. */
    function scroll({ x, y, startX, startY }: Press, seconds: number) {
      if (Math.hypot(x - startX, y - startY) < STILL) return; // Lifted near an edge, and not on its way there.
      const list = listAt(x);
      const { top = 0, bottom = 0 } = list?.getBoundingClientRect() ?? {};
      const down = list ? scrollSpeed(y, Math.max(top, 0), Math.min(bottom, innerHeight)) : 0;
      const before = list?.scrollTop;
      if (list && down) {
        giveLayer(list);
        list.scrollTop += down * seconds;
      }
      const under = parts.tabs?.getBoundingClientRect().bottom ?? 0; // The tabs stay on top of the page.
      const page = scrollSpeed(y, under, innerHeight) * seconds;
      if (page && list?.scrollTop === before) scrollBy({ top: page, behavior: "instant" });
      const { board } = parts;
      const box = board?.getBoundingClientRect();
      if (board && box && y >= box.top && y < box.bottom) board.scrollLeft += scrollSpeed(x, Math.max(box.left, 0), Math.min(box.right, innerWidth)) * seconds;
    }

    const spot = ({ x, y, startX, startY }: Press) => `translate3d(${x - startX}px, ${y - startY}px, 0)`;

    /** An animation that stands still. Setting the style would have the browser go through the whole page's layers each time. */
    function follow(by: Press) {
      const transform = `${spot(by)}${by.turn}`;
      if (transform === by.at) return;
      by.at = transform;
      by.follow ??= by.copy!.animate([], { duration: 1e9, fill: "both" }).effect as KeyframeEffect;
      by.follow.setKeyframes([{ transform }, { transform }]);
    }

    function draw() {
      if (!press?.copy) return;
      // By the time that has gone by, as screens differ in how many frames they draw. A long wait must not make it jump.
      const at = performance.now();
      scroll(press, Math.min(at - drawnAt, 50) / 1000);
      drawnAt = at;
      const next = aim(press);
      if (!isSame(next, target)) {
        target = next;
        setOver(next);
      }
      follow(press); // After what is measured, which would have to wait for it.
      frame = requestAnimationFrame(draw);
    }

    const lookUp = () => {
      const board = root.querySelector<HTMLElement>("[data-scroller]");
      parts = { board, whole: board?.matches("[data-scrolls]") ? board : null, tabs: root.querySelector<HTMLElement>("[data-tabs]") };
    };
    const onScroll = ({ target }: Event) => {
      if (!(target instanceof Element && target.matches("[data-list]"))) measured = false;
    };
    const onResize = () => {
      measured = false;
      lookUp();
    };

    /** The cover is in the way of what the wheel would scroll. */
    function onWheel({ clientX, deltaX, deltaY, deltaMode, shiftKey }: WheelEvent) {
      const step = deltaMode ? 40 : 1; // Firefox counts in lines.
      if (!shiftKey) listAt(clientX)?.scrollBy({ top: deltaY * step, behavior: "instant" });
      parts.board?.scrollBy({ left: (shiftKey ? deltaY || deltaX : deltaX) * step, behavior: "instant" });
    }

    function lift(by: Press) {
      // Looked up now: since the press, the ticket can have gone to another column, or away.
      const card = cardOf(by.id);
      if (!card) return stop(false);
      const { left, top, width, height } = card.getBoundingClientRect();
      const copy = card.cloneNode(true) as HTMLElement;
      copy.removeAttribute("data-card");
      copy.removeAttribute("href");
      copy.setAttribute("aria-hidden", "true");
      copy.classList.add("pointer-events-none", "fixed", "z-50", "rounded-lg", "border", "border-faint", "bg-raised", "shadow-[0_12px_32px_rgb(0_0_0/0.55)]");
      Object.assign(copy.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, transition: "none", willChange: "transform", opacity: "" }); // The card is hidden while the copy of its last drag settles.
      by.ids = now.current.goingWith(by.id);
      const many = by.ids.length;
      if (many > 1) {
        const badge = document.createElement("span");
        badge.className = "absolute -top-2.5 -right-2.5 flex h-6 min-w-6 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-medium text-on-primary";
        badge.textContent = String(many);
        copy.append(badge);
        copy.classList.replace("shadow-[0_12px_32px_rgb(0_0_0/0.55)]", "shadow-[5px_5px_0_-1px_var(--raised),5px_5px_0_0_var(--faint),0_16px_32px_rgb(0_0_0/0.55)]");
      }
      const cover = document.createElement("div");
      cover.className = "fixed inset-0 z-40 cursor-grabbing";
      cover.addEventListener("wheel", onWheel, { passive: true });
      document.body.append(cover, copy);
      Object.assign(by, { copy, cover, turn: isCalm() || width > TURNS ? "" : " rotate(1.5deg)" });
      wasDragged = true;
      target = null;
      measured = false;
      lookUp();
      window.addEventListener("scroll", onScroll, { capture: true, passive: true });
      window.addEventListener("resize", onResize);
      clearTimeout(menuTimer);
      if (by.touch) window.addEventListener("contextmenu", noMenu, true);
      window.addEventListener("keydown", onKey, true);
      const lifted = { id: by.id, ids: by.ids };
      setLifted(lifted);
      now.current.onLift(lifted);
      drawnAt = performance.now();
      draw();
    }

    /** Lets the copy go to where the card is now, which only shows once it is there. */
    function settle(copy: HTMLElement, id: string, from: string) {
      const card = cardOf(id);
      const to = card?.getBoundingClientRect();
      const list = scrollsFor(card)?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight };
      if (isCalm() || !card || !to || to.bottom < list.top || to.top > list.bottom) return copy.remove();
      const [left, top] = [to.left - parseFloat(copy.style.left), to.top - parseFloat(copy.style.top)];
      card.style.opacity = "0";
      copy.animate([{ transform: from }, { transform: `translate3d(${left}px, ${top}px, 0)` }], { duration: SETTLE, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "forwards" });
      setTimeout(() => {
        card.style.opacity = "";
        copy.remove();
      }, SETTLE);
    }

    /** Ends the press. A drag that is dropped goes to its target. */
    function stop(drop: boolean) {
      const by = press;
      if (!by) return;
      press = null;
      clearTimeout(by.hold);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("pointerdown", onSecond, true);
      if (!by.copy) return;
      cancelAnimationFrame(frame);
      menuTimer = setTimeout(() => window.removeEventListener("contextmenu", noMenu, true), MENU);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onKey, true);
      by.cover?.remove();
      dropLayers();
      measured = false;
      const to = drop ? aim(by) : null;
      const from = spot(by);
      // Else the browser can scroll the list to hold the next card where it was, and the dropped one goes out of view.
      const place = to && placeOf(to);
      const page = root.querySelector("[data-tabs]") && document.documentElement; // With tabs the page scrolls.
      const list = heldStill(place, scrollsFor(place), page);
      if (list) list.style.overflowAnchor = "none";
      const top = place?.getBoundingClientRect().top;
      flushSync(() => {
        setLifted(null);
        setOver(null);
        now.current.onEnd(by, to);
      });
      // A row above that the card has left can be lower now, or gone. What it was dropped in stays where it is on the screen.
      if (list && place!.isConnected) list.scrollTop += place!.getBoundingClientRect().top - top!;
      settle(by.copy, by.id, from);
      if (list) requestAnimationFrame(() => requestAnimationFrame(() => (list.style.overflowAnchor = "")));
      // In a hidden column or a collapsed row the card isn't on the page any more, and its name is.
      const name = to && (place!.closest("[data-band]")?.querySelector<HTMLElement>("[data-row-name]") ?? root.querySelector<HTMLElement>(`button[data-drop="${CSS.escape(to.columnId)}"]`));
      (cardOf(by.id) ?? name)?.focus({ preventScroll: true });
    }

    function onDown(event: PointerEvent) {
      wasDragged = false;
      const card = (event.target as Element).closest<HTMLElement>("[data-card]");
      if (press || !card || !event.isPrimary || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const { clientX: x, clientY: y } = event;
      const by: Press = { pointer: event.pointerId, touch: event.pointerType !== "mouse", id: card.dataset.card!, ids: [], startX: x, startY: y, x, y };
      press = by;
      if (by.touch) by.hold = setTimeout(() => lift(by), HOLD);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("pointerdown", onSecond, true);
    }

    function onMove(event: PointerEvent) {
      if (!press || event.pointerId !== press.pointer) return;
      press.x = event.clientX;
      press.y = event.clientY;
      // The button was let go where the page couldn't hear it.
      if (!press.touch && !(event.buttons & 1)) return stop(false);
      if (press.copy) return;
      const far = Math.hypot(press.x - press.startX, press.y - press.startY);
      if (press.touch) far > STILL && stop(false); // It is scrolling.
      else if (far >= START) lift(press);
    }

    function onUp(event: PointerEvent) {
      if (!press || event.pointerId !== press.pointer) return;
      press.x = event.clientX;
      press.y = event.clientY;
      stop(true);
    }

    const onCancel = (event: PointerEvent) => {
      if (event.pointerId === press?.pointer) stop(false);
    };
    const onSecond = (event: PointerEvent) => {
      if (event.pointerId !== press?.pointer) stop(false);
    };

    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      stop(false);
    }

    // The click that ends a drag. A key press counts as a click too, and has no detail.
    function onClick(event: MouseEvent) {
      if (!wasDragged || !event.detail) return;
      event.preventDefault();
      event.stopPropagation();
    }

    // Always there and never passive: Safari only asks those that were there when the finger came down.
    const onTouchMove = (event: TouchEvent) => {
      if (press?.copy && event.cancelable) event.preventDefault();
    };
    // Holding a finger still opens the browser's menu, for whatever is under it by then: the cover, or where the card was dropped.
    const noMenu = (event: Event) => event.preventDefault();

    root.addEventListener("pointerdown", onDown);
    root.addEventListener("click", onClick, true);
    root.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => {
      root.removeEventListener("pointerdown", onDown);
      root.removeEventListener("click", onClick, true);
      root.removeEventListener("touchmove", onTouchMove);
      // The board left the page in the middle of a drag.
      const by = press;
      press = null;
      clearTimeout(by?.hold);
      cancelAnimationFrame(frame);
      by?.copy?.remove();
      by?.cover?.remove();
      dropLayers();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("pointerdown", onSecond, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      clearTimeout(menuTimer);
      window.removeEventListener("contextmenu", noMenu, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  return { lifted, over };
}
