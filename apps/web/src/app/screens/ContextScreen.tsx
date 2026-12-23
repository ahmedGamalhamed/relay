import { useState } from "react";
import { Button } from "../../components/ui/Button";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { api, useApi, useReloadOn } from "../api";
import { EntryCard, EntryDialog } from "../entries";
import { PageHead } from "../parts";
import type { Page } from "../types";
import { HistoryDialog } from "./HistoryDialog";
import { NotesPanel } from "./NotesPanel";
import { RecentChanges } from "./RecentChanges";

const kinds = {
  context: { title: "Context", add: "Add page", edit: "Edit page", body: "What agents should know" },
  rules: { title: "Rules", add: "Add rule", edit: "Edit rule", body: "What agents must do" },
};

function NoteList({ kind, hint, projectId, refresh, onChanged }: { kind: keyof typeof kinds; hint: string; projectId?: string; refresh?: number; onChanged?: () => void }) {
  const [history, setHistory] = useState<string | null>(null);
  const [editing, setEditing] = useState<Page | "new" | null>(null);
  const words = kinds[kind];
  const { data, error, reload } = useApi<Page[]>(`${kind}${projectId ? `?projectId=${projectId}` : ""}`);
  useReloadOn(refresh, reload);
  const save = async (change: Record<string, string>) => {
    if (editing === "new") await api(kind, { method: "POST", body: { ...change, projectId: projectId || null } });
    else if (editing) await api(`${kind}/${editing.id}`, { method: "PATCH", body: change });
    await reload();
    onChanged?.();
  };
  return (
    <section className="min-w-0">
      <div className="mb-4 flex items-start justify-between gap-4">
        <div><h2 className="font-medium">{words.title}</h2><p className="mt-1 text-sm text-muted">{hint}</p></div>
        <Button kind="quiet" onClick={() => setEditing("new")}>{words.add}</Button>
      </div>
      <ErrorNote message={error?.message} retry={reload} className="mb-4" />
      {!data && !error && <Loading what={words.title.toLowerCase()} />}
      {data && !data.length && <p className="rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">Nothing here yet</p>}
      <div className="grid gap-4">
        {data?.map((page) => (
          <EntryCard key={page.id} entry={page}>
            <Button kind="quiet" onClick={() => setHistory(page.id)}>History</Button>
            <Button kind="quiet" aria-label={`Edit ${page.title}`} onClick={() => setEditing(page)}>Edit</Button>
          </EntryCard>
        ))}
      </div>
      {editing && <EntryDialog title={editing === "new" ? words.add : words.edit} label={words.body} entry={editing === "new" ? undefined : editing} save={save} onClose={() => setEditing(null)} />}
      {history && (
        <HistoryDialog entityType={kind === "rules" ? "rule" : "context"} entityId={history} onClose={() => setHistory(null)}
          onRestored={() => { void reload(); onChanged?.(); }} />
      )}
    </section>
  );
}

export function ContextAndRules({ projectId, refresh, onChanged }: { projectId?: string; refresh?: number; onChanged?: () => void }) {
  const where = projectId ? "this project" : "every project";
  return (
    <div className="grid items-start gap-10 xl:grid-cols-2">
      <NoteList kind="context" hint={`What agents should know about ${where}.`} projectId={projectId} refresh={refresh} onChanged={onChanged} />
      <NoteList kind="rules" hint={`What agents must follow in ${where}.`} projectId={projectId} refresh={refresh} onChanged={onChanged} />
    </div>
  );
}

export default function ContextScreen() {
  const [tick, setTick] = useState(0);
  const changed = () => setTick((n) => n + 1);
  return (
    <>
      <PageHead title="Context and rules" note="Every agent gets these with its task, in all your projects." />
      <ContextAndRules refresh={tick} onChanged={changed} />
      <div className="mt-10"><NotesPanel refresh={tick} onChanged={changed} /></div>
      <RecentChanges refresh={tick} onChanged={changed} />
    </>
  );
}
