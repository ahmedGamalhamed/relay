// What can be done with a card, and the lists to pick a column, a person or a priority from.
import { PRIORITIES } from "@relay/shared";
import { Check, ChevronLeft, ChevronRight, ExternalLink, FileText, Link2 } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { track } from "../../lib/analytics";
import { startPrompt } from "../../lib/start-link";
import { api, useWorkspace } from "../api";
import { capitalize, readTicket, workPath, type BoardColumn } from "../logic";
import { beside, useMessage } from "../Message";
import { Status } from "../parts";
import type { Card as Ticket } from "../types";
import { PriorityMark } from "./Card";
import { findTyped, isLetter } from "./keys";

export type MenuPage = "all" | "column" | "assignee" | "priority";
/** What the menu opens beside: its left edge there, or its right edge. */
export type Anchor = { top: number; bottom: number } & ({ left: number } | { right: number });

const GAP = 4;

const titles = { column: "Column", assignee: "Assignee", priority: "Priority" };

type Props = {
  card: Ticket;
  /** What to call the ticket. */
  name: string;
  /** The assignee's name. */
  person?: string;
  /** The ones that a card can go to, and the one it is in. */
  columns: BoardColumn[];
  column: BoardColumn;
  /** A key goes straight to one of the lists. */
  start: MenuPage;
  at: Anchor;
  onColumn: (column: BoardColumn) => void;
  onAssignee: (id: string | null, name?: string) => void;
  onPriority: (priority: string) => void;
  onOpen: () => void;
  onClose: () => void;
};

/** `isChosen` is only there in a list to pick one from. */
type Item = { key: string; label: string; icon?: ReactNode; value?: string; opens?: MenuPage; isChosen?: boolean; run?: () => void; isBack?: boolean };

/** Safari only lets a page copy during the press, so text that is still loading is handed over as a promise. */
async function copy(text: Promise<string>) {
  const blob = text.then((given) => new Blob([given], { type: "text/plain" }));
  try {
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
  } catch {
    await navigator.clipboard.writeText(await text);
  }
}

/** Copies something of a ticket, called `name`, and says so. */
export function useCopied(name: string) {
  const say = useMessage();
  return (text: Promise<string>, what: string, then?: () => void) =>
    void copy(text).then(
      () => {
        say(beside({ text: `Copied the ${what} of ${name}.` }));
        then?.();
      },
      (cause) => say(beside({ problem: `The ${what} of ${name} wasn't copied. ${cause?.name === "Error" ? cause.message : "Your browser didn't allow it."}` })),
    );
}

