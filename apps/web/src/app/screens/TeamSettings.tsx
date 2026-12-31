// A team's settings: its name and key, Triage, its columns and deleting it. All of it comes from `me`.
import { COLUMN_NAMES, suggestKey, WORK_STATUSES } from "@relay/shared";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Button, buttonClass, dimmed, touch } from "../../components/ui/Button";
import Dialog from "../../components/ui/Dialog";
import { Field, Input, Select } from "../../components/ui/controls";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { api, useAction, useApi, useWorkspace } from "../api";
import FormDialog from "../FormDialog";
import { boardPath, changedFields, columnAfter, isMissing } from "../logic";
import { Missing, PageHead, Panel, Status, useFocusLeaves, usePageTitle } from "../parts";
import type { Column, Team, TriageData } from "../types";
import { ToKey } from "./TeamScreen";

const settingsPath = ({ key }: { key: string }) => `/app/settings/teams/${key}`;

/** A line under a field that says what it does. */
const Hint = ({ id, children }: { id: string; children: ReactNode }) => <p id={id} className="text-[13px] text-muted">{children}</p>;

/** Puts a line of a list one place up or down. At an end the button stays, dimmed, so focus stays too. */
export function Movers({ name, at, last, busy, onMove }: { name: string; at: number; last: number; busy: boolean; onMove: (to: number) => void }) {
  const button = (to: number, label: string, Icon: typeof ArrowUp) => {
    const off = to < 0 || to > last;
    return (
      <button type="button" aria-label={`Move ${name} ${label}`} aria-disabled={off || busy} onClick={() => { if (!off && !busy) onMove(to); }}
        className={`flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-raised hover:text-fg lg:size-9 ${dimmed}`}><Icon aria-hidden className="size-4" /></button>
    );
  };
  return <span className="flex">{button(at - 1, "up", ArrowUp)}{button(at + 1, "down", ArrowDown)}</span>;
}

type AskProps = { title: string; action: string; onYes: () => void; onClose: () => void; children: ReactNode };
/** Asks before something that moves tickets. */
function Ask({ title, action, onYes, onClose, children }: AskProps) {
  return (
    <Dialog title={title} onClose={onClose}>
      <p className="text-sm leading-relaxed break-words text-muted">{children}</p>
      <div className="mt-6 flex justify-end gap-2">
        <Button kind="quiet" onClick={onClose}>Cancel</Button>
        <Button kind="danger" onClick={() => { onClose(); onYes(); }}>{action}</Button>
      </div>
    </Dialog>
  );
}

export function NewTeamDialog({ onClose }: { onClose: () => void }) {
  const { me, refresh } = useWorkspace();
  const navigate = useNavigate();
  const id = useId();
  const [name, setName] = useState("");
  const [typed, setTyped] = useState<string | null>(null);
  const [shipsCode, setShipsCode] = useState("yes");
  const suggested = name.trim() && suggestKey(name, me.teams.map((team) => team.key));
  const key = typed ?? suggested;
  return (
    <FormDialog
      title="New team"
      action="Create team"
      onClose={onClose}
      save={async (workspaceId) => {
        // Without a typed key the server picks it. It knows the keys that teams had before, which are taken too.
        const body = { name, shipsCode: shipsCode === "yes", ...(typed !== null && { key: typed }) };
        const team = await api<Team>("teams", { method: "POST", workspaceId, body });
        await refresh();
        navigate(settingsPath(team));
      }}
    >
      <Field label="Name"><Input required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} /></Field>
      <div className="grid gap-1.5">
        <Field label="Key"><Input required maxLength={7} autoCapitalize="characters" spellCheck={false} aria-describedby={`${id}-key`} value={key} onChange={(event) => setTyped(event.target.value.toUpperCase())} /></Field>
        <Hint id={`${id}-key`}>Its tickets are numbered {key || "ENG"}-1, {key || "ENG"}-2 and so on.</Hint>
      </div>
      <div className="grid gap-1.5">
        <Field label="Does this team ship code?">
          <Select aria-describedby={`${id}-code`} value={shipsCode} onChange={(event) => setShipsCode(event.target.value)}>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </Select>
        </Field>
        <Hint id={`${id}-code`}>If not, Blocked and Built start hidden, and Released is called Done. You can change the columns later.</Hint>
      </div>
    </FormDialog>
  );
}

