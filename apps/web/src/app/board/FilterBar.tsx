// Above a board or a list: Find, the menu with the filters, and what is on now, with how many tickets that leaves.
import { FILTER_LIMITS, PRIORITIES, WORK_TYPES } from "@relay/shared";
import { Bot, ListFilter, Search, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Button, buttonClass, dimmed, touch } from "../../components/ui/Button";
import { Input } from "../../components/ui/controls";
import { useAction, useWorkspace } from "../api";
import { PriorityMark, TypeIcon } from "./Card";
import { atLeast, type countLeft } from "./closed";
import { chips, choiceName, choiceTitles, queryOf, toggled, type Choice, type Names } from "./filters";
import { boardAction, keysAreTaken } from "./keys";
import { Menu, type Anchor, type Item } from "./Menu";
import type { BoardFilter } from "./useFilter";

/** The card that Tab goes to, or the board itself when it has none. */
const focusBoard = () => (document.querySelector<HTMLElement>('[data-card][tabindex="0"]') ?? document.querySelector<HTMLElement>("[data-scroller]"))?.focus();
const focusFilter = () => document.querySelector<HTMLElement>("[data-filter]")?.focus();

const UNANSWERED = "Some closed tickets weren't searched";

type Props = {
  filter: BoardFilter;
  /** Null until the board shows the filter. */
  left: ReturnType<typeof countLeft> | null;
  /** Looks once more in the closed columns where the filter got no answer. */
  again: () => Promise<unknown>;
  /** The page is one repo already. */
  onRepo?: boolean;
  children: ReactNode;
};