export function CardMenu({ card, name, person, columns, column, start, at, onColumn, onAssignee, onPriority, onOpen, onClose }: Props) {
  const { me } = useWorkspace();
  const copied = useCopied(name);
  const [page, setPage] = useState(start);
  const box = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const from = useRef<MenuPage | null>(null); // The list that was left for the first page.

  const promptOf = async () => {
    const { item, repo } = readTicket(await api<Record<string, unknown>>(`work/${card.id}`));
    return startPrompt(item, repo?.repoUrl, location.origin);
  };
  const isOver = card.status === "released" || card.status === "dropped";
  const lists: Record<MenuPage, Item[]> = {
    all: [
      { key: "column", label: "Column", value: column.name, opens: "column" },
      { key: "assignee", label: "Assignee", value: person ?? "Unassigned", opens: "assignee" },
      { key: "priority", label: "Priority", value: card.priority ? capitalize(card.priority) : "None", opens: "priority" },
      { key: "open", label: "Open", icon: <ExternalLink className="size-4" />, run: onOpen },
      { key: "link", label: "Copy link", icon: <Link2 className="size-4" />, run: () => copied(Promise.resolve(location.origin + workPath(card)), "link") },
      // As on its page: there is nothing left to start.
      ...(isOver ? [] : [{ key: "prompt", label: "Copy start prompt", icon: <FileText className="size-4" />, run: () => copied(promptOf(), "start prompt", () => track("start_from_ticket", { how: "copy" })) }]),
    ],
    column: columns.map((one) => ({ key: one.id, label: one.name, icon: <Status status={one.status} label={one.name} />, isChosen: one.id === column.id, run: () => onColumn(one) })),
    assignee: [
      { key: "", label: "Unassigned", isChosen: !card.assigneeId, run: () => onAssignee(null) },
      ...me.members.flatMap(({ user }) => (user ? [{ key: user.id, label: user.name, isChosen: user.id === card.assigneeId, run: () => onAssignee(user.id, user.name) }] : [])),
    ],
    priority: PRIORITIES.map((one) => ({ key: one, label: capitalize(one), icon: <PriorityMark priority={one} />, isChosen: one === card.priority, run: () => onPriority(one) })),
  };
  // The keys go to it like to the others, and its row shows the list's name.
  const back: Item = { key: "back", label: "Back", isBack: true };
  const items = page !== "all" && start === "all" ? [back, ...lists[page]] : lists[page];

  function choose(item: Item) {
    if (item.isBack) return goBack();
    if (item.opens) return setPage(item.opens);
    onClose();
    if (!item.isChosen) item.run!();
  }
  function goBack() {
    from.current = page;
    setPage("all");
  }

  const rows = () => Array.from(box.current!.querySelectorAll<HTMLElement>("[data-item]"));
  useLayoutEffect(() => {
    const menu = box.current!;
    const place = () => {
      const { offsetWidth: width, offsetHeight: height } = menu;
      const left = "left" in at ? at.left : at.right - width;
      const [above, below] = [at.top - height - GAP, at.bottom + GAP];
      const top = below + height + 8 <= innerHeight || above < 8 ? below : above;
      menu.style.left = `${Math.max(Math.min(left, innerWidth - width - 8), 8)}px`;
      menu.style.top = `${Math.max(Math.min(top, innerHeight - height - 8), 8)}px`;
    };
    place();
    const first = page === "all" ? items.findIndex(({ key }) => key === from.current) : items.findIndex(({ isChosen }) => isChosen);
    const row = rows()[first < 0 ? items.findIndex(({ isBack }) => !isBack) : first];
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [page]);

  function onKeyDown(event: KeyboardEvent) {
    const { key, altKey, repeat, nativeEvent } = event;
    // The app's own keys, such as Ctrl and K, go on without the menu.
    if (event.ctrlKey || event.metaKey) return key.length === 1 || isLetter(nativeEvent, "k") ? onClose() : undefined;
    event.stopPropagation(); // A C is typed here, and doesn't open Capture.
    const all = rows();
    const now = all.indexOf(document.activeElement as HTMLElement);
    const go = (index: number) => {
      event.preventDefault();
      all.at(index % all.length)?.focus();
    };
    if (key === "ArrowDown") return go(now + 1);
    if (key === "ArrowUp") return go(Math.max(now, 0) - 1);
    if (key === "Home") return go(0);
    if (key === "End") return go(-1);
    if (key === "ArrowRight" && items[now]?.opens) return choose(items[now]);
    const isInside = page !== "all" && start === "all";
    if (key === "Tab" || key === "Escape" || key === "ArrowLeft") {
      event.preventDefault();
      if (isInside && key !== "Tab") return goBack();
      return key === "ArrowLeft" ? undefined : onClose();
    }
    // The key that opened the menu can still be down.
    if (repeat) return key === "Enter" || key === " " ? event.preventDefault() : undefined;
    if (key.length !== 1 || key === " " || altKey) return;
    const last = typed.current;
    const isNew = event.timeStamp - last.at > 700;
    const find = (letter: string) => findTyped(items.map(({ label, isBack }) => (isBack ? "" : label)), now, (isNew ? "" : last.text) + letter);
    const place = nativeEvent.code.match(/^Key([A-Z])$/)?.[1].toLowerCase();
    // On a keyboard without Latin letters the English words are found by the key's place.
    const letter = find(key) < 0 && place && isLetter(nativeEvent, place) ? place : key;
    typed.current = { text: (isNew ? "" : last.text) + letter, at: event.timeStamp };
    const found = find(letter);
    if (found >= 0) go(found);
  }

  const row = "flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-raised focus-visible:-outline-offset-2 max-md:min-h-11 any-pointer-coarse:min-h-11";
  const title = page === "all" ? null : titles[page];
  return (
    <>
      {/* Closes on the click and not the press, or on a touch screen the click would go to what is under it.
          The press leaves focus in the menu, so that it can go back to the card. */}
      <div aria-hidden className="fixed inset-0 z-40 touch-none" onMouseDown={(event) => event.preventDefault()} onClick={() => onClose()} onContextMenu={(event) => { event.preventDefault(); onClose(); }} />
      <div
        ref={box}
        role="menu"
        // A press between the items leaves the keys working.
        tabIndex={-1}
        aria-label={title ? `${title} of ${name}` : name}
        onKeyDown={onKeyDown}
        onContextMenu={(event) => event.preventDefault()}
        className="fixed z-50 outline-none max-h-[min(26rem,calc(100dvh-1rem))] w-60 overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-1 shadow-lift [scrollbar-color:rgb(255_255_255/0.18)_transparent] [scrollbar-width:thin]"
      >
        {title && start !== "all" && <p aria-hidden className="px-2.5 pt-1.5 pb-1 text-[13px] text-faint">{title}</p>}
        {items.map((item, index) => item.isBack ? (
          <button key={item.key} type="button" data-item="" role="menuitem" tabIndex={-1} aria-label={item.label} onClick={goBack} className={`${row} mb-1 text-muted`}><ChevronLeft aria-hidden className="size-4 shrink-0" />{title}</button>
        ) : (
          <button
            key={item.key}
            type="button"
            data-item=""
            role={item.isChosen === undefined ? "menuitem" : "menuitemradio"}
            aria-checked={item.isChosen}
            aria-haspopup={item.opens && "menu"}
            tabIndex={-1}
            onClick={() => choose(item)}
            className={`${row} ${page === "all" && index === 3 ? "relative mt-2 before:absolute before:inset-x-1.5 before:-top-1 before:border-t before:border-line" : ""}`}
          >
            {page === "column" ? <span className="min-w-0 flex-1">{item.icon}</span> : (
              <>
                {item.icon && <span aria-hidden className="shrink-0 text-muted">{item.icon}</span>}
                <span className={item.value === undefined ? "min-w-0 flex-1 wrap-anywhere" : "shrink-0"}>{item.label}</span>
              </>
            )}
            {item.value !== undefined && <>{" "}<span className="ml-auto min-w-0 truncate text-[13px] text-muted">{item.value}</span></>}
            {item.opens && <ChevronRight aria-hidden className="size-4 shrink-0 text-faint" />}
            {item.isChosen && <Check aria-hidden className="size-4 shrink-0" />}
          </button>
        ))}
      </div>
    </>
  );
}
