// A menu that opens beside a button or a card, with lists inside it. It works by mouse, by touch and by keyboard, and what
// is typed finds an item.
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import Dialog from "../../components/ui/Dialog";
import { findTyped, isLetter } from "./keys";

/** What the menu opens beside: its left edge there, or its right edge. */
export type Anchor = { top: number; bottom: number } & ({ left: number } | { right: number });

const GAP = 4;

/** `isChosen` is only there in a list to pick from. */
export type Item<Page extends string> = {
  key: string;
  label: string;
  icon?: ReactNode;
  /** Drawn in place of the icon and the label. */
  look?: ReactNode;
  value?: string;
  opens?: Page;
  isChosen?: boolean;
  /** Several can be chosen, so the menu stays open. */
  isOneOfMany?: boolean;
  /** Has a line above it. */
  startsGroup?: boolean;
  run?: () => void;
  isBack?: boolean;
};

type Props<Page extends string> = {
  /** Its name for a screen reader, from the title of the list that is open. */
  label: (title: string | null) => string;
  lists: Record<Page | "all", Item<Page>[]>;
  titles: Record<Page, string>;
  /** Says what it is for above everything, as `label` does. For when that isn't what it opens beside. */
  hasHeading?: boolean;
  /** The first list, or one that opens by itself. */
  start: Page | "all";
  /** Asked again when the window changes. */
  at: Anchor | (() => Anchor);
  /** From the bottom of the screen, for a phone. */
  isSheet?: boolean;
  onClose: () => void;
};

export function Menu<Page extends string>({ label, lists, titles, hasHeading, start, at, isSheet = false, onClose }: Props<Page>) {
  const [page, setPage] = useState(start);
  const box = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const from = useRef<Page | "all" | null>(null); // The list that was left for the first page.
  // The keys go to it like to the others, and its row shows the list's name.
  const back: Item<Page> = { key: "back", label: "Back", isBack: true };
  const items = page !== "all" && start === "all" ? [back, ...lists[page]] : lists[page];

  function choose(item: Item<Page>) {
    typed.current = { text: "", at: 0 }; // What is typed next is about the list that opens.
    if (item.isBack) return goBack();
    if (item.opens) return setPage(item.opens);
    if (item.isOneOfMany) return item.run!();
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
      if (isSheet) return;
      const { offsetWidth: width, offsetHeight: height } = menu;
      const by = typeof at === "function" ? at() : at;
      const left = "left" in by ? by.left : by.right - width;
      const [above, below] = [by.top - height - GAP, by.bottom + GAP];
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
  }, [page, isSheet]);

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
    if (key === "Tab" && isSheet) return; // To the button that closes it.
    if (key === "Tab" || key === "Escape" || key === "ArrowLeft") {
      event.preventDefault();
      if (isInside && key !== "Tab") return goBack();
      return key === "ArrowLeft" ? undefined : onClose();
    }
    // The key that opened the menu can still be down.
    if (repeat) return key === "Enter" || key === " " ? event.preventDefault() : undefined;
    if (key.length !== 1 || altKey) return;
    const last = typed.current;
    const isNew = event.timeStamp - last.at > 700;
    const find = (letter: string) => findTyped(items.map(({ label, isBack }) => (isBack ? "" : label)), now, (isNew ? "" : last.text) + letter);
    if (key === " " && (isNew || find(key) < 0)) return; // It chooses, unless it is inside a name that is being typed.
    const place = nativeEvent.code.match(/^Key([A-Z])$/)?.[1].toLowerCase();
    // On a keyboard without Latin letters the English words are found by the key's place.
    const letter = find(key) < 0 && place && isLetter(nativeEvent, place) ? place : key;
    typed.current = { text: (isNew ? "" : last.text) + letter, at: event.timeStamp };
    const found = find(letter);
    if (found >= 0) go(found);
  }

  const row = "flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-raised focus-visible:-outline-offset-2 max-md:min-h-11 any-pointer-coarse:min-h-11";
  const title = page === "all" ? null : titles[page as Page];
  const list = (
    // Over a message, z-70, which shows where the lists of the selection bar open. A dialog is over both.
    <div
      ref={box}
      data-first="" // The sheet puts focus in here.
      role="menu"
      // A press between the items leaves the keys working.
      tabIndex={-1}
      aria-label={label(title)}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
      className={isSheet ? "-mx-2.5 outline-none" : "fixed z-80 outline-none max-h-[min(26rem,calc(100dvh-1rem))] w-60 overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-1 shadow-lift [scrollbar-color:rgb(255_255_255/0.18)_transparent] [scrollbar-width:thin]"}
    >
      {(hasHeading || (title && start !== "all")) && <p aria-hidden className="px-2.5 pt-1.5 pb-1 text-[13px] wrap-anywhere text-faint">{hasHeading ? label(start === "all" ? null : title) : title}</p>}
      {items.map((item) => item.isBack ? (
        <button key={item.key} type="button" data-item="" role="menuitem" tabIndex={-1} aria-label={item.label} onClick={goBack} className={`${row} mb-1 text-muted`}><ChevronLeft aria-hidden className="size-4 shrink-0" />{title}</button>
      ) : (
        <button
          key={item.key}
          type="button"
          data-item=""
          role={item.isChosen === undefined ? "menuitem" : item.isOneOfMany ? "menuitemcheckbox" : "menuitemradio"}
          aria-checked={item.isChosen}
          aria-haspopup={item.opens && "menu"}
          tabIndex={-1}
          onClick={() => choose(item)}
          className={`${row} ${item.startsGroup ? "relative mt-2 before:absolute before:inset-x-1.5 before:-top-1 before:border-t before:border-line" : ""}`}
        >
          {item.look ? <span className="min-w-0 flex-1">{item.look}</span> : (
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
  );
  if (isSheet) return <Dialog sheet title={label(null)} onClose={onClose}>{list}</Dialog>;
  return (
    <>
      {/* Closes on the click and not the press, or on a touch screen the click would go to what is under it.
          The press leaves focus in the menu, so that it can go back to the card. */}
      <div aria-hidden className="fixed inset-0 z-40 touch-none" onMouseDown={(event) => event.preventDefault()} onClick={() => onClose()} onContextMenu={(event) => { event.preventDefault(); onClose(); }} />
      {list}
    </>
  );
}
