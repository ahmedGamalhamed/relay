import { useState } from "react";
import { Button } from "../../components/ui/Button";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { Input, Textarea } from "../../components/ui/controls";
import { api, useAction, useApi, useReloadOn } from "../api";
import { ago } from "../logic";
import { SavedText } from "../parts";
import type { NoteRow, Revision } from "../types";
import { HistoryDialog } from "./HistoryDialog";

const who = (note: NoteRow) =>
  `${note.agent ?? note.updatedBy ?? "someone"}${note.machine ? ` on ${note.machine}` : ""} · ${ago(note.updatedAt)}`;

export function NotesPanel({ projectId, refresh, onChanged }: { projectId?: string; refresh?: number; onChanged?: () => void }) {
  const [showRemoved, setShowRemoved] = useState(false);
  const [history, setHistory] = useState<string | null>(null);
  const query = `notes${projectId ? `?projectId=${projectId}` : ""}`;
  const list = useApi<NoteRow[]>(showRemoved ? `${query}${projectId ? "&" : "?"}removed=1` : query);
  useReloadOn(refresh, list.reload);
  const action = useAction();
  const reloadAll = async () => {
    onChanged?.();
    if (!onChanged) await list.reload();
  };
  const [draft, setDraft] = useState<{ title: string; body: string } | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const saveDraft = async () => {
    if (!draft?.title.trim()) return setDraftError("Give the note a title.");
    setDraftError(null);
    const saved = await action.run(async () => {
      await api("notes", { method: "POST", body: { title: draft.title.trim(), body: draft.body, projectId: projectId || null } });
      await reloadAll();
    });
    if (saved) setDraft(null);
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
        <div><h2 className="font-medium">Notes</h2><p className="mt-1 text-sm text-muted">What agents and people wrote down {projectId ? "in this project" : "for every project"}.</p></div>
        <div className="flex gap-2">
          <Button kind="quiet" aria-pressed={showRemoved} onClick={() => setShowRemoved(!showRemoved)}>{showRemoved ? "Hide removed" : "Removed"}</Button>
          <Button kind="quiet" disabled={action.busy || !!draft} onClick={() => { setDraft({ title: "", body: "" }); setDraftError(null); }}>Add note</Button>
        </div>
      </div>
      <ErrorNote message={action.error} className="mb-4" />
      <ErrorNote message={list.error?.message} retry={list.reload} className="mb-4" />
      {!list.data && !list.error && <Loading what="notes" />}
      {list.data && !list.data.length && <p className="rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">{showRemoved ? "No removed notes" : "No notes yet"}</p>}
      {draft && (
        <div className="mb-4 grid gap-3 rounded-xl border border-line bg-surface p-4">
          <Input aria-label="Title" placeholder="Title" autoFocus value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
          <Textarea aria-label="Note" placeholder="The fact a later session would need" value={draft.body} onChange={(event) => setDraft({ ...draft, body: event.target.value })} />
          {draftError && <p role="alert" className="text-sm text-bad">{draftError}</p>}
          <div className="flex gap-2">
            <Button disabled={action.busy} onClick={() => void saveDraft()}>Save</Button>
            <Button kind="quiet" disabled={action.busy} onClick={() => { setDraft(null); setDraftError(null); }}>Cancel</Button>
          </div>
        </div>
      )}
      <div className="grid gap-4">
        {list.data?.map((note) => {
          const save = async (change: Record<string, string>) => {
            await api(`notes/${note.id}`, { method: "PATCH", body: change });
            onChanged?.();
          };
          return (
            <div key={note.id} className="grid gap-3 rounded-xl border border-line bg-surface p-4">
              {showRemoved ? (
                <>
                  <p className="font-medium break-words">{note.title}</p>
                  <p className="text-sm break-words whitespace-pre-wrap text-muted">{note.body}</p>
                </>
              ) : (
                <>
                  <SavedText name="title" label="Title" value={note.title} save={save} />
                  <SavedText name="body" label="Note" value={note.body} multiline save={save} />
                </>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[13px] text-faint">{who(note)}</p>
                <div className="flex gap-2">
                  <Button kind="quiet" onClick={() => setHistory(note.id)}>History</Button>
                  {showRemoved
                    ? <Button kind="quiet" disabled={action.busy} onClick={() => restore(note)}>Restore</Button>
                    : <Button kind="quiet" disabled={action.busy} onClick={() => remove(note)}>Remove</Button>}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {history && <HistoryDialog entityType="note" entityId={history} onClose={() => setHistory(null)} onRestored={() => void reloadAll()} />}
    </section>
  );
}
