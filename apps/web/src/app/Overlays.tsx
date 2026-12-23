import { WORK_TYPES } from "@relay/shared";
import { useState } from "react";
import { useNavigate } from "react-router";
import Dialog from "../components/ui/Dialog";
import { Field, Input, Select } from "../components/ui/controls";
import { ErrorNote } from "../components/ui/feedback";
import { api, useApi, useWorkspace } from "./api";
import FormDialog from "./FormDialog";
import { capitalize } from "./logic";
import { WorkList } from "./parts";
import type { Project, WorkItem } from "./types";

export function SearchDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const { data, error, reload } = useApi<WorkItem[]>(`search?q=${encodeURIComponent(query)}`);
  const [shown, setShown] = useState<WorkItem[] | null>(null);
  if (data && data !== shown) setShown(data); // Keep the last results up while the next ones load.
  return (
    <Dialog title="Search" onClose={onClose}>
      <Input type="search" aria-label="Search work" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search issues, tasks, ideas and features" className="mb-4" />
      <ErrorNote message={error?.message} retry={reload} className="mb-4" />
      {shown && <WorkList items={shown} empty={query ? "No matches" : "Nothing here yet"} />}
    </Dialog>
  );
}

type CaptureProps = {
  projectId?: string;
  /** Opened from a project, which settles the project, and the type too for an issue. */
  adding?: "work" | "issue";
  onClose: () => void;
};
const captureTitles = { work: "Add work", issue: "Add issue" };

export function CaptureDialog({ projectId: first, adding, onClose }: CaptureProps) {
  const { me, refresh } = useWorkspace();
  const [chosen, setChosen] = useState(first || me.projects[0]?.id);
  const projectId = chosen || me.projects[0]?.id; // The first project can arrive while this is open.
  const [type, setType] = useState(adding === "issue" ? "issue" : adding === "work" ? "task" : "idea");
  const [title, setTitle] = useState("");
  if (!me.projects.length) {
    return (
      <Dialog title="Capture work" onClose={onClose}>
        <p className="text-sm text-muted">There's no project to save it in yet. Your agent creates one the first time it opens a repo, or you can make one with New project on Home.</p>
      </Dialog>
    );
  }
  return (
    <FormDialog
      title={adding ? captureTitles[adding] : "Capture work"}
      action="Save to inbox"
      onClose={onClose}
      save={async () => {
        await api("work", { method: "POST", body: { projectId, type, title, status: "inbox" } });
        await refresh();
      }}
    >
      <Field label="What needs to happen?"><Input required value={title} onChange={(event) => setTitle(event.target.value)} /></Field>
      {adding !== "issue" && (
        <div className="grid gap-4 sm:grid-cols-2">
          {!adding && (
            <Field label="Project">
              <Select value={projectId} onChange={(event) => setChosen(event.target.value)}>
                {me.projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
              </Select>
            </Field>
          )}
          <Field label="Type">
            <Select value={type} onChange={(event) => setType(event.target.value)}>
              {WORK_TYPES.map((item) => <option key={item} value={item}>{capitalize(item)}</option>)}
            </Select>
          </Field>
        </div>
      )}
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
