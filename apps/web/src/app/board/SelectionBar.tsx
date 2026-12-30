// What can be done to the selected tickets. It has a place of its own below the board, so it lies over none of the cards.
import { useLayoutEffect, useRef } from "react";
import { useRoomBelow } from "../Message";
import type { List } from "./CardMenu";
import { MOST } from "./selection";

type Props = {
  many: number;
  isFull: boolean;
  /** There are repos to choose from. */
  hasRepos: boolean;
  /** The list that is open. */
  open: List | null;
  onList: (list: List, button: HTMLElement) => void;
  onClear: () => void;
};

const button = "min-h-11 cursor-pointer rounded-lg px-2 text-sm font-medium whitespace-nowrap transition-colors hover:bg-fg/10 focus-visible:-outline-offset-2 max-sm:flex-1 sm:px-3 lg:min-h-9 any-pointer-coarse:min-h-11";
const lists: [List, string][] = [["column", "Column"], ["assignee", "Assignee"], ["priority", "Priority"], ["repo", "Repo"]];

export function SelectionBar({ many, isFull, hasRepos, open, onList, onClear }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const setRoom = useRoomBelow();
  useLayoutEffect(() => {
    const bar = box.current!;
    const watch = new ResizeObserver(() => setRoom(bar.offsetHeight));
    watch.observe(bar);
    // The board is lower now, and the card that has focus can be below its end.
    if (document.activeElement?.matches("[data-card]:focus-visible")) document.activeElement.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    return () => {
      watch.disconnect();
      setRoom(0);
    };
  }, []);
  return (
    <div ref={box} data-selection-bar="" role="group" aria-label="Selected tickets" className="sticky bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-30 mx-auto flex max-w-full shrink-0 flex-wrap items-center gap-x-1 rounded-xl border border-line bg-raised p-1 shadow-lift max-sm:w-full">
      <p className="px-2.5 py-1 text-sm tabular-nums max-sm:w-full">
        {many} selected
        {isFull && <span className="ml-2 text-[13px] text-muted">{MOST} is the most at once.</span>}
      </p>
      {lists.filter(([list]) => list !== "repo" || hasRepos).map(([list, name]) => (
        <button key={list} type="button" aria-haspopup="menu" aria-expanded={open === list} onClick={(event) => onList(list, event.currentTarget)} className={`${button} ${open === list ? "bg-fg/10" : ""}`}>{name}</button>
      ))}
      <button type="button" onClick={onClear} className={`${button} text-muted hover:text-fg`}>Clear</button>
    </div>
  );
}
