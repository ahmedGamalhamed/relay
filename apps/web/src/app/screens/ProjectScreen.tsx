import { PRIORITIES, WORK_STATUSES, WORK_TYPES } from "@relay/shared";
import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { Button, LinkButton } from "../../components/ui/Button";
import Dialog from "../../components/ui/Dialog";
import { Field, Input, Select, Textarea } from "../../components/ui/controls";
import { Empty, ErrorNote, Loading } from "../../components/ui/feedback";
import { siteName } from "../../lib/site";
import { api, useAction, useApi, useWorkspace } from "../api";
import { capitalize, mergeLabel } from "../logic";
import { Missing, PageHead, Panel, Status, useKeptFocus, useWho, WorkList } from "../parts";
import type { GithubData, Project, ProjectData, WorkItem } from "../types";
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
    setData({ project, items: data!.items.map((item) => (item.id === id ? { ...item, status } : item)) });
    setSaving((n) => n + 1);
    const moved = await move.run(() => api(`work/${id}`, { method: "PATCH", body: { status } }));
    setSaving((n) => n - 1);
    if (moved) await refresh();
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
          <AddWork projectId={project.id} issuesOnly={issuesOnly} />
          <Filters filter={filter} onChange={setFilter} issuesOnly={issuesOnly} />
          <ErrorNote message={move.error && `That wasn't moved. ${move.error}`} className="mb-5" />
          {tab === "board" ? <Board items={items} dragging={dragging} onDrag={setDragging} onMove={moveTo} /> : <WorkList items={items} empty={data.items.length ? "Nothing matches" : "Nothing here yet"} />}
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
  // As the dialog opened. Sent only when changed: "yes" starts a check on GitHub.
  const [releasesBefore] = useState(project.mergeReleases || "");
  const [releases, setReleases] = useState(releasesBefore);
  const { run, busy, error } = useAction();
  return (
    <Dialog title={`Edit ${project.name}`} onClose={onClose}>
      <form
        className="grid gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          const body = { description, repoUrl, ...(releases !== releasesBefore && { mergeReleases: releases || null }) };
          if (await run(() => api(`projects/${project.slug}`, { method: "PATCH", body }))) {
            onClose();
            await refresh();
          }
        }}
      >
        <Field label="Description"><Textarea value={description} onChange={(event) => setDescription(event.target.value)} /></Field>
        <Field label="GitHub repo"><Input value={repoUrl} onChange={(event) => setRepoUrl(event.target.value)} placeholder="https://github.com/org/repo" /></Field>
        <Field label="When a pull request is merged">
          <Select value={releases} onChange={(event) => setReleases(event.target.value as typeof releases)}>
            <option value="">Ask me</option>
            <option value="yes">Mark its ticket released</option>
            <option value="no">Leave its ticket built</option>
          </Select>
        </Field>
        <ErrorNote message={error} />
        <Button type="submit" disabled={busy} className="justify-self-end">Save project</Button>
      </form>
    </Dialog>
  );
}

type BoardProps = { items: WorkItem[]; dragging: string | null; onDrag: (id: string | null) => void; onMove: (id: string, status: string) => void };

function Board({ items, dragging, onDrag, onMove }: BoardProps) {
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
                      onDrag(item.id);
                    }}
                    onDragEnd={stop}
                    className={`block min-w-0 cursor-grab rounded-lg border border-line bg-raised p-3 transition hover:border-faint ${dragging === item.id ? "opacity-50" : ""}`}
                  >
                    <span className="block text-xs break-words text-faint">{[capitalize(item.type), item.priority || item.severity || "medium", mergeLabel(item)].filter(Boolean).join(" · ")}</span>
                    <span className="mt-1 block text-sm leading-snug font-medium break-words">{item.title}</span>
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
