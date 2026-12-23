import { PRIORITIES, WORK_STATUSES, WORK_TYPES } from "@relay/shared";
import { ExternalLink } from "lucide-react";
import { useId, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { Button, LinkButton } from "../../components/ui/Button";
import Dialog from "../../components/ui/Dialog";
import { Field, Input, Select, Textarea } from "../../components/ui/controls";
import { Empty, ErrorNote, Loading } from "../../components/ui/feedback";
import { siteName } from "../../lib/site";
import { api, useAction, useApi, useWorkspace } from "../api";
import { agentName, ago, capitalize, count, isDone } from "../logic";
import { Checks, Missing, PageHead, Panel, Status, useWho, Verdict, WorkList } from "../parts";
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
  const { data, error, reload, setData } = useApi<ProjectData>(`projects/${slug}`);
  const [params, setParams] = useSearchParams();
  const tab = tabs.find((name) => name === params.get("tab")) || "board";
  const [editing, setEditing] = useState(false);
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

  async function moveTo(id: string, status: string) {
    // The verdict is only known once the move is saved. A built task keeps its own when it's released.
    const moved = (item: WorkItem) => ({ ...item, status, proof: isDone(status) && isDone(item.status) ? item.proof : undefined });
    setData({ ...data!, items: data!.items.map((item) => (item.id === id ? moved(item) : item)) });
    if (await move.run(() => api(`work/${id}`, { method: "PATCH", body: { status } }))) await refresh();
    else await reload();
  }

  return (
    <>
      <PageHead title={project.name} note={project.description}>
        {project.repoUrl && <a href={project.repoUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center gap-1.5 px-2 text-sm text-muted hover:text-fg">Open repo<ExternalLink aria-hidden className="size-3.5" /></a>}
        <Button kind="quiet" onClick={() => setEditing(true)}>Edit</Button>
      </PageHead>
      <ErrorNote message={error?.message} retry={reload} className="mb-6" />
      <nav aria-label="Project" className="-mx-5 mb-6 flex overflow-x-auto border-b border-line px-5 lg:-mx-9 lg:px-9">
        {tabs.map((name) => (
          <button key={name} type="button" aria-current={tab === name ? "page" : undefined} onClick={() => setParams(name === "board" ? {} : { tab: name })}
            className={`min-h-11 shrink-0 cursor-pointer border-b px-3 text-sm transition-colors focus-visible:-outline-offset-2 ${tab === name ? "border-fg text-fg" : "border-transparent text-muted hover:text-fg"}`}>{tabNames[name]}</button>
        ))}
      </nav>
      {(tab === "board" || tab === "list" || issuesOnly) && (
        <>
          <AddWork projectId={project.id} issuesOnly={issuesOnly} />
          <Filters filter={filter} onChange={setFilter} issuesOnly={issuesOnly} />
          <ErrorNote message={move.error && `That wasn't moved. ${move.error}`} className="mb-5" />
          {tab === "board" ? <Board items={items} onMove={moveTo} /> : <WorkList items={items} empty={data.items.length ? "Nothing matches" : "Nothing here yet"} />}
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
      {editing && <EditProject project={project} onClose={() => setEditing(false)} />}
    </>
  );
}

type Filter = { type: string; priority: string; assignee: string };

function Filters({ filter, onChange, issuesOnly }: { filter: Filter; onChange: (filter: Filter) => void; issuesOnly: boolean }) {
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
    </div>
  );
}

function AddWork({ projectId, issuesOnly }: { projectId: string; issuesOnly: boolean }) {
  const { refresh } = useWorkspace();
  const [type, setType] = useState("task");
  const [title, setTitle] = useState("");
  const { run, busy, error } = useAction();
  return (
    <form
      className="mb-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!title.trim() || busy) return;
        if (await run(() => api("work", { method: "POST", body: { projectId, type: issuesOnly ? "issue" : type, title, status: "inbox" } }))) {
          setTitle("");
          await refresh();
        }
      }}
    >
      <div className="flex max-w-[720px] gap-2">
        {!issuesOnly && (
          <Select aria-label="Type of work" className="w-auto! shrink-0" value={type} onChange={(event) => setType(event.target.value)}>
            {WORK_TYPES.map((item) => <option key={item} value={item}>{capitalize(item)}</option>)}
          </Select>
        )}
        <Input aria-label="Title" value={title} onChange={(event) => setTitle(event.target.value)} placeholder={issuesOnly ? "Add an issue" : "Add work to the inbox"} className="min-w-0" />
        <Button type="submit" disabled={busy} className="min-h-10">Add</Button>
      </div>
      <ErrorNote message={error} className="mt-3 max-w-[720px]" />
    </form>
  );
}

function EditProject({ project, onClose }: { project: Project; onClose: () => void }) {
  const { refresh } = useWorkspace();
  const [description, setDescription] = useState(project.description || "");
  const [repoUrl, setRepoUrl] = useState(project.repoUrl || "");
  const [checks, setChecks] = useState(project.requiredChecks.join("\n"));
  const [requireProof, setRequireProof] = useState(project.requireProof);
  const { run, busy, error } = useAction();
  const id = useId();
  // Only what was edited, so that nobody else's change since is undone.
  const change = {
    ...(description !== (project.description || "") && { description }),
    ...(repoUrl !== (project.repoUrl || "") && { repoUrl }),
    ...(checks !== project.requiredChecks.join("\n") && { requiredChecks: checks.split("\n") }),
    ...(requireProof !== project.requireProof && { requireProof }),
  };
  return (
    <Dialog title={`Edit ${project.name}`} onClose={onClose}>
      <form
        className="grid gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!Object.keys(change).length) return onClose();
          if (await run(() => api(`projects/${project.slug}`, { method: "PATCH", body: change }))) {
            onClose();
            await refresh();
          }
        }}
      >
        <Field label="Description"><Textarea value={description} onChange={(event) => setDescription(event.target.value)} /></Field>
        <Field label="GitHub repo"><Input value={repoUrl} onChange={(event) => setRepoUrl(event.target.value)} placeholder="https://github.com/org/repo" /></Field>
        <div className="grid gap-1.5">
          <Field label="Checks that prove a task"><Textarea value={checks} onChange={(event) => setChecks(event.target.value)} aria-describedby={`${id}-checks`} spellCheck={false} placeholder="pnpm test" className="font-mono" /></Field>
          <p id={`${id}-checks`} className="text-[13px] text-muted">One per line. Leave empty to use any full test run.</p>
        </div>
        <div className="flex gap-3">
          <input id={`${id}-require`} type="checkbox" checked={requireProof} onChange={(event) => setRequireProof(event.target.checked)} aria-describedby={`${id}-people`} className="mt-0.5 size-4 shrink-0 cursor-pointer accent-fg" />
          <div className="grid gap-1">
            <label htmlFor={`${id}-require`} className="cursor-pointer text-sm">Require proof before a task is built</label>
            <p id={`${id}-people`} className="text-[13px] text-muted">Agents without the Claude Code plugin can't meet this. People always can in the app.</p>
          </div>
        </div>
        <ErrorNote message={error} />
        <Button type="submit" disabled={busy} className="justify-self-end">Save project</Button>
      </form>
    </Dialog>
  );
}

