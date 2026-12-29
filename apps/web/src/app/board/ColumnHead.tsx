import { Ellipsis, Plus } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { Input } from "../../components/ui/controls";
import type { BoardColumn } from "../logic";
import { Status } from "../parts";

/** What the heads of all columns need. The same object until something in it changes. */
export type Heads = {
  onAdd: (column: BoardColumn) => void;
  /** Opens the column's own menu. Only where the columns are one team's. */
  onMenu?: (column: BoardColumn, button: HTMLElement) => void;
  /** Saves a new name. Throws when that didn't work. */
  onRename: (column: BoardColumn, name: string) => Promise<unknown>;
  /** The person is done with the name, whether it changed or not. */
  onRenamed: (column: BoardColumn) => void;
};
export type HeadState = "menu" | "renaming" | null;

type Props = {
  column: BoardColumn;
  /** How many tickets it has, in words: "4", "50+", or "3 of 14" with a filter on. */
  many: string;
  heads: Heads;
  state: HeadState;
};

const tool = "flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-faint transition-colors hover:bg-raised hover:text-fg focus-visible:-outline-offset-2 md:size-8 any-pointer-coarse:size-11";

/** A column's name, which stays while its cards scroll. */
export function ColumnHead({ column, many, heads: { onAdd, onMenu, onRename, onRenamed }, state }: Props) {
  if (state === "renaming") return <Rename column={column} onRename={onRename} onRenamed={onRenamed} />;
  return (
    <div className="flex items-center py-1 pr-1 pl-3.5">
      <h2 className="mr-auto flex min-w-0 items-baseline gap-2 font-medium"><Status status={column.status} label={column.name} /><span className="shrink-0 text-[13px] font-normal text-faint">{many}</span></h2>
      {onMenu && (
        <button
          type="button"
          data-column-menu={column.id}
          aria-label={`Actions for the column ${column.name}`}
          aria-haspopup="menu"
          aria-expanded={state === "menu"}
          onClick={(event) => onMenu(column, event.currentTarget)}
          className={`${tool} ${state === "menu" ? "bg-raised text-fg" : ""}`}
        >
          <Ellipsis aria-hidden className="size-4" />
        </button>
      )}
      {!column.off && (
        <button type="button" aria-label={`Add work to ${column.name}`} title={`Add work to ${column.name}`} onClick={() => onAdd(column)} className={tool}>
          <Plus aria-hidden className="size-4" />
        </button>
      )}
    </div>
  );
}

/** Enter, or leaving the field, saves the name. Escape keeps the old one, and so does an empty field. */
function Rename({ column, onRename, onRenamed }: { column: BoardColumn } & Pick<Heads, "onRename" | "onRenamed">) {
  const [name, setName] = useState(column.name);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const isOver = useRef(false); // The field also loses focus when it goes.
  const tried = useRef(column.name);

  function end() {
    isOver.current = true;
    onRenamed(column);
  }
  async function save() {
    const wanted = name.trim();
    if (isOver.current || isSaving) return;
    if (!wanted || wanted === column.name) return end();
    tried.current = name;
    setIsSaving(true);
    setError(null);
    try {
      await onRename(column, wanted);
      end();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Something went wrong. Try again.");
      setIsSaving(false);
    }
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") void save();
    else if (event.key === "Escape") isSaving || end();
    else return;
    event.preventDefault();
    event.stopPropagation(); // Or the ticket beside the board closes.
  }
  return (
    <div className="px-1.5 py-1">
      <Input
        autoFocus
        data-renames=""
        aria-label={`Name of the column ${column.name}`}
        aria-invalid={error !== null}
        maxLength={100}
        value={name}
        readOnly={isSaving}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={onKeyDown}
        // What was refused isn't sent again as it is.
        onBlur={() => (error === null || name !== tried.current) && void save()}
        className="px-2 max-md:min-h-11 md:min-h-8"
      />
      {error && <p role="alert" className="px-1 pt-1.5 pb-1 text-[13px] text-bad">{error}</p>}
    </div>
  );
}
