// The ticket that is open beside the board. It is in the address, so a reload keeps it, Back closes it and it can be shared.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import { useLocation, useNavigate } from "react-router";
import { workPath } from "../logic";
import { passFocusTo } from "../parts";
import { addressName, cardClick, hasRoom, isUnderneath, openedOn, withTicket } from "./open-ticket";

type Ticket = { id: string; number?: string | null };

const isRoomy = () => hasRoom(innerWidth);
const onResize = (changed: () => void) => {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
};

/** For a link to a ticket's page. A plain click opens the ticket beside the board where there is room, and the link does the rest. */
export function onTicketClick(event: MouseEvent, ticket: Ticket, open: (ticket: Ticket) => void) {
  if (cardClick(event, isRoomy()) !== "panel") return;
  event.preventDefault();
  open(ticket);
}

export type OpenTicket = ReturnType<typeof useOpenTicket>;

export function useOpenTicket() {
  const { pathname, search, hash, key, state } = useLocation();
  const navigate = useNavigate();
  const ticket = new URLSearchParams(search).get("ticket") || null;
  const roomy = useSyncExternalStore(onResize, isRoomy);
  const [firstKey] = useState(key);
  const isClosing = useRef(false); // Going back takes a moment, and a second press must not go back twice.
  useEffect(() => {
    isClosing.current = false;
  }, [key]);

  const actions = {
    open(one: Ticket) {
      if (!isRoomy()) return void navigate(workPath(one));
      const { search } = window.location; // The router can be a moment behind it, when a filter has just changed.
      const name = addressName(one);
      if (name === ticket) return passFocusTo(document.querySelector("[data-panel] h2"));
      // One step in the history for all of them, so that Back closes the ticket.
      void navigate({ pathname, search: withTicket(search, name), hash }, ticket ? { replace: true, state } : { state: openedOn(search) });
    },
    close() {
      if (isClosing.current) return;
      isClosing.current = true;
      const { search } = window.location;
      if (isUnderneath(state, search)) void navigate(-1);
      else void navigate({ pathname, search: withTicket(search, null), hash }, { replace: true });
    },
  };
  const now = useRef(actions);
  now.current = actions;

  // Without room the ticket has its page, with the board one step back.
  useLayoutEffect(() => {
    if (!ticket || roomy) return;
    const watch = new MutationObserver(leave);
    function leave() {
      if (document.querySelector("[data-panel] dialog[open]")) return; // What is typed in it would be lost.
      watch.disconnect();
      if (!isUnderneath(state, search)) void navigate({ pathname, search: withTicket(search, null), hash }, { replace: true });
      void navigate(workPath({ id: encodeURIComponent(ticket!) }), { replace: isUnderneath(state, search) });
    }
    const panel = document.querySelector("[data-panel]");
    if (panel) watch.observe(panel, { childList: true, subtree: true });
    leave();
    return () => watch.disconnect();
  }, [ticket, roomy]);

  /** Whether it was opened since the page came up, and not by its address. */
  const isNew = key !== firstKey;
  /** Opens it beside the board, or on its page where there is no room. Always the same function, as `close` is. */
  const open = useCallback((one: Ticket) => now.current.open(one), []);
  const close = useCallback(() => now.current.close(), []);
  /** `ticket` is what the address calls it: a number, also one from before, or an id. */
  return useMemo(() => ({ ticket, isNew, open, close }), [ticket, isNew]);
}
