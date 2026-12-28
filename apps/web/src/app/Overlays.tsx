import { WORK_TYPES } from "@relay/shared";
import { useId, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Button } from "../components/ui/Button";
import Dialog from "../components/ui/Dialog";
import { Field, Input, Select } from "../components/ui/controls";
import { ErrorNote } from "../components/ui/feedback";
import { api, useApi, useWorkspace } from "./api";
import FormDialog from "./FormDialog";
import { boardColumns, capitalize, columnChange, newTicketColumn, newTicketTeam, workPath, type BoardColumn } from "./logic";
import { WorkList } from "./parts";
import type { Repo, WorkItem } from "./types";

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
  /** What is on screen, to start with. */
  repoId?: string;
  teamId?: string;
  /** Opened from a page with tickets. A repo's page settles the repo, and the type too for an issue. */
  adding?: "work" | "issue";
  /** The column it was opened from. */
  column?: Pick<BoardColumn, "id" | "status">;
  onClose: () => void;
};
const captureTitles = { work: "Add work", issue: "Add issue" };
const BACKLOG = { id: "backlog", status: "backlog" } as const;

export function CaptureDialog({ repoId: onPage, teamId, adding, column: from = BACKLOG, onClose }: CaptureProps) {
  const { me, refresh } = useWorkspace();
  // With several repos nobody can tell which one is meant, and an agent can't correct a wrong one.
  const [repoId, setRepoId] = useState(onPage ?? (me.repos.length === 1 ? me.repos[0].id : ""));
  const [chosenTeam, setChosenTeam] = useState(() => newTicketTeam(me, { repoId: onPage, teamId })?.id);
  const team = newTicketTeam(me, { teamId: chosenTeam }); // It can be deleted while this is open.
  const [type, setType] = useState(adding === "issue" ? "issue" : adding === "work" ? "task" : "idea");
  const [wanted, setWanted] = useState(from);
  const columns = boardColumns(team ? [team] : [], me.columns);
  const column = newTicketColumn(columns, wanted);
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
  return (
    <FormDialog
      stay
      title={heading}
      action={column.name.length > 30 ? "Save" : `Save to ${column.name}`}
      onClose={onClose}
      save={async () => {
        const body = { repoId: repoId || null, team: team?.id, type, title, status: column.status, ...columnChange(column, column) };
        setSaved(await api<WorkItem>("work", { method: "POST", body }));
        await refresh();
      }}
    >
      <Field label="What needs to happen?"><Input required value={title} onChange={(event) => setTitle(event.target.value)} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        {me.teams.length > 1 && (
          <Field label="Team">
            <Select value={team?.id} onChange={(event) => setChosenTeam(event.target.value)}>
              {me.teams.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </Select>
          </Field>
        )}
        {!(adding && onPage) && me.repos.length > 0 && (
          <Field label="Repo">
            <Select value={repoId} onChange={(event) => setRepoId(event.target.value)}>
              <option value="">No repo</option>
              {me.repos.map((repo) => <option key={repo.id} value={repo.id}>{repo.name}</option>)}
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
          <Select value={column.id} onChange={(event) => setWanted(columns.find(({ id }) => id === event.target.value)!)}>
            {columns.filter(({ off }) => !off).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </Select>
        </Field>
      </div>
    </FormDialog>
  );
}

export function AddRepoDialog({ onClose }: { onClose: () => void }) {
  const { refresh } = useWorkspace();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  return (
    <FormDialog
      title="Add repo"
      action="Add repo"
      onClose={onClose}
      save={async () => {
        const repo = await api<Repo>("repos", { method: "POST", body: { name } });
        await refresh();
        navigate(`/app/repos/${repo.slug}`);
      }}
    >
      <Field label="Name"><Input required value={name} onChange={(event) => setName(event.target.value)} /></Field>
    </FormDialog>
  );
}
