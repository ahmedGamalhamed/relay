// The board of a team or a repo, and what its page needs around it.
import { PRIORITIES, WORK_TYPES } from "@relay/shared";
import { Plus } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Select } from "../components/ui/controls";
import { api, useAction, useApi, useWorkspace } from "./api";
import { capitalize, columnOn, droppedOn, howMany, inColumns, latestOf, mergeLabel, whyEmpty, workPath, type BoardColumn, type closedOf } from "./logic";
import { Named, Status, useWho, Verdict, WorkList } from "./parts";
import type { WorkItem } from "./types";

/** The data of a page with a board, and the moves on it. New data waits while a card is dragged or saved. */
export function useBoard<T extends { items: WorkItem[] }>(path: string) {
  const { refresh } = useWorkspace();
  const [dragging, setDragging] = useState<string | null>(null);
  const [saving, setSaving] = useState(0); // Moves on their way. A second card can be dropped before the first is saved.
  const { data, error, reload, setData } = useApi<T>(path, { live: true, paused: dragging !== null || saving > 0 });
  const move = useAction();
  async function onMove(item: WorkItem, column: BoardColumn) {
    const { card, change } = droppedOn(item, column);
    setData({ ...data!, items: data!.items.map((entry) => (entry.id === item.id ? card : entry)) });
    setSaving((n) => n + 1);
    const saved = await move.run(() => api(`work/${item.id}`, { method: "PATCH", body: change }));
    setSaving((n) => n - 1);
    if (saved) await refresh();
    else await reload();
  }
  return { data, error, reload, dragging, onDrag: setDragging, onMove, moveError: move.error && `That wasn't moved. ${move.error}` };
}

export type Filter = { type: string; priority: string; assignee: string };
export const NO_FILTER: Filter = { type: "", priority: "", assignee: "" };

export const passes = (item: WorkItem, { type, priority, assignee }: Filter) =>
  (!type || item.type === type) &&
  (!priority || item.priority === priority || item.severity === priority) &&
  (!assignee || (assignee === "none" ? !item.assigneeId : item.assigneeId === assignee));

export function Filters({ filter, onChange, issuesOnly, children }: { filter: Filter; onChange: (filter: Filter) => void; issuesOnly?: boolean; children: ReactNode }) {
  const { me } = useWorkspace();
  return (
    <div className="mb-5 flex flex-wrap gap-2">
      {!issuesOnly && (
        <Select aria-label="Type" className="w-auto!" value={filter.type} onChange={(event) => onChange({ ...filter, type: event.target.value })}>
          <option value="">All types</option>
          {WORK_TYPES.map((type) => <option key={type} value={type}>{capitalize(type)}</option>)}
        </Select>
      )}
      <Select aria-label="Priority" className="w-auto!" value={filter.priority} onChange={(event) => onChange({ ...filter, priority: event.target.value })}>
        <option value="">Any priority</option>
        {PRIORITIES.map((priority) => <option key={priority} value={priority}>{capitalize(priority)}</option>)}
      </Select>
      <Select aria-label="Assignee" className="w-auto! max-w-[200px]" value={filter.assignee} onChange={(event) => onChange({ ...filter, assignee: event.target.value })}>
        <option value="">Anyone</option>
        <option value="none">Unassigned</option>
        {me.members.map((member) => member.user && <option key={member.id} value={member.user.id}>{member.user.name}</option>)}
      </Select>
      {children}
    </div>
  );
}

type BoardProps = {
  columns: BoardColumn[];
  items: WorkItem[];
  all: WorkItem[]; // also those that the filters hide
  closed: ReturnType<typeof closedOf>;
  dragging: string | null;
  onDrag: (id: string | null) => void;
  onMove: (item: WorkItem, column: BoardColumn) => void;
  onAdd: (column: BoardColumn) => void;
};

