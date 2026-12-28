import { COLUMN_NAMES, WORK_STATUSES, WORK_TYPES, type WorkStatus } from "@relay/shared";
import { useId, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Button } from "../components/ui/Button";
import Dialog from "../components/ui/Dialog";
import { Field, Input, Select } from "../components/ui/controls";
import { ErrorNote } from "../components/ui/feedback";
import { api, useApi, useWorkspace } from "./api";
import FormDialog from "./FormDialog";
import { capitalize, workPath } from "./logic";
import { WorkList } from "./parts";
import type { Project, WorkItem } from "./types";

export function SearchDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const { data, error, reload } = useApi<WorkItem[]>(`search?q=${encodeURIComponent(query)}`);
  const [shown, setShown] = useState<WorkItem[] | null>(null);
  if (data && data !== shown) setShown(data); // Keep the last results up while the next ones load.
  return (
    <Dialog title="Search" onClose={onClose}>
      <Input type="search" aria-label="Search work" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search open work or type a number" className="mb-4" />
      <ErrorNote message={error?.message} retry={reload} className="mb-4" />
      {shown && <WorkList items={shown} empty={query ? "No open work matches. Type a ticket's number to find a finished one." : "No open work yet"} />}
    </Dialog>
  );
}

type CaptureProps = {
  projectId?: string;
  /** Opened from a project, which settles the project, and the type too for an issue. */
  adding?: "work" | "issue";
  /** The column it was opened from. */
  status?: WorkStatus;
  onClose: () => void;
};
const captureTitles = { work: "Add work", issue: "Add issue" };

export function CaptureDialog({ projectId: first, adding, status: column = "backlog", onClose }: CaptureProps) {
  const { me, refresh } = useWorkspace();
  const [chosen, setChosen] = useState(first || me.projects[0]?.id);
  const projectId = chosen || me.projects[0]?.id; // The first project can arrive while this is open.
  const [type, setType] = useState(adding === "issue" ? "issue" : adding === "work" ? "task" : "idea");
  const [status, setStatus] = useState(column);
  const [title, setTitle] = useState("");
  const [saved, setSaved] = useState<WorkItem | null>(null);
  const savedId = useId();
  const heading = adding ? captureTitles[adding] : "Capture work";
  if (saved) {
    return (
      <Dialog title={heading} onClose={onClose}>
        <p id={savedId} className="text-sm break-words">Saved as <Link to={workPath(saved)} className="underline underline-offset-4">{saved.number ?? saved.title}</Link></p>
        <div data-first className="mt-6 flex justify-end"><Button aria-describedby={savedId} onClick={onClose}>Done</Button></div>
      </Dialog>
    );
  }
  if (!me.projects.length) {
    return (
      <Dialog title="Capture work" onClose={onClose}>
        <p className="text-sm text-muted">There's no project to save it in yet. Your agent creates one the first time it opens a repo, or you can make one with New project on Home.</p>
      </Dialog>
    );
  }
  return (
    <FormDialog
      stay
      title={heading}
      action={`Save to ${COLUMN_NAMES[status]}`}
      onClose={onClose}
      save={async () => {
        setSaved(await api<WorkItem>("work", { method: "POST", body: { projectId, type, title, status } }));
        await refresh();
      }}
    >
      <Field label="What needs to happen?"><Input required value={title} onChange={(event) => setTitle(event.target.value)} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        {!adding && (
          <Field label="Project">
            <Select value={projectId} onChange={(event) => setChosen(event.target.value)}>
              {me.projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </Select>
          </Field>
        )}
        {adding !== "issue" && (
          <Field label="Type">
            <Select value={type} onChange={(event) => setType(event.target.value)}>
              {WORK_TYPES.map((item) => <option key={item} value={item}>{capitalize(item)}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Column">
          <Select value={status} onChange={(event) => setStatus(event.target.value as WorkStatus)}>
            {WORK_STATUSES.map((item) => <option key={item} value={item}>{COLUMN_NAMES[item]}</option>)}
          </Select>
        </Field>
      </div>
    </FormDialog>
  );
}

export function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const { refresh } = useWorkspace();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  return (
    <FormDialog
      title="New project"
      action="Create project"
      onClose={onClose}
      save={async () => {
        const project = await api<Project>("projects", { method: "POST", body: { name } });
        await refresh();
        navigate(`/app/projects/${project.slug}`);
      }}
    >
      <Field label="Name"><Input required value={name} onChange={(event) => setName(event.target.value)} /></Field>
    </FormDialog>
  );
}
