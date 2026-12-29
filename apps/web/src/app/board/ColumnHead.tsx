import { Plus } from "lucide-react";
import type { BoardColumn } from "../logic";
import { Status } from "../parts";

type Props = {
  column: BoardColumn;
  /** How many tickets it has, in words: "4", "50+", or "3 of 14" with a filter on. */
  many: string;
  onAdd: (column: BoardColumn) => void;
};

/** A column's name, which stays while its cards scroll. */
export function ColumnHead({ column, many, onAdd }: Props) {
  return (
    <div className="flex items-center gap-2 py-1 pr-1 pl-3.5">
      <h2 className="mr-auto flex min-w-0 items-baseline gap-2 font-medium"><Status status={column.status} label={column.name} /><span className="shrink-0 text-[13px] font-normal text-faint">{many}</span></h2>
      {!column.off && (
        <button type="button" aria-label={`Add work to ${column.name}`} title={`Add work to ${column.name}`} onClick={() => onAdd(column)} className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-faint transition-colors hover:bg-raised hover:text-fg md:size-9">
          <Plus aria-hidden className="size-4" />
        </button>
      )}
    </div>
  );
}
