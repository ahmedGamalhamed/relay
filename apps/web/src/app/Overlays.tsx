import { PRIORITIES, WORK_TYPES, WORKSPACE_CHANGED } from "@relay/shared";
import { useId, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Button } from "../components/ui/Button";
import Dialog from "../components/ui/Dialog";
import { Field, Input, Select } from "../components/ui/controls";
import { ErrorNote } from "../components/ui/feedback";
import { api, useApi, useWorkspace } from "./api";
import { idsForSame } from "./board/adding";
import type { Given } from "./board/filters";
import FormDialog from "./FormDialog";
import { boardColumns, capitalize, chosenIn, columnChange, newTicketColumn, newTicketStart, newTicketTeam, workPath, type BoardColumn, type TicketChoice } from "./logic";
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
  /** Opened from a page with tickets. A repo's page settles the repo. */
  adding?: boolean;
  /** The column it was opened from. */
  column?: Pick<BoardColumn, "id" | "status">;
  /** What the filters of that page say of a new ticket. */
  given?: Given;
  /** Of the board on screen: another workspace can be open by now. */
  workspaceId?: string;
  onClose: () => void;
};
const BACKLOG = { id: "backlog", status: "backlog" } as const;

export function CaptureDialog({ repoId: onPage, teamId, adding, column: from = BACKLOG, given = {}, workspaceId: ofPage, onClose }: CaptureProps) {
  const { me, refresh } = useWorkspace();
  const [workspaceId] = useState(ofPage ?? me.workspace.id);
  const page = { repoId: onPage, teamId, given };
  const [kept, setKept] = useState(() => ({ [me.workspace.id]: newTicketStart(me, page) }));
  const chosen = chosenIn(kept, me, page);
  const { repoId, assigneeId } = chosen;
  const choose = (change: Partial<TicketChoice>) => setKept({ ...kept, [me.workspace.id]: { ...chosen, ...change } });
  const team = newTicketTeam(me, { teamId: chosen.teamId }); // It can be deleted while this is open.
  const [type, setType] = useState(given.type ?? (adding ? "task" : "idea"));
  // This and the assignee are only asked where the page's filters give one: a new ticket has medium priority, and nobody, to begin with.
  const [priority, setPriority] = useState(given.priority);
  const people = me.members.flatMap(({ user }) => user ?? []);
  const [wanted, setWanted] = useState(from);
  const columns = boardColumns(team ? [team] : [], me.columns);
  const column = newTicketColumn(columns, wanted);
  const [title, setTitle] = useState("");
  const [idFor] = useState(idsForSame);
  const [saved, setSaved] = useState<WorkItem | null>(null);
  const savedId = useId();
  const heading = adding ? "New ticket" : "Capture work";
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
        if (me.workspace.id !== workspaceId) {
          await refresh(); // The person can have changed back since, and then the next try works.
          throw new Error(WORKSPACE_CHANGED);
        }
        const body = { workspaceId, repoId: repoId || null, team: team?.id, type, title, priority, assigneeId: assigneeId || undefined, status: column.status, ...columnChange(column, column) };
        setSaved(await api<WorkItem>("work", { method: "POST", body: { id: idFor(body), ...body } }));
        await refresh();
      }}
    >
      <Field label="What needs to happen?"><Input required value={title} onChange={(event) => setTitle(event.target.value)} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        {me.teams.length > 1 && (
          <Field label="Team">
            <Select value={team?.id} onChange={(event) => choose({ teamId: event.target.value })}>
              {me.teams.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </Select>
          </Field>
        )}
        {!(adding && onPage) && me.repos.length > 0 && (
          <Field label="Repo">
            <Select value={repoId} onChange={(event) => choose({ repoId: event.target.value })}>
              <option value="">No repo</option>
              {me.repos.map((repo) => <option key={repo.id} value={repo.id}>{repo.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Type">
          <Select value={type} onChange={(event) => setType(event.target.value)}>
            {WORK_TYPES.map((item) => <option key={item} value={item}>{capitalize(item)}</option>)}
          </Select>
        </Field>
        {priority !== undefined && (
          <Field label="Priority">
            <Select value={priority} onChange={(event) => setPriority(event.target.value)}>
              {PRIORITIES.map((item) => <option key={item} value={item}>{capitalize(item)}</option>)}
            </Select>
          </Field>
        )}
        {assigneeId !== undefined && (
          <Field label="Assignee">
            <Select value={assigneeId} onChange={(event) => choose({ assigneeId: event.target.value })}>
              <option value="">Unassigned</option>
              {people.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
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
      save={async (workspaceId) => {
        const repo = await api<Repo>("repos", { method: "POST", workspaceId, body: { name } });
        await refresh();
        navigate(`/app/repos/${repo.slug}`);
      }}
    >
      <Field label="Name"><Input required value={name} onChange={(event) => setName(event.target.value)} /></Field>
    </FormDialog>
  );
}