export default function TeamSettings() {
  const { key = "" } = useParams();
  const { me } = useWorkspace();
  // The team this address showed last. When its key changes, the page stays up while the address follows.
  const last = useRef<{ key: string; id: string } | null>(null);
  const team = me.teams.find((one) => one.key === key) ?? me.teams.find((one) => last.current?.key === key && one.id === last.current.id);
  useEffect(() => {
    if (team) last.current = { key, id: team.id };
  }, [key, team]);
  if (!team) return <Unknown key={key} teamKey={key} />;
  return (
    <>
      {team.key !== key && <ToKey path={settingsPath(team)} />}
      <Settings key={team.id} team={team} />
    </>
  );
}

/** A key that `me` doesn't have: one that a team had before, a new team's, or nobody's. */
function Unknown({ teamKey }: { teamKey: string }) {
  const { refresh } = useWorkspace();
  const { data, error, reload } = useApi<TriageData>(`teams/${encodeURIComponent(teamKey)}/triage`);
  const isNew = data?.team.key === teamKey;
  useEffect(() => {
    if (isNew) void refresh();
  }, [isNew]);
  usePageTitle("Team settings");
  if (isMissing(error)) return <Missing title="This team doesn't exist"><p>It may be deleted, or in another workspace.</p></Missing>;
  if (error) return <ErrorNote message={error.message} retry={reload} />;
  return data && !isNew ? <ToKey path={settingsPath(data.team)} /> : <Loading what="team" />;
}

function Settings({ team }: { team: Team }) {
  const { me } = useWorkspace();
  const [editing, setEditing] = useState(false);
  const columns = me.columns.filter((column) => column.teamId === team.id);
  return (
    <div className="max-w-[760px]">
      <PageHead title={team.name} note={<><Link to="/app/settings" className="inline-flex min-h-11 items-center hover:text-fg lg:min-h-0">Settings</Link> · Key {team.key}</>}>
        <Link to={boardPath(team)} className={`${buttonClass("quiet", "small")} ${touch}`}>Open board</Link>
        <Button className={touch} kind="quiet" onClick={() => setEditing(true)}>Edit</Button>
      </PageHead>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
        <Columns team={team} columns={columns} />
        <Triage team={team} backlog={columns.find(({ status }) => status === "backlog")?.name ?? COLUMN_NAMES.backlog} />
        <Delete team={team} />
      </div>
      {editing && <EditTeam team={team} onClose={() => setEditing(false)} />}
    </div>
  );
}

function EditTeam({ team, onClose }: { team: Team; onClose: () => void }) {
  const { refresh } = useWorkspace();
  const id = useId();
  const [before] = useState({ name: team.name, key: team.key });
  const [now, setNow] = useState(before);
  return (
    <FormDialog
      title={`Edit ${before.name}`}
      action="Save team"
      onClose={onClose}
      save={async () => {
        const change = changedFields(before, now);
        if (!change) return;
        await api(`teams/${team.id}`, { method: "PATCH", body: change });
        await refresh();
      }}
    >
      <Field label="Name"><Input required maxLength={100} value={now.name} onChange={(event) => setNow({ ...now, name: event.target.value })} /></Field>
      <div className="grid gap-1.5">
        <Field label="Key"><Input required maxLength={7} autoCapitalize="characters" spellCheck={false} aria-describedby={`${id}-key`} value={now.key} onChange={(event) => setNow({ ...now, key: event.target.value.toUpperCase() })} /></Field>
        <Hint id={`${id}-key`}>Its tickets show with the new key. Links and numbers with {before.key} keep working.</Hint>
      </div>
    </FormDialog>
  );
}

