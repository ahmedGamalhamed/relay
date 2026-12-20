import { Button } from "../../components/ui/Button";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { api, useAction, useApi } from "../api";
import { PageHead, SavedText } from "../parts";
import type { Note } from "../types";

const kinds = {
  context: { title: "Context", add: "Add page", first: "New context", body: "What agents should know" },
  rules: { title: "Rules", add: "Add rule", first: "New rule", body: "What agents must do" },
};

function NoteList({ kind, hint, projectId }: { kind: keyof typeof kinds; hint: string; projectId?: string }) {
  const words = kinds[kind];
  const { data, error, reload } = useApi<Note[]>(`${kind}${projectId ? `?projectId=${projectId}` : ""}`);
  const create = useAction();
  const add = () =>
    create.run(async () => {
      await api(kind, { method: "POST", body: { title: words.first, body: "", projectId: projectId || null } });
      await reload();
    });
  return (
    <section className="min-w-0">
      <div className="mb-4 flex items-start justify-between gap-4">
        <div><h2 className="font-medium">{words.title}</h2><p className="mt-1 text-sm text-muted">{hint}</p></div>
        <Button kind="quiet" disabled={create.busy} onClick={add}>{words.add}</Button>
      </div>
      <ErrorNote message={create.error} className="mb-4" />
      <ErrorNote message={error?.message} retry={reload} className="mb-4" />
      {!data && !error && <Loading what={words.title.toLowerCase()} />}
      {data && !data.length && <p className="rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">Nothing here yet</p>}
      <div className="grid gap-4">
        {data?.map((note) => {
          const save = (change: Record<string, string>) => api(`${kind}/${note.id}`, { method: "PATCH", body: change });
          return (
            <div key={note.id} className="grid gap-4 rounded-xl border border-line bg-surface p-4">
              <SavedText name="title" label="Title" value={note.title} save={save} />
              <SavedText name="body" label={words.body} value={note.body} multiline save={save} />
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function Notes({ projectId }: { projectId?: string }) {
  const where = projectId ? "this project" : "every project";
  return (
    <div className="grid items-start gap-10 xl:grid-cols-2">
      <NoteList kind="context" hint={`What agents should know about ${where}.`} projectId={projectId} />
      <NoteList kind="rules" hint={`What agents must follow in ${where}.`} projectId={projectId} />
    </div>
  );
}

export default function ContextScreen() {
  return (
    <>
      <PageHead title="Context and rules" note="Every agent gets these with its task, in all your projects. Changes save when you leave a field." />
      <Notes />
    </>
  );
}
