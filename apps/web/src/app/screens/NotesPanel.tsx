import { useState } from "react";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/controls";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { api, useAction, useApi, useReloadOn } from "../api";
import { matchesWords } from "../../lib/text-match";
import { ago, noteByline, repoFields, repoQuery } from "../logic";
import { EntryCard, EntryDialog } from "../entries";
import type { NoteRow, Revision } from "../types";
import { HistoryDialog } from "./HistoryDialog";

/** A repo's notes, the workspace's, or with `topicId` a topic's. */
export function NotesPanel({ repoId, topicId, refresh, onChanged }: { repoId?: string; topicId?: string; refresh?: number; onChanged?: () => void }) {
  const [showRemoved, setShowRemoved] = useState(false);
  const [history, setHistory] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const query = `notes${topicId ? `?topicId=${topicId}` : repoId ? `?${repoQuery(repoId)}` : ""}`;
  const list = useApi<NoteRow[]>(showRemoved ? `${query}${topicId || repoId ? "&" : "?"}removed=1` : query);
  useReloadOn(refresh, list.reload);
  const action = useAction();
  // A topic can hold hundreds of notes. Without the box, what was typed in it no longer counts.
  const searchable = Boolean(topicId) && (list.data?.length ?? 0) > 20;
  const shown = searchable ? list.data?.filter((note) => matchesWords(search, `${note.title}\n${note.body}`)) : list.data;
  const reloadAll = async () => {
    onChanged?.();
    if (!onChanged) await list.reload();
  };
  const [editing, setEditing] = useState<NoteRow | "new" | null>(null);
  const save = async (change: Record<string, string>, workspaceId: string) => {
    if (editing === "new") await api("notes", { method: "POST", workspaceId, body: topicId ? { ...change, topicId } : { ...change, ...repoFields(repoId) } });
    else if (editing) await api(`notes/${editing.id}`, { method: "PATCH", body: change });
    setSearch(""); // The saved note may not match what was searched for, and hiding it would read as a failed save.
    if (showRemoved) setShowRemoved(false); // A new note wouldn't show among the removed ones. This loads the list too.
    else await list.reload();
    onChanged?.();
  };
  const remove = (note: NoteRow) => action.run(async () => {
    await api(`notes/${note.id}`, { method: "DELETE", body: {} });
    await reloadAll();
  });
  const restore = (note: NoteRow) => action.run(async () => {
    const revisions = await api<Revision[]>(`revisions?entityType=note&entityId=${note.id}`);
    const last = revisions.find((revision) => revision.action === "remove");
    if (!last) throw new Error("There's nothing to restore for this note.");
    await api(`revisions/${last.id}/restore`, { method: "POST" });
    await reloadAll();
  });
  return (
    <section className="min-w-0">
      <div className="mb-4 flex items-start justify-between gap-4">
        <div><h2 className="font-medium">Notes</h2><p className="mt-1 text-sm text-muted">{topicId ? "What agents and people learned about this subject." : `What agents and people wrote down ${repoId ? "in this repo" : "for every repo"}.`}</p></div>
        <div className="flex gap-2">
          <Button kind="quiet" aria-pressed={showRemoved} onClick={() => setShowRemoved(!showRemoved)}>{showRemoved ? "Hide removed" : "Removed"}</Button>
          <Button kind="quiet" onClick={() => setEditing("new")}>Add note</Button>
        </div>
      </div>
      <ErrorNote message={action.error} className="mb-4" />
      <ErrorNote message={list.error?.message} retry={list.reload} className="mb-4" />
      {searchable && <Input type="search" aria-label="Search these notes" placeholder="Search these notes" className="mb-4" value={search} onChange={(event) => setSearch(event.target.value)} />}
      {!list.data && !list.error && <Loading what="notes" />}
      {list.data && !list.data.length && <p className="rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">{showRemoved ? "No removed notes" : "No notes yet"}</p>}
      {!!list.data?.length && !shown?.length && <p className="rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">Nothing matches</p>}
      <div className="grid gap-4">
        {shown?.map((note) => (
          <EntryCard key={note.id} entry={note} note={`${noteByline(note)} · ${ago(note.updatedAt)}`}>
            <Button kind="quiet" onClick={() => setHistory(note.id)}>History</Button>
            {showRemoved ? (
              <Button kind="quiet" disabled={action.busy} onClick={() => restore(note)}>Restore</Button>
            ) : (
              <>
                <Button kind="quiet" disabled={action.busy} onClick={() => remove(note)}>Remove</Button>
                <Button kind="quiet" aria-label={`Edit ${note.title}`} onClick={() => setEditing(note)}>Edit</Button>
              </>
            )}
          </EntryCard>
        ))}
      </div>
      {editing && <EntryDialog title={editing === "new" ? "Add note" : "Edit note"} label="The fact a later session would need" entry={editing === "new" ? undefined : editing} save={save} onClose={() => setEditing(null)} />}
      {history && <HistoryDialog entityType="note" entityId={history} place={list.data?.find((note) => note.id === history)} onClose={() => setHistory(null)} onRestored={() => void reloadAll()} />}
    </section>
  );
}
