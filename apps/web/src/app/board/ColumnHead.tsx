import { Ellipsis, Plus } from "lucide-react";
import { useLayoutEffect, useRef, useSyncExternalStore, type KeyboardEvent, type RefObject } from "react";
import { Input } from "../../components/ui/controls";
import type { BoardColumn } from "../logic";
import { Status } from "../parts";
import { takesNew } from "./adding";
import { onRename, renameOf, type RenamePage } from "./renames";

/** What the heads of all columns need. The same object until something in it changes. */
export type Heads = {
  /** Opens the box for new tickets at the column's top. */
  onAdd: (column: BoardColumn) => void;
  /** Opens the column's own menu. Only where the columns are one team's. */
  onMenu?: (column: BoardColumn, button: HTMLElement) => void;
  /** What a new name of a column needs from the page. */
  pageOf: (column: BoardColumn) => RenamePage;
};
export type HeadState = "menu" | "renaming" | null;

type Props = {
  column: BoardColumn;
  /** How many tickets it has, in words: "4", "50+", or "3 of 14" with a filter on. */
  many: string;
  heads: Heads;
  state: HeadState;
  /** On a phone its name and count are on its tab. */
  hasTab?: boolean;
};

const tool = "flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-faint transition-colors hover:bg-raised hover:text-fg focus-visible:-outline-offset-2 md:size-8 any-pointer-coarse:size-11";

/** A column's name, which stays while its cards scroll. */
export function ColumnHead({ column, many, heads: { onAdd, onMenu, pageOf }, state, hasTab }: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const hadFocus = useRef(false); // The field had it when it went. Someone who went on to something else stays there.
  const isRenaming = state === "renaming";
  useLayoutEffect(() => {
    if (!isRenaming && hadFocus.current) button.current?.focus();
    hadFocus.current = false;
  }, [isRenaming]);
  if (isRenaming) return <Rename column={column} pageOf={pageOf} hadFocus={hadFocus} />;
  const isOpen = takesNew(column);
  if (hasTab && !isOpen && !onMenu) return null;
  return (
    <div className={`flex items-center ${hasTab ? "pb-1" : "py-1 pr-1 pl-3.5"}`}>
      {!hasTab && <h2 className="mr-auto flex min-w-0 items-baseline gap-2 font-medium"><Status status={column.status} label={column.name} /><span className="shrink-0 text-[13px] font-normal text-faint">{many}</span></h2>}
      {hasTab && isOpen && (
        <button type="button" data-add={column.id} onClick={() => onAdd(column)} className="flex min-h-11 flex-1 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm text-muted transition-colors hover:bg-raised hover:text-fg focus-visible:-outline-offset-2">
          <Plus aria-hidden className="size-4" />Add a ticket
        </button>
      )}
      {hasTab && !isOpen && !column.off && <p className="px-3 text-sm text-faint">Last updated first</p>}
      {onMenu && (
        <button
          ref={button}
          type="button"
          data-column-menu={column.id}
          aria-label={`Actions for the column ${column.name}`}
          aria-haspopup="menu"
          aria-expanded={state === "menu"}
          onClick={(event) => onMenu(column, event.currentTarget)}
          className={`${tool} ml-auto ${state === "menu" ? "bg-raised text-fg" : ""}`}
        >
          <Ellipsis aria-hidden className="size-4" />
        </button>
      )}
      {!hasTab && isOpen && (
        <button type="button" data-add={column.id} aria-label={`Add a ticket to ${column.name}`} title={`Add a ticket to ${column.name}`} onClick={() => onAdd(column)} className={tool}>
          <Plus aria-hidden className="size-4" />
        </button>
      )}
    </div>
  );
}

/** Enter, or leaving the field, saves the name. Escape keeps the old one, and so does an empty field. */
function Rename({ column, pageOf, hadFocus }: { column: BoardColumn; pageOf: Heads["pageOf"]; hadFocus: RefObject<boolean> }) {
  const rename = renameOf(column.id);
  const now = useSyncExternalStore(onRename, rename.get);
  const field = useRef<HTMLInputElement>(null);
  const page = pageOf(column);
  const { name, why, isSaving } = now ?? { name: column.name, why: null, isSaving: false };
  useLayoutEffect(() => {
    const input = field.current!;
    rename.shown();
    if (rename.get()?.isFocused) input.focus();
    return () => {
      hadFocus.current = document.activeElement === input;
      rename.gone(page);
    };
  }, []);
  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") rename.enter(page);
    else if (event.key === "Escape") rename.cancel(page);
    else return;
    event.preventDefault();
    event.stopPropagation(); // Or the ticket beside the board closes.
  }
  return (
    <div className="px-1.5 py-1">
      <Input
        ref={field}
        data-renames=""
        aria-label={`Name of the column ${column.name}`}
        aria-invalid={why !== null}
        maxLength={100}
        value={name}
        readOnly={isSaving}
        onFocus={(event) => {
          rename.focus();
          if (name === column.name) event.target.select(); // Or the next letter would take away what was typed.
        }}
        onChange={(event) => rename.type(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => rename.leave(page)}
        className="px-2 max-md:min-h-11 md:min-h-8"
      />
      {why && <p role="alert" className="px-1 pt-1.5 pb-1 text-[13px] text-bad">{why}</p>}
    </div>
  );
}