/** A column's line. The button that deletes it goes with it, and then focus moves to the heading. */
function Row({ children }: { children: ReactNode }) {
  const line = useRef<HTMLLIElement>(null);
  useFocusLeaves(line);
  return <li ref={line} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">{children}</li>;
}

function Columns({ team, columns }: { team: Team; columns: Column[] }) {
  const { refresh } = useWorkspace();
  const { run, busy, error } = useAction();
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Column | null>(null);
  const [deleting, setDeleting] = useState<Column | null>(null);
  const change = (column: Column, body?: Partial<Column>) =>
    run(async () => {
      await api(`columns/${column.id}`, body ? { method: "PATCH", body } : { method: "DELETE" });
      await refresh();
    });
  const next = deleting && columns.some(({ id }) => id === deleting.id) ? columnAfter(columns, deleting.id) : undefined;
  return (
    <Panel title="Columns">
      <p className="text-sm leading-relaxed text-muted">Agents and merges go by what a column counts as, not by its name. Hide the ones you don't use: their tickets stay, and the board says how many there are.</p>
      <ErrorNote message={error} className="mt-4" />
      <ul className="mt-3 divide-y divide-line">
        {columns.map((column) => {
          const same = columns.filter(({ status }) => status === column.status);
          const off = column.status === "inbox" && !team.triage;
          const says = [column.name !== COLUMN_NAMES[column.status] && `Counts as ${COLUMN_NAMES[column.status]}`, off ? "Off" : column.hidden && "Hidden"].filter(Boolean).join(" · ");
          return (
            <Row key={column.id}>
              <div className="min-w-0">
                <Status status={column.status} label={column.name} />
                {says && <p className="pl-4 text-[13px] text-faint">{says}</p>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {same.length > 1 && <Movers name={column.name} at={same.indexOf(column)} last={same.length - 1} busy={busy} onMove={(position) => void change(column, { position })} />}
                {!off && <Button kind="quiet" className={`${dimmed} ${touch}`} aria-disabled={busy} aria-label={`${column.hidden ? "Show" : "Hide"} ${column.name}`} onClick={() => { if (!busy) void change(column, { hidden: !column.hidden }); }}>{column.hidden ? "Show" : "Hide"}</Button>}
                <Button className={`${dimmed} ${touch}`} kind="quiet" aria-disabled={busy} aria-label={`Rename ${column.name}`} onClick={() => { if (!busy) setRenaming(column); }}>Rename</Button>
                {same.length > 1 && <Button className={`${dimmed} ${touch}`} kind="danger" aria-disabled={busy} aria-label={`Delete ${column.name}`} onClick={() => { if (!busy) setDeleting(column); }}>Delete</Button>}
              </div>
            </Row>
          );
        })}
      </ul>
      <Button className={`mt-4 ${touch}`} onClick={() => setAdding(true)}>Add column</Button>
      {adding && <AddColumn team={team} onClose={() => setAdding(false)} />}
      {renaming && <RenameColumn column={renaming} onClose={() => setRenaming(null)} />}
      {deleting && next && (
        <Ask title={`Delete ${deleting.name}?`} action="Delete column" onYes={() => void change(deleting)} onClose={() => setDeleting(null)}>
          Its tickets move to {next.name}, which also counts as {COLUMN_NAMES[deleting.status]}.
        </Ask>
      )}
    </Panel>
  );
}

function AddColumn({ team, onClose }: { team: Team; onClose: () => void }) {
  const { refresh } = useWorkspace();
  const id = useId();
  const [name, setName] = useState("");
  const [status, setStatus] = useState("active");
  return (
    <FormDialog
      title="Add column"
      action="Add column"
      onClose={onClose}
      save={async () => {
        await api(`teams/${team.id}/columns`, { method: "POST", body: { name, status } });
        await refresh();
      }}
    >
      <Field label="Name"><Input required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} placeholder="In review" /></Field>
      <div className="grid gap-1.5">
        <Field label="Counts as">
          <Select aria-describedby={`${id}-status`} value={status} onChange={(event) => setStatus(event.target.value)}>
            {WORK_STATUSES.filter((one) => one !== "inbox" || team.triage).map((one) => <option key={one} value={one}>{COLUMN_NAMES[one]}</option>)}
          </Select>
        </Field>
        <Hint id={`${id}-status`}>Agents see its tickets as this. It can't be changed later.</Hint>
      </div>
    </FormDialog>
  );
}