function Board({ items, onMove }: { items: WorkItem[]; onMove: (id: string, status: string) => void }) {
  const who = useWho();
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const stop = () => {
    setDragging(null);
    setOver(null);
  };
  return (
    <div role="region" aria-label="Board" tabIndex={0} className="-mx-5 overflow-x-auto px-5 pb-4 [scrollbar-width:thin] lg:-mx-9 lg:px-9">
      <div className="grid min-h-[420px] w-max min-w-full auto-cols-[minmax(232px,1fr)] grid-flow-col divide-x divide-line rounded-xl border border-line bg-surface">
        {WORK_STATUSES.map((status) => {
          const column = items.filter((item) => item.status === status);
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
              <h2 className="flex items-center gap-2 px-1 font-medium"><Status status={status} /><span className="text-sm font-normal text-faint">{column.length}</span></h2>
              <div className="mt-3 grid gap-2">
                {column.map((item) => (
                  <Link
                    key={item.id}
                    to={`/app/work/${item.id}`}
                    draggable
                    onDragStart={(event) => {
                      event.dataTransfer.setData("text/plain", item.id);
                      event.dataTransfer.effectAllowed = "move";
                      setDragging(item.id);
                    }}
                    onDragEnd={stop}
                    className={`block min-w-0 cursor-grab rounded-lg border border-line bg-raised p-3 transition hover:border-faint ${dragging === item.id ? "opacity-50" : ""}`}
                  >
                    <span className="block text-xs text-faint">{capitalize(item.type)} · {item.priority || item.severity || "medium"}</span>
                    <span className="mt-1 block text-sm leading-snug font-medium break-words">{item.title}</span>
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

function Github({ slug }: { slug: string }) {
  const { pathname, search } = useLocation();
  const { data, error, reload } = useApi<GithubData>(`projects/${slug}/github`);
  if (error) return <ErrorNote message={error.message} retry={reload} />;
  if (!data) return <Loading what="GitHub" />;
  if (data.signInRequired) {
    return (
      <Empty title="Sign in with GitHub again">
        <p>{siteName}'s access to your GitHub account has ended. Sign in again to see this repo's branches, pull requests and issues.</p>
        <div className="mt-5"><LinkButton size="small" href={`/api/auth/github?next=${encodeURIComponent(pathname + search)}`}>Sign in with GitHub</LinkButton></div>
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
