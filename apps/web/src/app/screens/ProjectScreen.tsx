import { CLOSED_STATUSES, COLUMN_NAMES, PRIORITIES, WORK_STATUSES, WORK_TYPES, type WorkStatus } from "@relay/shared";
import { ExternalLink, Plus } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { Button, LinkButton } from "../../components/ui/Button";
import { Field, Input, Select, Textarea } from "../../components/ui/controls";
import { Empty, ErrorNote, Loading } from "../../components/ui/feedback";
import { siteName } from "../../lib/site";
import { api, useAction, useApi, useWorkspace } from "../api";
import FormDialog from "../FormDialog";
import { agentName, ago, capitalize, changedFields, count, latestOf, mergeLabel, moved, workPath } from "../logic";
import { CaptureDialog } from "../Overlays";
import { Checks, Missing, Named, PageHead, Panel, Status, useKeptFocus, useWho, Verdict, WorkList } from "../parts";
import type { GithubData, Project, ProjectData, Untracked, WorkItem } from "../types";
import { ContextAndRules } from "./ContextScreen";
import { NotesPanel } from "./NotesPanel";
import { RecentChanges } from "./RecentChanges";

const tabs = ["board", "list", "issues", "github", "context", "notes"] as const;
const tabNames = { board: "Board", list: "List", issues: "Issues", github: "GitHub", context: "Context", notes: "Notes" };

export default function ProjectScreen() {
  const { slug = "" } = useParams();
  return <ProjectView key={slug} slug={slug} />;
}

