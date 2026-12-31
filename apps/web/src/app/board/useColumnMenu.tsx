// A column's own menu: hiding it for everyone, its name, and a column after it. As in the team's settings, everyone may do
// that, a Triage that is off can't be shown, and no status loses its last column here, as nothing is deleted.
import { COLUMN_NAMES } from "@relay/shared";
import { Eye, EyeOff, Pencil, Plus } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type RefObject, type SetStateAction } from "react";
import { Field, Input } from "../../components/ui/controls";
import { api, useWorkspace } from "../api";
import FormDialog from "../FormDialog";
import type { BoardColumn } from "../logic";
import { useMessage } from "../Message";
import { beside, isSavedNow, notSaved } from "../messages";
import type { Column } from "../types";
import type { Heads, HeadState } from "./ColumnHead";
import { Menu, type Anchor, type Item } from "./Menu";
import { dropNames, onRename, openNames, renameOf, type RenamePage } from "./renames";

type Options = {
  root: RefObject<HTMLElement | null>;
  columns: BoardColumn[];
  /** Whose columns these are. Without it they are statuses, and have no menu. */
  teamId?: string;
  onAdd: Heads["onAdd"];
  onBusy: (busy: boolean) => void;
  /** The hidden columns that are shown for now. */
  setOpened: Dispatch<SetStateAction<string[]>>;
};

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : "Something went wrong. Try again.");

export function useColumnMenu({ root, columns, teamId, onAdd, onBusy, setOpened }: Options) {
  const { refresh } = useWorkspace();
  const say = useMessage();
  const [menu, setMenu] = useState<{ id: string; at: Anchor } | null>(null);
  const open = useSyncExternalStore(onRename, openNames);
  const [before, setBefore] = useState<BoardColumn | null>(null); // The one that a new column goes after.
  const [turned, setTurned] = useState<{ id: string; hidden: boolean } | null>(null); // Until the board shows it.
  const buttonOf = (id: string) => root.current?.querySelector<HTMLElement>(`[data-column-menu="${CSS.escape(id)}"]`);

  const actions = {
    onAdd,
    onMenu(column: BoardColumn, button: HTMLElement) {
      const { right, top, bottom } = button.getBoundingClientRect();
      onBusy(true);
      setMenu({ id: column.id, at: { right, top, bottom } });
    },
    pageOf: ({ id }: Pick<BoardColumn, "id">): RenamePage => ({
      async save(name) {
        await api(`columns/${id}`, { method: "PATCH", body: { name } });
        await refresh();
      },
      onFailed: (text) => say(notSaved(`name ${id}`, text)),
      onFine: () => say(isSavedNow(`name ${id}`)),
    }),
  };
  const now = useRef(actions);
  now.current = actions;
  const canChange = teamId !== undefined;
  const heads = useMemo<Heads>(
    () => ({
      onAdd: (column) => now.current.onAdd(column),
      pageOf: (column) => now.current.pageOf(column),
      ...(canChange && { onMenu: (column: BoardColumn, button: HTMLElement) => now.current.onMenu(column, button) }),
    }),
    [canChange],
  );

  useEffect(() => {
    columns.forEach((column) => renameOf(column.id).arrived(column.name, now.current.pageOf(column)));
    if (teamId) dropNames(teamId, columns.map(({ id }) => id), (id) => now.current.pageOf({ id }));
  }, [columns]);

  async function turn({ id, name }: BoardColumn, hidden: boolean) {
    try {
      await api(`columns/${id}`, { method: "PATCH", body: { hidden } });
    } catch (cause) {
      return say(beside({ problem: `${name} wasn't ${hidden ? "hidden" : "shown"}. ${reasonOf(cause)}` }));
    }
    setTurned({ id, hidden });
    say(beside({ text: hidden ? `${name} is hidden for everyone.` : `${name} shows for everyone.` }));
    await refresh();
  }
  function rename(column: BoardColumn) {
    renameOf(column.id).open(column.name, teamId!);
    actions.pageOf(column).onFine(); // The field says it now.
  }
  // Its button goes with a column that gets hidden, and then its name under "Hidden" has the focus.
  useLayoutEffect(() => {
    const column = turned && columns.find(({ id }) => id === turned.id);
    if (!column || column.hidden !== turned.hidden) return;
    setTurned(null);
    setOpened((ids) => ids.filter((id) => id !== column.id));
    const active = document.activeElement;
    if (active !== document.body && active !== buttonOf(column.id)) return;
    const place = column.hidden ? root.current?.querySelector<HTMLElement>(`button[data-drop="${CSS.escape(column.id)}"]`) : buttonOf(column.id);
    place?.focus({ preventScroll: true });
    // Someone who used a mouse keeps the part of the board that they were looking at.
    if (!column.hidden || place?.matches(":focus-visible")) place?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  const column = menu && columns.find(({ id }) => id === menu.id);
  const items: Item<never>[] = column
    ? [
        ...(column.off ? [] : [{ key: "hide", label: column.hidden ? "Show for everyone" : "Hide for everyone", icon: column.hidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />, run: () => void turn(column, !column.hidden) }]),
        { key: "rename", label: "Rename", icon: <Pencil className="size-4" />, run: () => rename(column) },
        ...(column.off ? [] : [{ key: "add", label: "Add column after", icon: <Plus className="size-4" />, run: () => setBefore(column) }]),
      ]
    : [];
  return {
    heads,
    stateOf: (id: string): HeadState => (open.split(" ").includes(id) ? "renaming" : menu?.id === id ? "menu" : null),
    /** The menu or the dialog, when one is open. */
    opened: (
      <>
        {menu && column && (
          <Menu
            label={() => column.name}
            lists={{ all: items } as Record<"all", Item<never>[]>}
            titles={{}}
            start="all"
            at={menu.at}
            onClose={() => {
              onBusy(false);
              setMenu(null);
              buttonOf(column.id)?.focus({ preventScroll: true });
            }}
          />
        )}
        {before && teamId && <AddAfter column={before} columns={columns} teamId={teamId} onClose={() => setBefore(null)} />}
      </>
    ),
  };
}

function AddAfter({ column, columns, teamId, onClose }: { column: BoardColumn; columns: BoardColumn[]; teamId: string; onClose: () => void }) {
  const { refresh } = useWorkspace();
  const say = useMessage();
  const id = useId();
  const [name, setName] = useState("");
  const status = COLUMN_NAMES[column.status];
  return (
    <FormDialog
      title={`Add a column after ${column.name}`}
      action="Add column"
      onClose={onClose}
      save={async () => {
        const same = columns.filter((one) => one.status === column.status);
        const position = same.findIndex((one) => one.id === column.id) + 1;
        const added = await api<Column>(`teams/${teamId}/columns`, { method: "POST", body: { name, status: column.status } });
        // It comes after all others that count as the same.
        if (position < same.length) {
          await api(`columns/${added.id}`, { method: "PATCH", body: { position } }).catch((cause) => say(beside({ problem: `${added.name} was added after ${same.at(-1)!.name}. ${reasonOf(cause)}` })));
        }
        await refresh();
      }}
    >
      <Field label="Name"><Input required maxLength={100} aria-describedby={`${id}-status`} value={name} onChange={(event) => setName(event.target.value)} placeholder="In review" /></Field>
      <p id={`${id}-status`} className="text-[13px] text-muted">It counts as {status}. Agents see its tickets as this.</p>
    </FormDialog>
  );
}