function RenameColumn({ column, onClose }: { column: Column; onClose: () => void }) {
  const { refresh } = useWorkspace();
  const [name, setName] = useState(column.name);
  return (
    <FormDialog
      title={`Rename ${column.name}`}
      action="Save name"
      onClose={onClose}
      save={async () => {
        if (name === column.name) return;
        await api(`columns/${column.id}`, { method: "PATCH", body: { name } });
        await refresh();
      }}
    >
      <Field label="Name"><Input required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} /></Field>
    </FormDialog>
  );
}

function Triage({ team, backlog }: { team: Team; backlog: string }) {
  const { refresh } = useWorkspace();
  const { run, busy, error } = useAction();
  const [asking, setAsking] = useState(false);
  const turn = (triage: boolean) =>
    run(async () => {
      await api(`teams/${team.id}`, { method: "PATCH", body: { triage } });
      await refresh();
    });
  return (
    <Panel title="Triage">
      <p className="text-sm leading-relaxed text-muted">{team.triage ? "New work from agents waits in Triage until someone sorts it." : `Triage is off. New work from agents goes to ${backlog}.`}</p>
      <Button kind="quiet" className={`mt-4 ${dimmed} ${touch}`} aria-disabled={busy} onClick={() => { if (!busy) team.triage ? setAsking(true) : void turn(true); }}>{team.triage ? "Turn off Triage" : "Turn on Triage"}</Button>
      <ErrorNote message={error} className="mt-4" />
      {asking && (
        <Ask title="Turn off Triage?" action="Turn off" onYes={() => void turn(false)} onClose={() => setAsking(false)}>
          Tickets waiting in Triage move to {backlog}, and new ones go there too. Turning Triage on again doesn't move them back.
        </Ask>
      )}
    </Panel>
  );
}

function Delete({ team }: { team: Team }) {
  const { me } = useWorkspace();
  const [deleting, setDeleting] = useState(false);
  const only = me.teams.length === 1;
  const owner = me.user.role === "owner";
  return (
    <Panel title="Delete team">
      <p className="text-sm leading-relaxed text-muted">{only ? "This is the only team, so it can't be deleted." : owner ? "You choose the team that gets its tickets and repos." : "Only an owner can delete a team."}</p>
      {!only && owner && <Button kind="danger" className={`mt-4 ${touch}`} onClick={() => setDeleting(true)}>Delete team</Button>}
      {deleting && <DeleteTeam team={team} onClose={() => setDeleting(false)} />}
    </Panel>
  );
}

function DeleteTeam({ team, onClose }: { team: Team; onClose: () => void }) {
  const { me, refresh } = useWorkspace();
  const navigate = useNavigate();
  const others = me.teams.filter(({ id }) => id !== team.id);
  const [moveTo, setMoveTo] = useState(others[0]?.id);
  const target = others.find(({ id }) => id === moveTo) ?? others[0];
  return (
    <FormDialog
      title={`Delete ${team.name}?`}
      action="Delete team"
      onClose={onClose}
      save={async () => {
        await api(`teams/${team.id}`, { method: "DELETE", body: { moveTo: target?.id } });
        navigate("/app/settings"); // First, or this page would look for a team that is gone.
        await refresh();
      }}
    >
      <Field label="Move its tickets and repos to">
        <Select value={target?.id} onChange={(event) => setMoveTo(event.target.value)}>
          {others.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </Select>
      </Field>
      <p className="text-sm leading-relaxed break-words text-muted">The tickets keep their status and get new numbers there. Their old numbers still open them. Deleting a team can't be undone.</p>
    </FormDialog>
  );
}