function ProjectView({ slug }: { slug: string }) {
  const { refresh } = useWorkspace();
  const [dragging, setDragging] = useState<string | null>(null);
  const [saving, setSaving] = useState(0); // Moves on their way. A second card can be dropped before the first is saved.
  const { data, error, reload, setData } = useApi<ProjectData>(`projects/${slug}`, { live: true, paused: dragging !== null || saving > 0 });
  useKeptFocus();
  const [params, setParams] = useSearchParams();
  const tab = tabs.find((name) => name === params.get("tab")) || "board";
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState<WorkStatus | null>(null); // The column it goes to.
  const [filter, setFilter] = useState<Filter>({ type: "", priority: "", assignee: "" });
  const move = useAction();
  const [tick, setTick] = useState(0);
  const changed = () => setTick((n) => n + 1);
  if (error?.status === 404) return <Missing title="This project doesn't exist"><p>It may be in another workspace.</p></Missing>;
  if (!data) return error ? <ErrorNote message={error.message} retry={reload} /> : <Loading what="project" />;

  const { project } = data;
  const issuesOnly = tab === "issues";
  const items = data.items.filter((item) =>
    (issuesOnly ? item.type === "issue" : !filter.type || item.type === filter.type) &&
    (!filter.priority || item.priority === filter.priority || item.severity === filter.priority) &&
    (!filter.assignee || (filter.assignee === "none" ? !item.assigneeId : item.assigneeId === filter.assignee)));

  /** What to say of a status that the page has only the latest tickets of. */
  const latest = (status: WorkStatus) => {
    const many = (some: WorkItem[]) => some.filter((item) => item.status === status).length;
    const all = status === "released" || status === "dropped" ? data.closed[status] : 0;
    return latestOf({ shown: many(items), loaded: many(data.items), all });
  };

  async function moveTo(id: string, status: string) {
    setData({ ...data!, items: data!.items.map((item) => (item.id === id ? moved(item, status) : item)) });
    setSaving((n) => n + 1);
    const saved = await move.run(() => api(`work/${id}`, { method: "PATCH", body: { status } }));
    setSaving((n) => n - 1);
    if (saved) await refresh();
    else await reload();
  }

  return (
    <>
      <PageHead title={project.name} note={project.description}>
        {project.repoUrl && <a href={project.repoUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center gap-1.5 px-2 text-sm text-muted hover:text-fg">Open repo<ExternalLink aria-hidden className="size-3.5" /></a>}
        <Button kind="quiet" onClick={() => setEditing(true)}>Edit</Button>
      </PageHead>
      <ErrorNote message={error?.message} retry={reload} className="mb-6" />
      {project.repoUrl && project.mergesProblem === "no_access" && (
        <Panel className="mb-6">
          <p className="text-sm leading-relaxed text-muted"><span className="text-fg">{siteName} can't see this repo's merges.</span> Sign in with GitHub using an account that can open the repo, and it checks again within a few minutes.</p>
          <div className="mt-4"><GithubSignIn /></div>
        </Panel>
      )}
      <nav aria-label="Project" className="-mx-5 mb-6 flex overflow-x-auto border-b border-line px-5 lg:-mx-9 lg:px-9">
        {tabs.map((name) => (
          <button key={name} type="button" aria-current={tab === name ? "page" : undefined} onClick={() => setParams(name === "board" ? {} : { tab: name })}
            className={`min-h-11 shrink-0 cursor-pointer border-b px-3 text-sm transition-colors focus-visible:-outline-offset-2 ${tab === name ? "border-fg text-fg" : "border-transparent text-muted hover:text-fg"}`}>{tabNames[name]}</button>
        ))}
      </nav>
      {(tab === "board" || tab === "list" || issuesOnly) && (
        <>
          <Filters filter={filter} onChange={setFilter} issuesOnly={issuesOnly}>
            <Button className="ml-auto" onClick={() => setAdding("backlog")}>{issuesOnly ? "Add issue" : "Add work"}</Button>
          </Filters>
          <ErrorNote message={move.error && `That wasn't moved. ${move.error}`} className="mb-5" />
          {tab === "board" ? <Board items={items} latest={latest} dragging={dragging} onDrag={setDragging} onMove={moveTo} onAdd={setAdding} /> : (
            <>
              <WorkList items={items} empty={data.items.length ? "Nothing matches" : "Nothing here yet"} />
              {CLOSED_STATUSES.map((status) => latest(status) && <p key={status} className="mt-3 text-[13px] text-muted">{COLUMN_NAMES[status]}: {latest(status)}</p>)}
            </>
          )}
          {tab === "board" && !!data.untracked.length && <UntrackedSessions sessions={data.untracked} />}
        </>
      )}
      {tab === "github" && (project.repoUrl ? <Github slug={slug} /> : (
        <Empty title="Connect a GitHub repo">
          <p>Add the repo's address to see its branches, pull requests and issues here.</p>
          <Button className="mt-5" onClick={() => setEditing(true)}>Add repo</Button>
        </Empty>
      ))}
      {tab === "context" && <><ContextAndRules projectId={project.id} refresh={tick} onChanged={changed} /><RecentChanges projectId={project.id} refresh={tick} onChanged={changed} /></>}
      {tab === "notes" && <><NotesPanel projectId={project.id} refresh={tick} onChanged={changed} /><RecentChanges projectId={project.id} refresh={tick} onChanged={changed} /></>}
      {adding && <CaptureDialog adding={issuesOnly ? "issue" : "work"} projectId={project.id} status={adding} onClose={() => setAdding(null)} />}
      {editing && <EditProject project={project} onClose={() => setEditing(false)} />}
    </>
  );
}

type Filter = { type: string; priority: string; assignee: string };

function Filters({ filter, onChange, issuesOnly, children }: { filter: Filter; onChange: (filter: Filter) => void; issuesOnly: boolean; children: ReactNode }) {
  const { me } = useWorkspace();
  return (
    <div className="mb-5 flex flex-wrap gap-2">
      {!issuesOnly && (
        <Select aria-label="Type" className="w-auto!" value={filter.type} onChange={(event) => onChange({ ...filter, type: event.target.value })}>
          <option value="">All types</option>
          {WORK_TYPES.map((type) => <option key={type} value={type}>{capitalize(type)}</option>)}
        </Select>
      )}
      <Select aria-label="Priority" className="w-auto!" value={filter.priority} onChange={(event) => onChange({ ...filter, priority: event.target.value })}>
        <option value="">Any priority</option>
        {PRIORITIES.map((priority) => <option key={priority} value={priority}>{capitalize(priority)}</option>)}
      </Select>
      <Select aria-label="Assignee" className="w-auto! max-w-[200px]" value={filter.assignee} onChange={(event) => onChange({ ...filter, assignee: event.target.value })}>
        <option value="">Anyone</option>
        <option value="none">Unassigned</option>
        {me.members.map((member) => member.user && <option key={member.id} value={member.user.id}>{member.user.name}</option>)}
      </Select>
      {children}
    </div>
  );
}

function EditProject({ project, onClose }: { project: Project; onClose: () => void }) {
  const { refresh } = useWorkspace();
  // As the dialog opened. Only what changed is sent: "yes" starts a check on GitHub, the page can be a moment old, and
  // nobody else's change since is undone.
  const [before] = useState({
    description: project.description || "",
    repoUrl: project.repoUrl || "",
    mergeReleases: project.mergeReleases || "",
    requiredChecks: project.requiredChecks.join("\n"),
    requireProof: project.requireProof ? "yes" : "",
  });
  const [now, setNow] = useState<Record<keyof typeof before, string>>(before);
  const set = (name: keyof typeof before, value: string) => setNow({ ...now, [name]: value });
  const field = (name: keyof typeof before) => ({
    value: now[name],
    onChange: (event: { target: { value: string } }) => set(name, event.target.value),
  });
  const id = useId();
  return (
    <FormDialog
      title={`Edit ${project.name}`}
      action="Save project"
      onClose={onClose}
      save={async () => {
        const change = changedFields(before, now);
        if (!change) return;
        const { mergeReleases, requiredChecks, requireProof } = change;
        const body = {
          ...change,
          ...(mergeReleases !== undefined && { mergeReleases: mergeReleases || null }),
          ...(requiredChecks !== undefined && { requiredChecks: requiredChecks.split("\n") }),
          ...(requireProof !== undefined && { requireProof: requireProof === "yes" }),
        };
        await api(`projects/${project.slug}`, { method: "PATCH", body });
        await refresh();
      }}
    >
      <Field label="Description"><Textarea {...field("description")} /></Field>
      <Field label="GitHub repo"><Input {...field("repoUrl")} placeholder="https://github.com/org/repo" /></Field>
      <Field label="When a pull request is merged">
        <Select {...field("mergeReleases")}>
          <option value="">Ask me</option>
          <option value="yes">Mark its ticket released</option>
          <option value="no">Leave its ticket built</option>
        </Select>
      </Field>
      <div className="grid gap-1.5">
        <Field label="Checks that prove a task"><Textarea {...field("requiredChecks")} aria-describedby={`${id}-checks`} spellCheck={false} placeholder="pnpm test" className="font-mono" /></Field>
        <p id={`${id}-checks`} className="text-[13px] text-muted">One per line. Leave empty to use any full test run.</p>
      </div>
      <div className="flex gap-3">
        <input id={`${id}-require`} type="checkbox" checked={now.requireProof === "yes"} onChange={(event) => set("requireProof", event.target.checked ? "yes" : "")} aria-describedby={`${id}-people`} className="mt-0.5 size-4 shrink-0 cursor-pointer accent-fg" />
        <div className="grid gap-1">
          <label htmlFor={`${id}-require`} className="cursor-pointer text-sm">Require proof before a task is built</label>
          <p id={`${id}-people`} className="text-[13px] text-muted">Agents without the Claude Code plugin can't meet this. People always can in the app.</p>
        </div>
      </div>
    </FormDialog>
  );
}

type BoardProps = {
  items: WorkItem[];
  latest: (status: WorkStatus) => string | null;
  dragging: string | null;
  onDrag: (id: string | null) => void;
  onMove: (id: string, status: string) => void;
  onAdd: (status: WorkStatus) => void;
};

function Board({ items, latest, dragging, onDrag, onMove, onAdd }: BoardProps) {
  const who = useWho();
  const [over, setOver] = useState<string | null>(null);
  const stop = () => {
    onDrag(null);
    setOver(null);
  };
  // A board that goes in the middle of a drag never hears that it ended.
  useEffect(() => () => onDrag(null), [onDrag]);
  return (
    <div role="region" aria-label="Board" tabIndex={0} className="-mx-5 overflow-x-auto px-5 pb-4 [scrollbar-width:thin] lg:-mx-9 lg:px-9">
      <div className="grid min-h-[420px] w-max min-w-full auto-cols-[minmax(232px,1fr)] grid-flow-col divide-x divide-line rounded-xl border border-line bg-surface">
        {WORK_STATUSES.map((status) => {
          const column = items.filter((item) => item.status === status);
          const partly = latest(status);
          return (
            <section
              key={status}
              className={`w-0 min-w-full p-3 transition-colors first:rounded-l-xl last:rounded-r-xl ${over === status ? "bg-raised" : ""}`}
              onDragOver={(event) => {
                event.preventDefault();
                setOver(status);
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null);
              }}
              onDrop={(event) => {
                event.preventDefault();
                const id = event.dataTransfer.getData("text/plain") || dragging;
                stop();
                const item = items.find((entry) => entry.id === id);
                if (item && item.status !== status) onMove(item.id, status);
              }}
            >
              <div className="flex items-center justify-between gap-2 pl-1">
                <h2 className="flex items-center gap-2 font-medium"><Status status={status} /><span className="text-sm font-normal text-faint">{column.length}</span></h2>
                <button type="button" aria-label={`Add work to ${COLUMN_NAMES[status]}`} onClick={() => onAdd(status)} className="flex size-9 cursor-pointer items-center justify-center rounded-lg text-faint transition-colors hover:bg-raised hover:text-fg"><Plus aria-hidden className="size-4" /></button>
              </div>
              {partly && <p className="px-1 text-xs text-faint">{capitalize(partly)}</p>}
              <div className="mt-2 grid gap-2">
                {column.map((item) => (
                  <Link
                    key={item.id}
                    to={workPath(item)}
                    draggable
                    onDragStart={(event) => {
                      event.dataTransfer.setData("text/plain", item.id);
                      event.dataTransfer.effectAllowed = "move";
                      onDrag(item.id);
                    }}
                    onDragEnd={stop}
                    className={`block min-w-0 cursor-grab rounded-lg border border-line bg-raised p-3 transition hover:border-faint ${dragging === item.id ? "opacity-50" : ""}`}
                  >
                    <span className="block text-xs break-words text-faint">{[capitalize(item.type), item.priority || item.severity || "medium", mergeLabel(item)].filter(Boolean).join(" · ")}</span>
                    <span className="mt-1 block text-sm leading-snug font-medium break-words"><Named item={item} /></span>
                    <Verdict item={item} className="mt-1 block text-xs" />
                    {item.latestHandoff && <span className="mt-2 line-clamp-3 text-[13px] leading-snug break-words text-muted">{item.latestHandoff.nextAction ? `Next: ${item.latestHandoff.nextAction}` : item.latestHandoff.summary}</span>}
                    <span className="mt-2.5 block truncate text-xs text-faint">{[who(item), item.lastSession?.machine].filter(Boolean).join(" · ")}</span>
                  </Link>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

const SEEN = { limit: "stopped at a usage limit", error: "stopped on an error", ended: "ended" };

/** What agents did without claiming a task, so that it isn't lost. */
function UntrackedSessions({ sessions }: { sessions: Untracked[] }) {
  return (
    <section className="mt-8">
      <h2 className="text-sm font-medium">Sessions without a task <span className="ml-1 font-normal text-faint">{sessions.length}</span></h2>
      <p className="mt-1 mb-3 text-[13px] text-muted">From the last 30 days. Add a task for any work here you want to follow.</p>
      <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
        {sessions.map((session) => {
          const did = [
            session.branch && `branch ${session.branch}`,
            session.commits && count(session.commits, "commit"),
            session.uncommitted && count(session.uncommitted, "uncommitted file"),
            session.unpushed && `${count(session.unpushed, "commit")} not pushed`,
          ].filter(Boolean).join(" · ");
          return (
            <li key={session.id} className="px-4 py-3">
              <p className="text-sm font-medium wrap-anywhere">{[agentName(session.agent), session.machine].filter(Boolean).join(" · ")}</p>
              <p className="mt-0.5 text-[13px] wrap-anywhere text-muted">{session.stopped ? SEEN[session.stopped] : "last seen"} {ago(session.lastSeenAt)}{did && ` · ${did}`}</p>
              {session.shared && <p className="mt-0.5 text-[13px] text-muted">May include another session's changes.</p>}
              {!!session.checks.length && <div className="mt-2"><Checks checks={session.checks} /></div>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Comes back to this page afterwards. */
function GithubSignIn() {
  const { pathname, search } = useLocation();
  return <LinkButton size="small" href={`/api/auth/github?next=${encodeURIComponent(pathname + search)}`}>Sign in with GitHub</LinkButton>;
}

function Github({ slug }: { slug: string }) {
  const { data, error, reload } = useApi<GithubData>(`projects/${slug}/github`);
  if (error) return <ErrorNote message={error.message} retry={reload} />;
  if (!data) return <Loading what="GitHub" />;
  if (data.signInRequired) {
    return (
      <Empty title="Sign in with GitHub again">
        <p>{siteName}'s access to your GitHub account has ended. Sign in again to see this repo's branches, pull requests and issues.</p>
        <div className="mt-5"><GithubSignIn /></div>
      </Empty>
    );
  }
  const groups = [
    { title: "Open pull requests", empty: "No open pull requests", links: data.pulls.map((pull) => ({ text: `#${pull.number} ${pull.title}`, url: pull.url })) },
    { title: "Open issues", empty: "No open issues", links: data.issues.map((issue) => ({ text: `#${issue.number} ${issue.title}`, url: issue.url })) },
    { title: "Branches", empty: "No branches", links: data.branches.map((branch) => ({ text: branch.name, url: branch.url })) },
  ];
  return (
    <>
      <p className="mb-5 text-sm break-words text-muted"><span className="font-medium text-fg">{data.repo.fullName}</span> · default branch {data.repo.defaultBranch}{data.repo.description ? ` · ${data.repo.description}` : ""}</p>
      <div className="grid items-start gap-5 lg:grid-cols-3">
        {groups.map(({ title, empty, links }) => (
          <Panel key={title} title={title}>
            {links.length
              ? <ul className="grid gap-1">{links.map((link) => <li key={link.url}><a href={link.url} target="_blank" rel="noreferrer" className="block py-1.5 text-sm break-words text-muted hover:text-fg">{link.text}</a></li>)}</ul>
              : <p className="text-sm text-faint">{empty}</p>}
          </Panel>
        ))}
      </div>
    </>
  );
}