export function FilterBar({ filter: { filter, change, find, keep, clear }, left, again, onRepo = false, children }: Props) {
  const { me } = useWorkspace();
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [menu, setMenu] = useState<Anchor | null>(null);
  const names = useMemo<Names>(() => ({ people: new Map(me.members.flatMap(({ user }) => (user ? [[user.id, user.name]] : []))), repos: new Map(me.repos.map(({ id, name }) => [id, name])) }), [me.members, me.repos]);
  const on = chips(filter, names);

  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || boardAction(event) !== "find" || keysAreTaken(event.target)) return;
      event.preventDefault();
      field.current!.focus();
      field.current!.select();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function onFindKey(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault(); // Or the ticket beside the board closes.
    if (filter.find) find("");
    else focusBoard();
  }
  function remove(index: number) {
    flushSync(() => change(toggled(filter, on[index].key, on[index].value)));
    const left = list.current?.querySelectorAll<HTMLElement>("[data-chip]") ?? [];
    if (left.length) left[Math.min(index, left.length - 1)].focus();
    else focusFilter();
  }

  const pick = (key: Choice, value: string, icon?: ReactNode): Item<Choice> => ({
    key: value,
    label: choiceName(key, value, names),
    icon,
    isChosen: filter[key]?.includes(value) ?? false,
    isOneOfMany: true,
    run: () => change(toggled(filter, key, value)),
  });
  const lists: Record<Choice, Item<Choice>[]> = {
    type: WORK_TYPES.map((type) => pick("type", type, <TypeIcon type={type} />)),
    priority: PRIORITIES.map((priority) => pick("priority", priority, <PriorityMark priority={priority} />)),
    person: ["none", ...names.people.keys()].map((id) => pick("person", id)),
    repo: ["none", ...names.repos.keys()].map((id) => pick("repo", id)),
  };
  const offered = (["type", "priority", "person", "repo"] as const).filter((key) => key !== "repo" || !onRepo);
  /** What is chosen, as one name or as a number. */
  const chosenOf = (key: Choice) => {
    const chosen = filter[key] ?? [];
    return chosen.length > 1 ? String(chosen.length) : chosen.length ? choiceName(key, chosen[0], names) : "";
  };
  const all: Item<Choice>[] = [
    ...offered.map((key) => ({ key, label: choiceTitles[key], value: chosenOf(key), opens: key })),
    { key: "agent", label: "An agent is on it", icon: <Bot className="size-4" />, startsGroup: true, isChosen: filter.agent, isOneOfMany: true, run: () => change(toggled(filter, "agent", "true")) },
  ];

  const words = left && `${atLeast(left.many, left.isAll)} of ${atLeast(left.of, left.isWhole)}`;
  return (
    <div className="mb-5">
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1 md:max-w-60">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
          <Input
            ref={field}
            type="search"
            aria-label="Find tickets"
            aria-keyshortcuts="/"
            placeholder="Find…"
            autoComplete="off"
            maxLength={FILTER_LIMITS.find}
            value={filter.find}
            onChange={(event) => find(event.target.value)}
            onKeyDown={onFindKey}
            onBlur={keep}
            className="pl-9 max-lg:min-h-11 lg:min-h-9"
          />
        </div>
        <Button
          kind="quiet"
          data-filter=""
          aria-haspopup="menu"
          aria-expanded={menu !== null}
          className={touch}
          onClick={(event) => {
            const { left, top, bottom } = event.currentTarget.getBoundingClientRect();
            setMenu({ left, top, bottom });
          }}
        >
          <ListFilter aria-hidden className="size-4 text-muted" />Filter
        </Button>
        {children}
      </div>
      <p role="status" className="sr-only">{left?.isAll && left.isWhole ? `${words} tickets match` : left?.isUnanswered ? UNANSWERED : ""}</p>
      {queryOf(filter, onRepo) !== "" && (
        <ul ref={list} aria-label="Filters" className={`mt-2 flex flex-wrap items-center gap-x-1.5 max-md:mt-1 md:gap-y-1.5 ${on.length > 20 ? "max-h-36 overflow-y-auto p-1" : ""}`}>
          {on.map(({ key, value, label }, index) => (
            <li key={`${key} ${value}`} className="min-w-0">
              {/* On a phone the button is higher than what is drawn of it. */}
              <button type="button" data-chip="" aria-label={`Remove ${label}`} onClick={() => remove(index)} className="group flex max-w-full cursor-pointer items-center rounded-md max-md:min-h-11 any-pointer-coarse:min-h-11">
                <span className="flex min-h-7 min-w-0 items-center gap-1.5 rounded-md border border-line bg-raised pr-1.5 pl-2.5 text-[13px] transition-colors group-hover:border-faint">
                  <span className="max-w-56 truncate">{label}</span><X aria-hidden className="size-3.5 shrink-0 text-faint group-hover:text-fg" />
                </span>
              </button>
            </li>
          ))}
          <li>
            <button
              type="button"
              onClick={() => {
                clear();
                focusFilter();
              }}
              className={`flex min-h-7 cursor-pointer items-center rounded-md px-2 text-[13px] text-muted hover:text-fg max-md:min-h-11 any-pointer-coarse:min-h-11 ${on.length ? "" : "-ml-2"}`}
            >
              Clear
            </button>
          </li>
          <li className="ml-auto flex flex-wrap items-center justify-end gap-x-3 pl-2 text-[13px] text-faint">
            {left?.isUnanswered && <TryAgain again={again} />}
            <span aria-hidden data-left="" className="tabular-nums">{words}</span>
          </li>
        </ul>
      )}
      {menu && (
        <Menu
          label={(title) => (title ? `Filter by ${title.toLowerCase()}` : "Filter")}
          lists={{ all, ...lists }}
          titles={choiceTitles}
          start="all"
          at={menu}
          onClose={() => {
            setMenu(null);
            focusFilter();
          }}
        />
      )}
    </div>
  );
}

/** For when a search got no answer. The column can be hidden, so this is said here. */
function TryAgain({ again }: { again: Props["again"] }) {
  const { run, busy } = useAction();
  const button = useRef<HTMLButtonElement>(null);
  // It leaves the page once there is an answer.
  useLayoutEffect(() => {
    const element = button.current;
    return () => {
      if (element === document.activeElement) queueMicrotask(focusFilter);
    };
  }, []);
  return (
    <span className="flex flex-wrap items-center gap-x-2">
      <span aria-hidden>{UNANSWERED}</span>
      <button ref={button} type="button" aria-disabled={busy} onClick={() => !busy && void run(again)} className={`flex min-h-7 cursor-pointer items-center text-fg underline underline-offset-4 max-md:min-h-11 any-pointer-coarse:min-h-11 ${dimmed}`}>
        {busy ? "Looking…" : "Try again"}
      </button>
    </span>
  );
}

export function NothingMatches({ onClear }: { onClear: () => void }) {
  return (
    <div className="grid justify-items-center gap-3 rounded-xl border border-line bg-surface px-6 py-5 text-sm">
      <p>Nothing matches these filters</p>
      <button
        type="button"
        onClick={() => {
          onClear();
          focusFilter();
        }}
        className={`${buttonClass("quiet", "small")} ${touch}`}
      >
        Clear
      </button>
    </div>
  );
}
