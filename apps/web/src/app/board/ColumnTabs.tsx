// The columns' names and counts above the one that a phone shows.
import { EyeOff } from "lucide-react";
import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import type { BoardColumn } from "../logic";
import { Status } from "../parts";
import { withCount } from "./Column";
import { tabAt } from "./tabs";

export const PANEL = "board-column";
export const tabId = (columnId: string) => `tab-${columnId}`;

type Props = {
  tabs: { column: BoardColumn; many: string }[];
  /** The id of the column that shows. */
  current: string;
  onChoose: (id: string) => void;
};

export function ColumnTabs({ tabs, current, onChoose }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const names = tabs.map(({ column, many }) => column.name + many).join();
  // Only sideways: the browser's own way to show an element would move the page too.
  useLayoutEffect(() => {
    const tab = list.current!.querySelector<HTMLElement>("[aria-selected=true]");
    if (tab) list.current!.scrollLeft = tab.offsetLeft - (list.current!.clientWidth - tab.offsetWidth) / 2;
  }, [current, names]);
  function onKeyDown(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const next = tabAt(event.key, tabs.findIndex(({ column }) => column.id === (event.target as HTMLElement).dataset.tab), tabs.length);
    if (next === null) return;
    event.preventDefault();
    onChoose(tabs[next].column.id);
    list.current!.querySelectorAll<HTMLElement>("[data-tab]")[next].focus({ preventScroll: true });
  }
  return (
    <div data-tabs="" className="sticky top-14 z-10 -mx-5 bg-bg pb-2">
      <div ref={list} role="tablist" aria-label="Columns" onKeyDown={onKeyDown} className="relative flex gap-1 overflow-x-auto overscroll-x-contain px-5 py-1 [scrollbar-width:none]">
        {tabs.map(({ column, many }) => {
          const isCurrent = column.id === current;
          return (
            <button
              key={column.id}
              id={tabId(column.id)}
              type="button"
              role="tab"
              data-tab={column.id}
              aria-selected={isCurrent}
              aria-controls={isCurrent ? PANEL : undefined}
              aria-label={withCount(column.name, many) + (column.hidden ? ", hidden column" : "")}
              tabIndex={isCurrent ? 0 : -1}
              onClick={() => onChoose(column.id)}
              className={`flex min-h-11 max-w-[70vw] shrink-0 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm focus-visible:-outline-offset-2 ${isCurrent ? "border-line bg-raised font-medium text-fg" : "border-transparent text-muted"}`}
            >
              <span className="flex min-w-0 *:truncate"><Status status={column.status} label={column.name} /></span>
              <span className="shrink-0 text-[13px] font-normal text-faint">{many}</span>
              {column.hidden && <EyeOff aria-hidden className="size-3.5 shrink-0 text-faint" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
