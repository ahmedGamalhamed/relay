// Keeps where a board was scrolled to when it leaves the page, and puts it back when the person comes back to it.
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useLocation, useNavigationType } from "react-router";
import { withTicket } from "./open-ticket";
import { keepSpot, spotAt, type Spot } from "./spots";

/** The place to start from, or null on a board that wasn't come back to. */
export function useSpot() {
  const { pathname, search } = useLocation();
  const address = pathname + withTicket(search, null); // The same board, whichever ticket is open.
  const isBack = useNavigationType() === "POP"; // Back, Forward or a reload.
  const [start] = useState(() => (isBack ? spotAt(address) : null));
  return { address, start };
}

/** `opened`: the hidden columns that are shown. `column`: the only one that shows, on a phone. */
export function useKeptSpot(root: RefObject<HTMLElement | null>, { address, start }: ReturnType<typeof useSpot>, opened: string[], column?: string) {
  const now = useRef({ address, opened, column });
  now.current = { address, opened, column };
  useLayoutEffect(() => {
    const board = root.current!;
    const scrollerNow = () => board.querySelector("[data-scroller]")!; // Another layout has another one.
    if (start) {
      const scroller = scrollerNow();
      scroller.scrollLeft = start.left;
      scroller.scrollTop = start.down ?? 0;
      for (const [id, [top]] of Object.entries(start.columns)) {
        const list = board.querySelector(`[data-list="${CSS.escape(id)}"]`);
        if (list) list.scrollTop = top;
      }
      window.scrollTo({ top: start.top, behavior: "instant" });
    }
    const keep = () => {
      const scroller = scrollerNow();
      const down = Math.round(scroller.scrollTop);
      const lists = Array.from(board.querySelectorAll<HTMLElement>("[data-list]"), (list) => [list.dataset.list!, Math.round(list.scrollTop), list.querySelectorAll("[data-card]").length] as const);
      const columns: Spot["columns"] = Object.fromEntries(lists.filter(([, top, drawn]) => top || ((down || scrollY) && drawn)).map(([id, top, drawn]) => [id, [top, drawn]]));
      const rows = board.querySelectorAll("[data-band]").length;
      const { address, opened, column } = now.current;
      keepSpot(address, { left: Math.round(scroller.scrollLeft), top: Math.round(scrollY), opened, columns, ...(column && { column }), ...(down && { down, rows }) });
    };
    window.addEventListener("pagehide", keep);
    return () => {
      window.removeEventListener("pagehide", keep);
      keep(); // While the board is still on the page.
    };
  }, []);
}
