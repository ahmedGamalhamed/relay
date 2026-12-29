// Keeps where a board was scrolled to when it leaves the page, and puts it back when the person comes back to it.
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useLocation, useNavigationType } from "react-router";
import { withTicket } from "./open-ticket";
import { keepSpot, spotAt, type Spot } from "./spots";

const listOf = (root: HTMLElement, columnId: string) => root.querySelector<HTMLElement>(`[data-column="${CSS.escape(columnId)}"] [data-list]`);

/** The place to start from, or null on a board that wasn't come back to. */
export function useSpot() {
  const { pathname, search } = useLocation();
  const address = pathname + withTicket(search, null); // The same board, whichever ticket is open.
  const isBack = useNavigationType() === "POP"; // Back, Forward or a reload.
  const [start] = useState(() => (isBack ? spotAt(address) : null));
  return { address, start };
}

/** `opened`: the hidden columns that are shown. */
export function useKeptSpot(root: RefObject<HTMLElement | null>, { address, start }: ReturnType<typeof useSpot>, opened: string[]) {
  const now = useRef({ address, opened });
  now.current = { address, opened };
  useLayoutEffect(() => {
    const board = root.current!;
    const scroller = board.querySelector("[data-scroller]")!;
    if (start) {
      scroller.scrollLeft = start.left;
      for (const [id, [top]] of Object.entries(start.columns)) {
        const list = listOf(board, id);
        if (list) list.scrollTop = top;
      }
      window.scrollTo({ top: start.top, behavior: "instant" });
    }
    const keep = () => {
      const lists = Array.from(board.querySelectorAll<HTMLElement>("[data-column]"), (column) => [column.dataset.column!, column.querySelector("[data-list]")!] as const);
      const columns: Spot["columns"] = Object.fromEntries(
        lists.flatMap(([id, list]) => (list.scrollTop ? [[id, [Math.round(list.scrollTop), list.querySelectorAll("[data-card]").length]]] : [])),
      );
      keepSpot(now.current.address, { left: Math.round(scroller.scrollLeft), top: Math.round(scrollY), opened: now.current.opened, columns });
    };
    window.addEventListener("pagehide", keep);
    return () => {
      window.removeEventListener("pagehide", keep);
      keep(); // While the board is still on the page.
    };
  }, []);
}