export function Board({ columns, items, all, closed, dragging, onDrag, onMove, onAdd }: BoardProps) {
  const who = useWho();
  const [over, setOver] = useState<string | null>(null);
  const stop = () => {
    onDrag(null);
    setOver(null);
  };
  // A board that goes in the middle of a drag never hears that it ended.
  useEffect(() => () => onDrag(null), [onDrag]);
  const lists = inColumns(columns, items);
  const shown = lists.filter(({ column }) => !column.hidden);
  /** What to say of a column that the page has only the latest tickets of. */
  const latest = ({ id }: BoardColumn, many: number) => closed[id] && latestOf({ shown: many, ...closed[id] });
  return (
    <>
      <div role="region" aria-label="Board" tabIndex={0} className="-mx-5 overflow-x-auto px-5 pb-4 [scrollbar-width:thin] lg:-mx-9 lg:px-9">
        {!shown.length && <p className="rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">Every column is hidden</p>}
        {!!shown.length && (
          <div className="grid min-h-[420px] w-max min-w-full auto-cols-[minmax(232px,1fr)] grid-flow-col divide-x divide-line rounded-xl border border-line bg-surface">
            {shown.map(({ column, items: cards }) => {
              const partly = latest(column, cards.length);
              return (
                <section
                  key={column.id}
                  className={`w-0 min-w-full p-3 transition-colors first:rounded-l-xl last:rounded-r-xl ${over === column.id ? "bg-raised" : ""}`}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setOver(column.id);
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    const id = event.dataTransfer.getData("text/plain") || dragging;
                    stop();
                    const item = items.find((entry) => entry.id === id);
                    if (item && columnOn(item, columns)?.id !== column.id) onMove(item, column);
                  }}
                >
                  <div className="flex items-center justify-between gap-2 pl-1">
                    <h2 className="flex min-w-0 items-center gap-2 font-medium"><Status status={column.status} label={column.name} /><span className="text-sm font-normal text-faint">{cards.length}</span></h2>
                    <button type="button" aria-label={`Add work to ${column.name}`} onClick={() => onAdd(column)} className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-faint transition-colors hover:bg-raised hover:text-fg"><Plus aria-hidden className="size-4" /></button>
                  </div>
                  {partly && <p className="px-1 text-xs text-faint">{capitalize(partly)}</p>}
                  <div className="mt-2 grid gap-2">
                    {cards.map((item) => (
                      <Link
                        key={item.id}
                        to={workPath(item)}
                        draggable
                        onDragStart={(event) => {
                          event.dataTransfer.setData("text/plain", item.id);
                          event.dataTransfer.effectAllowed = "move";
                          onDrag(item.id);
                        }}
                        onDragEnd={stop}
                        className={`block min-w-0 cursor-grab rounded-lg border border-line bg-raised p-3 transition hover:border-faint ${dragging === item.id ? "opacity-50" : ""}`}
                      >
                        <span className="block text-xs break-words text-faint">{[capitalize(item.type), item.priority || item.severity || "medium", mergeLabel(item)].filter(Boolean).join(" · ")}</span>
                        <span className="mt-1 block text-sm leading-snug font-medium break-words"><Named item={item} /></span>
                        <Verdict item={item} className="mt-1 block text-xs" />
                        {item.latestHandoff && <span className="mt-2 line-clamp-3 text-[13px] leading-snug break-words text-muted">{item.latestHandoff.nextAction ? `Next: ${item.latestHandoff.nextAction}` : item.latestHandoff.summary}</span>}
                        <span className="mt-2.5 block truncate text-xs text-faint">{[who(item), item.lastSession?.machine].filter(Boolean).join(" · ")}</span>
                      </Link>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
      <Hidden lists={lists.filter(({ column }) => column.hidden)} all={inColumns(columns, all)} closed={closed} latest={latest} />
    </>
  );
}

type HiddenProps = Pick<BoardProps, "closed"> & {
  lists: ReturnType<typeof inColumns<WorkItem>>;
  all: ReturnType<typeof inColumns<WorkItem>>;
  latest: (column: BoardColumn, many: number) => string | null | undefined;
};

/** The hidden columns with how many tickets each has, so that none is lost. Choosing one lists them. */
function Hidden({ lists, all, closed, latest }: HiddenProps) {
  const [chosen, setChosen] = useState<string | null>(null);
  const open = lists.find(({ column }) => column.id === chosen);
  const partly = open && latest(open.column, open.items.length);
  // Not "No tickets" when a filter hides them, or when the ones it has are too old to be here.
  const empty = whyEmpty(all.find(({ column }) => column.id === chosen)?.items.length ?? 0, open && closed[open.column.id]);
  if (!lists.length) return null;
  return (
    <section aria-label="Hidden columns" className="mt-1">
      <div className="flex flex-wrap items-center gap-1 text-sm text-muted">
        <span className="mr-1">Hidden:</span>
        {lists.map(({ column, items }) => (
          <button key={column.id} type="button" aria-expanded={column.id === chosen} onClick={() => setChosen(column.id === chosen ? null : column.id)}
            className={`min-h-11 max-w-full cursor-pointer rounded-lg px-2.5 text-left break-words transition-colors hover:bg-raised hover:text-fg lg:min-h-9 ${column.id === chosen ? "bg-raised text-fg" : ""}`}>
            {column.name} <span className="text-faint">{howMany(items.length, closed[column.id])}</span>
          </button>
        ))}
      </div>
      {open && (
        <div className="mt-2">
          <WorkList items={open.items} empty={empty} />
          {partly && <p className="mt-3 text-[13px] text-muted">{capitalize(partly)}</p>}
        </div>
      )}
    </section>
  );
}
