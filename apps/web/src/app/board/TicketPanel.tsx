// The ticket that is open beside the board. The board stays in use, so this isn't a dialog and focus can leave it.
import { parseNumber } from "@relay/shared";
import { ExternalLink, Link2, X } from "lucide-react";
import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { workPath } from "../logic";
import { passFocusTo } from "../parts";
import { TicketView } from "../TicketView";
import type { WorkItem } from "../types";
import { useCopied } from "./CardMenu";
import type { OpenTicket } from "./useOpenTicket";

const tool = "flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-raised hover:text-fg focus-visible:-outline-offset-2 max-md:size-11 any-pointer-coarse:size-11";

type Props = Pick<OpenTicket, "open" | "close" | "isNew"> & {
  /** What the address calls it. */
  ticket: string;
  /** Its number, when the board has it. */
  number?: string | null;
  /** The board is saving a change to it. */
  isChanging: boolean;
  /** Always the same function. */
  onItem: (item: WorkItem) => void;
};

export const TicketPanel = memo(function TicketPanel({ ticket, number: onCard, isNew, isChanging, onItem, open, close }: Props) {
  const panel = useRef<HTMLElement>(null);
  const [item, setItem] = useState<WorkItem | null>(null);
  const number = item ? item.number : (onCard ?? (parseNumber(ticket) && ticket.toUpperCase()));
  const copied = useCopied(number ?? item?.title ?? "the ticket");
  const path = workPath({ id: item?.id ?? encodeURIComponent(ticket), number });
  // First its name is heard, and then its title once that is there.
  useLayoutEffect(() => {
    if (isNew) panel.current!.focus({ preventScroll: true });
  }, []);
  const onLoaded = useCallback((loaded: WorkItem) => {
    setItem(loaded);
    onItem(loaded);
    const { current } = panel;
    if (current && document.activeElement === current) passFocusTo(current.querySelector("h2"));
  }, [onItem]);
  return (
    <aside ref={panel} data-panel="" tabIndex={-1} aria-label={["Ticket", number].filter(Boolean).join(" ")} className="flex w-[440px] shrink-0 flex-col overflow-hidden rounded-xl border border-line outline-none">
      <div className="flex items-center gap-0.5 border-b border-line py-1 pr-1.5 pl-4">
        <p className="mr-auto min-w-0 truncate text-sm text-muted">{number ?? "Ticket"}</p>
        <button type="button" aria-label="Copy link" title="Copy link" onClick={() => copied(Promise.resolve(location.origin + path), "link")} className={tool}><Link2 aria-hidden className="size-4" /></button>
        <Link to={path} aria-label="Open the ticket's page" title="Open the ticket's page" className={tool}><ExternalLink aria-hidden className="size-4" /></Link>
        <button type="button" aria-label="Close the ticket" title="Close" onClick={close} className={tool}><X aria-hidden className="size-4" /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 [scrollbar-color:rgb(255_255_255/0.18)_transparent] [scrollbar-width:thin]">
        <TicketView id={ticket} inPanel isChanging={isChanging} onItem={onLoaded} onOpen={open} />
      </div>
    </aside>
  );
});
