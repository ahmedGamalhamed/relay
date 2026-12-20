import { useEffect, useMemo, useState } from "react";
import { PRIORITIES, WORK_STATUSES, WORK_TYPES } from "@relay/shared";
import { splitList } from "../lib/github-url";
import { siteName } from "../lib/site";

type Project = { id: string; name: string; slug: string; description: string | null; repoUrl: string | null };
type WorkItem = {
  id: string;
  projectId: string;
  type: string;
  title: string;
  body: string;
  status: string;
  priority: string | null;
  severity: string | null;
  assigneeId: string | null;
  updatedAt: number;
  latestHandoff?: {
    summary: string;
    nextAction: string;
    resumeInstructions?: string;
    done?: string[];
    remaining?: string[];
    filesTouched?: string[];
    decisions?: string[];
    blockers?: string[];
    gitBranch?: string | null;
    gitCommit?: string | null;
    agent?: string | null;
    machine?: string | null;
  } | null;
  lastSession?: { actorName: string; machine: string | null; status: string } | null;
};
type Me = {
  user: { id: string; name: string; email: string; workspaceId: string; workspaceName: string; role: string };
  workspace: { id: string; name: string; plan: string; subscriptionStatus: string };
  projects: Project[];
  members: Array<{ id: string; role: string; user: { id: string; name: string; email: string } | null }>;
  workspaces: Array<{ id: string; name: string; role: string }>;
  paddle: { enabled: boolean; clientToken: string | null; priceId: string | null };
  billing: { hosted: boolean; paid: boolean };
  unreadNotifications?: number;
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    credentials: "include",
    headers: { "content-type": "application/json", ...(init?.headers || {}) },
    ...init,
  });
  if (res.status === 401) {
    location.href = "/login";
    throw new Error("Unauthorized");
  }
  if (!res.ok) throw new Error(await res.text());
  return res.json() as Promise<T>;
}

function pathParts() {
  return location.pathname.replace(/^\/app\/?/, "").split("/").filter(Boolean);
}

export default function RelayApp() {
  const [me, setMe] = useState<Me | null>(null);
  const [tick, setTick] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const parts = pathParts();
  const view = parts[0] || "home";

  async function refresh() {
    setMe(await api<Me>("me"));
    setTick((value) => value + 1);
  }

  useEffect(() => {
    refresh().catch(() => undefined);
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const typing = target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen(true);
        setCaptureOpen(false);
      }
      if (!typing && event.key.toLowerCase() === "c") {
        event.preventDefault();
        setCaptureOpen(true);
        setSearchOpen(false);
      }
      if (event.key === "Escape") {
        setSearchOpen(false);
        setCaptureOpen(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!me) return <div className="main muted">Loading workspace…</div>;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="/app" style={{ marginBottom: 18 }}>
          <span className="brand-mark">V</span> {siteName}
        </a>
        <div className="muted" style={{ padding: "0 10px 12px", fontSize: 13 }}>{me.workspace.name}</div>
        {(me.workspaces || []).length > 1 && (
          <select
            value={me.workspace.id}
            style={{ margin: "0 10px 12px" }}
            onChange={async (event) => {
              await api("workspaces/switch", { method: "POST", body: JSON.stringify({ workspaceId: event.target.value }) });
              location.href = "/app";
            }}
          >
            {me.workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>{workspace.name}</option>
            ))}
          </select>
        )}
        <a className={`nav-link ${view === "home" ? "active" : ""}`} href="/app">Home</a>
        <a className={`nav-link ${view === "inbox" ? "active" : ""}`} href="/app/inbox">Inbox</a>
        <a className={`nav-link ${view === "needs-you" ? "active" : ""}`} href="/app/needs-you">Needs you</a>
        <a className={`nav-link ${view === "in-flight" ? "active" : ""}`} href="/app/in-flight">In flight</a>
        <a className={`nav-link ${view === "context" ? "active" : ""}`} href="/app/context">Workspace context</a>
        <a className={`nav-link ${view === "notifications" ? "active" : ""}`} href="/app/notifications">
          Notifications{me.unreadNotifications ? ` · ${me.unreadNotifications}` : ""}
        </a>
        <a className={`nav-link ${view === "settings" ? "active" : ""}`} href="/app/settings">Settings</a>
        <button className="nav-link" onClick={() => setSearchOpen(true)}>Search · Ctrl K</button>
        <button className="nav-link" onClick={() => setCaptureOpen(true)}>Capture · C</button>
        <div className="muted" style={{ padding: "18px 10px 8px", fontSize: 12 }}>PROJECTS</div>
        {me.projects.map((project) => (
          <a
            key={project.id}
            className={`project-link ${parts[0] === "projects" && parts[1] === project.slug ? "active" : ""}`}
            href={`/app/projects/${project.slug}`}
          >
            {project.name}
          </a>
        ))}
      </aside>
      <main className="main">
        {view === "home" && <Home me={me} tick={tick} onChange={refresh} />}
        {view === "inbox" && <WorkIndex title="Inbox" query="status=inbox" tick={tick} />}
        {view === "needs-you" && <NeedsYou tick={tick} />}
        {view === "in-flight" && <InFlight tick={tick} />}
        {view === "context" && <ContextEditor title="Workspace context and rules" tick={tick} />}
        {view === "notifications" && <Notifications tick={tick} />}
        {view === "settings" && <Settings me={me} onChange={refresh} />}
        {view === "projects" && parts[1] && <ProjectView slug={parts[1]} me={me} tick={tick} onChange={refresh} />}
        {view === "work" && parts[1] && <WorkDetail id={parts[1]} me={me} tick={tick} onChange={refresh} />}
      </main>
      {searchOpen && <SearchOverlay projects={me.projects} onClose={() => setSearchOpen(false)} />}
      {captureOpen && (
        <CaptureOverlay
          projects={me.projects}
          defaultProjectId={me.projects.find((project) => parts[0] === "projects" && project.slug === parts[1])?.id}
          onClose={() => setCaptureOpen(false)}
          onSaved={refresh}
        />
      )}
    </div>
  );
}

function Home({ me, tick, onChange }: { me: Me; tick: number; onChange: () => Promise<void> }) {
  const [home, setHome] = useState<any>(null);
  const [name, setName] = useState("");
  useEffect(() => {
    api("home").then(setHome).catch(() => undefined);
  }, [tick]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>What needs attention</h1>
          <p className="muted">Projects, blocked work, and sessions across machines.</p>
        </div>
        <form
          className="row"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!name.trim()) return;
            await api("projects", { method: "POST", body: JSON.stringify({ name }) });
            setName("");
            await onChange();
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New project" />
          <button className="btn" type="submit">Create</button>
        </form>
      </div>
      <div className="split">
        <section className="stack">
          <WorkList title="Needs you" items={home?.needsYou || []} projects={me.projects} />
          <WorkList title="Active" items={home?.active || []} projects={me.projects} />
          <WorkList title="Next" items={home?.next || []} projects={me.projects} />
          <WorkList title="Inbox" items={home?.inbox || []} projects={me.projects} />
        </section>
        <section className="panel stack">
          <h2 style={{ margin: 0 }}>In flight</h2>
          {(home?.inFlight || []).length === 0 && <p className="muted">No active sessions.</p>}
          {(home?.inFlight || []).map((session: any) => (
            <a key={session.id} href={session.workItemId ? `/app/work/${session.workItemId}` : "/app/in-flight"}>
              <strong>{session.actorName}</strong>
              <div className="muted">{session.machine || "unknown machine"} · {session.actorType}</div>
            </a>
          ))}
        </section>
      </div>
    </>
  );
}

function WorkIndex({ title, query, tick }: { title: string; query: string; tick: number }) {
  const [items, setItems] = useState<WorkItem[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  useEffect(() => {
    api<WorkItem[]>(`work?${query}`).then(setItems).catch(() => undefined);
    api<Project[]>("projects").then(setProjects).catch(() => undefined);
  }, [query, tick]);
  return (
    <>
      <div className="page-head"><div><h1>{title}</h1></div></div>
      <WorkList items={items} projects={projects} />
    </>
  );
}

function NeedsYou({ tick }: { tick: number }) {
  const [home, setHome] = useState<any>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  useEffect(() => {
    api("home").then(setHome).catch(() => undefined);
    api<Project[]>("projects").then(setProjects).catch(() => undefined);
  }, [tick]);
  return (
    <>
      <div className="page-head"><div><h1>Needs you</h1><p className="muted">Blocked work and features that are built but not released.</p></div></div>
      <WorkList items={home?.needsYou || []} projects={projects} />
    </>
  );
}

function InFlight({ tick }: { tick: number }) {
  const [home, setHome] = useState<any>(null);
  useEffect(() => {
    api("home").then(setHome).catch(() => undefined);
  }, [tick]);
  return (
    <>
      <div className="page-head"><div><h1>In flight</h1></div></div>
      <div className="stack">
        {(home?.inFlight || []).map((session: any) => (
          <a className="panel" key={session.id} href={session.workItemId ? `/app/work/${session.workItemId}` : "/app"}>
            <strong>{session.actorName}</strong>
            <div className="muted">{session.machine || "unknown machine"} · {session.accountHint || "no account hint"}</div>
          </a>
        ))}
      </div>
    </>
  );
}

function ProjectView({ slug, me, tick, onChange }: { slug: string; me: Me; tick: number; onChange: () => Promise<void> }) {
  const [data, setData] = useState<any>(null);
  const [tab, setTab] = useState("board");
  const [title, setTitle] = useState("");
  const [type, setType] = useState("task");
  const [filterType, setFilterType] = useState("");
  const [filterPriority, setFilterPriority] = useState("");
  const [filterAssignee, setFilterAssignee] = useState("");
  useEffect(() => {
    api(`projects/${slug}`).then(setData).catch(() => undefined);
  }, [slug, tick]);
  if (!data) return <p className="muted">Loading project…</p>;
  const items: WorkItem[] = (data.items || []).filter((item: WorkItem) => {
    if (filterType && item.type !== filterType) return false;
    if (filterPriority && item.priority !== filterPriority && item.severity !== filterPriority) return false;
    if (filterAssignee === "unassigned" && item.assigneeId) return false;
    if (filterAssignee && filterAssignee !== "unassigned" && item.assigneeId !== filterAssignee) return false;
    return true;
  });
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{data.project.name}</h1>
          <form
            className="stack"
            onSubmit={async (event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              await api(`projects/${slug}`, {
                method: "PATCH",
                body: JSON.stringify({
                  description: String(form.get("description") || ""),
                  repoUrl: String(form.get("repoUrl") || ""),
                }),
              });
              await onChange();
              setData(await api(`projects/${slug}`));
            }}
          >
            <textarea name="description" defaultValue={data.project.description || ""} placeholder="Project description" />
            <div className="row">
              <input name="repoUrl" defaultValue={data.project.repoUrl || ""} placeholder="https://github.com/org/repo" />
              <button className="btn-ghost" type="submit">Save project</button>
              {data.project.repoUrl && <a href={data.project.repoUrl} target="_blank" rel="noreferrer">Open repo</a>}
            </div>
          </form>
        </div>
      </div>
      <div className="tabs">
        {["board", "list", "issues", "github", "context"].map((item) => (
          <button key={item} className={`btn-ghost tab ${tab === item ? "active" : ""}`} onClick={() => setTab(item)}>{item}</button>
        ))}
      </div>
      {["board", "list", "issues"].includes(tab) && (
        <>
          <form
            className="row"
            style={{ marginBottom: 16 }}
            onSubmit={async (event) => {
              event.preventDefault();
              await api("work", {
                method: "POST",
                body: JSON.stringify({ projectId: data.project.id, type, title, status: "inbox" }),
              });
              setTitle("");
              await onChange();
              setData(await api(`projects/${slug}`));
            }}
          >
            <select value={type} onChange={(e) => setType(e.target.value)} style={{ width: 140 }}>
              {WORK_TYPES.map((item) => <option key={item}>{item}</option>)}
            </select>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add issue, task, idea, or feature" />
            <button className="btn" type="submit">Add</button>
          </form>
          <div className="row" style={{ marginBottom: 16 }}>
            <select value={filterType} onChange={(e) => setFilterType(e.target.value)} style={{ width: 140 }}>
              <option value="">All types</option>
              {WORK_TYPES.map((item) => <option key={item}>{item}</option>)}
            </select>
            <select value={filterPriority} onChange={(e) => setFilterPriority(e.target.value)} style={{ width: 140 }}>
              <option value="">All priority</option>
              {PRIORITIES.map((item) => <option key={item}>{item}</option>)}
            </select>
            <select value={filterAssignee} onChange={(e) => setFilterAssignee(e.target.value)} style={{ width: 180 }}>
              <option value="">All assignees</option>
              <option value="unassigned">Unassigned</option>
              {me.members.map((member) => (
                <option key={member.id} value={member.user?.id || ""}>{member.user?.name || "Member"}</option>
              ))}
            </select>
          </div>
          {tab === "board" && (
            <KanbanBoard
              items={items}
              members={me.members}
              onMove={async (id, status) => {
                setData({
                  ...data,
                  items: items.map((item) => (item.id === id ? { ...item, status } : item)),
                });
                await api(`work/${id}`, { method: "PATCH", body: JSON.stringify({ status }) });
                await onChange();
                setData(await api(`projects/${slug}`));
              }}
            />
          )}
          {tab !== "board" && (
            <WorkList
              items={tab === "issues" ? items.filter((item) => item.type === "issue") : items}
              projects={me.projects}
            />
          )}
        </>
      )}
      {tab === "github" && <GithubSync slug={slug} repoUrl={data.project.repoUrl} />}
      {tab === "context" && <ContextEditor title="Project context and rules" projectId={data.project.id} tick={tick} />}
    </>
  );
}

function GithubSync({ slug, repoUrl }: { slug: string; repoUrl: string | null }) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
    api(`projects/${slug}/github`).then(setData).catch((err) => setError(err instanceof Error ? err.message : "GitHub sync failed"));
  }, [slug, repoUrl]);
  if (!repoUrl) return <p className="muted">Save a GitHub repo URL to sync branches, pull requests, and issues.</p>;
  if (error) return <p className="muted">{error}</p>;
  if (!data) return <p className="muted">Loading GitHub…</p>;
  if (data.signInRequired) {
    return (
      <div className="panel stack" style={{ justifyItems: "start" }}>
        <p style={{ margin: 0 }}>{siteName}'s access to your GitHub account has ended. Sign in again to see this repo's branches, pull requests, and issues.</p>
        <a className="btn" href={`/api/auth/github?next=${encodeURIComponent(location.pathname)}`}>Sign in with GitHub</a>
      </div>
    );
  }
  return (
    <div className="split">
      <section className="stack">
        <div className="panel">
          <h2 style={{ margin: 0 }}>{data.repo.fullName}</h2>
          <p className="muted">{data.repo.description || "No GitHub description."}</p>
          <p className="muted">Default branch: {data.repo.defaultBranch}</p>
        </div>
        <div className="panel stack">
          <h3 style={{ margin: 0 }}>Open pull requests</h3>
          {data.pulls.length === 0 && <p className="muted">No open pull requests.</p>}
          {data.pulls.map((pull: any) => (
            <a key={pull.number} href={pull.url} target="_blank" rel="noreferrer">#{pull.number} {pull.title}</a>
          ))}
        </div>
      </section>
      <aside className="stack">
        <div className="panel stack">
          <h3 style={{ margin: 0 }}>Branches</h3>
          {data.branches.map((branch: any) => (
            <a key={branch.name} href={branch.url} target="_blank" rel="noreferrer">{branch.name}</a>
          ))}
        </div>
        <div className="panel stack">
          <h3 style={{ margin: 0 }}>Open issues</h3>
          {data.issues.length === 0 && <p className="muted">No open GitHub issues.</p>}
          {data.issues.map((issue: any) => (
            <a key={issue.number} href={issue.url} target="_blank" rel="noreferrer">#{issue.number} {issue.title}</a>
          ))}
        </div>
      </aside>
    </div>
  );
}

function WorkDetail({ id, me, tick, onChange }: { id: string; me: Me; tick: number; onChange: () => Promise<void> }) {
  const [data, setData] = useState<any>(null);
  const [comment, setComment] = useState("");
  const [handoff, setHandoff] = useState({
    summary: "",
    nextAction: "",
    resumeInstructions: "",
    done: "",
    remaining: "",
    filesTouched: "",
    decisions: "",
    blockers: "",
    gitBranch: "",
    gitCommit: "",
  });
  useEffect(() => {
    api(`work/${id}`).then(setData).catch(() => undefined);
  }, [id, tick]);
  const project = useMemo(() => me.projects.find((item) => item.id === data?.item.projectId), [me.projects, data]);
  if (!data) return <p className="muted">Loading work…</p>;
  const item: WorkItem = data.item;
  return (
    <>
      <div className="page-head">
        <div>
          <div className="muted">{project?.name} · {item.type}</div>
          <h1>{item.title}</h1>
          {project?.repoUrl && (
            <p className="muted">
              <a href={data.latestHandoff?.gitBranch ? `${project.repoUrl.replace(/\/$/, "")}/tree/${data.latestHandoff.gitBranch}` : project.repoUrl} target="_blank" rel="noreferrer">
                {data.latestHandoff?.gitBranch ? `Branch ${data.latestHandoff.gitBranch}` : "Open repo"}
              </a>
            </p>
          )}
        </div>
        <div className="row">
          <select
            value={item.assigneeId || ""}
            onChange={async (e) => {
              await api(`work/${id}`, { method: "PATCH", body: JSON.stringify({ assigneeId: e.target.value || null }) });
              await onChange();
              setData(await api(`work/${id}`));
            }}
          >
            <option value="">Unassigned</option>
            {me.members.map((member) => (
              <option key={member.id} value={member.user?.id || ""}>{member.user?.name || "Member"}</option>
            ))}
          </select>
          <select
            value={item.priority || "medium"}
            onChange={async (e) => {
              await api(`work/${id}`, { method: "PATCH", body: JSON.stringify({ priority: e.target.value }) });
              await onChange();
              setData(await api(`work/${id}`));
            }}
          >
            {PRIORITIES.map((priority) => <option key={priority}>{priority}</option>)}
          </select>
          <select
            value={item.status}
            onChange={async (e) => {
              await api(`work/${id}`, { method: "PATCH", body: JSON.stringify({ status: e.target.value }) });
              await onChange();
              setData(await api(`work/${id}`));
            }}
          >
            {WORK_STATUSES.map((status) => <option key={status}>{status}</option>)}
          </select>
          <button className="btn" onClick={async () => {
            const held = data.lastSession?.status === "active" ? data.lastSession : null;
            if (held && !confirm(`${held.actorName} is still working on this${held.machine ? ` on ${held.machine}` : ""}. Take over only if that session is gone. ${siteName} will continue from its last commit.`)) return;
            try {
              await api(`work/${id}/claim`, { method: "POST", body: JSON.stringify({ machine: "web app", takeover: Boolean(held) }) });
              await onChange();
              setData(await api(`work/${id}`));
            } catch (error) {
              alert(error instanceof Error ? error.message : "Could not claim this work");
            }
          }}>{data.lastSession?.status === "active" ? "Take over" : data.latestHandoff ? "Resume" : "Claim"}</button>
        </div>
      </div>
      {data.lastSession && (
        <p className="muted">
          Last session: {data.lastSession.actorName}
          {data.lastSession.machine ? ` · ${data.lastSession.machine}` : ""}
          {data.latestHandoff?.agent ? ` · last handoff by ${data.latestHandoff.agent}` : ""}
        </p>
      )}
      {data.resume && (
        <section className="panel stack" style={{ marginBottom: 16 }}>
          <h2 style={{ margin: 0 }}>Resume from latest handoff</h2>
          <strong>{data.resume.summary}</strong>
          <div>Next: {data.resume.nextAction || "No next action recorded."}</div>
          <div className="muted">{data.resume.resumeInstructions || "No resume instructions yet."}</div>
          {data.resume.gitBranch && <div className="muted">Branch {data.resume.gitBranch}{data.resume.gitCommit ? ` · ${data.resume.gitCommit}` : ""}</div>}
          {data.resume.remaining?.length > 0 && <div className="muted">Remaining: {data.resume.remaining.join(", ")}</div>}
          {data.resume.blockers?.length > 0 && <div className="muted">Blockers: {data.resume.blockers.join(", ")}</div>}
          {data.resume.filesTouched?.length > 0 && <div className="muted">Files: {data.resume.filesTouched.join(", ")}</div>}
        </section>
      )}
      <div className="split">
        <section className="stack">
          <div className="panel">
            <textarea
              defaultValue={item.body}
              onBlur={async (e) => {
                await api(`work/${id}`, { method: "PATCH", body: JSON.stringify({ body: e.target.value }) });
              }}
            />
          </div>
          <div className="panel stack">
            <h2 style={{ margin: 0 }}>Activity</h2>
            {(data.activity || []).length === 0 && <p className="muted">No activity yet.</p>}
            {(data.activity || []).map((entry: any) => (
              <div key={entry.id}>
                <strong>{entry.actorName}</strong>
                <span className="muted"> · {entry.kind}</span>
                <div>{entry.body}</div>
              </div>
            ))}
          </div>
          <div className="panel stack">
            <h2 style={{ margin: 0 }}>Comments</h2>
            {data.comments.map((entry: any) => (
              <div key={entry.id}><strong>{entry.authorName}</strong><div>{entry.body}</div></div>
            ))}
            <form className="row" onSubmit={async (event) => {
              event.preventDefault();
              await api(`work/${id}/comments`, { method: "POST", body: JSON.stringify({ body: comment }) });
              setComment("");
              setData(await api(`work/${id}`));
            }}>
              <input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Add a comment" />
              <button className="btn" type="submit">Send</button>
            </form>
          </div>
          <div className="panel stack">
            <h2 style={{ margin: 0 }}>Leave a handoff</h2>
            <input value={handoff.summary} onChange={(e) => setHandoff({ ...handoff, summary: e.target.value })} placeholder="Summary" />
            <input value={handoff.nextAction} onChange={(e) => setHandoff({ ...handoff, nextAction: e.target.value })} placeholder="Next action" />
            <textarea value={handoff.resumeInstructions} onChange={(e) => setHandoff({ ...handoff, resumeInstructions: e.target.value })} placeholder="Resume instructions" />
            <textarea value={handoff.done} onChange={(e) => setHandoff({ ...handoff, done: e.target.value })} placeholder="Done, one item per line" />
            <textarea value={handoff.remaining} onChange={(e) => setHandoff({ ...handoff, remaining: e.target.value })} placeholder="Remaining, one item per line" />
            <textarea value={handoff.filesTouched} onChange={(e) => setHandoff({ ...handoff, filesTouched: e.target.value })} placeholder="Files touched, one per line" />
            <textarea value={handoff.decisions} onChange={(e) => setHandoff({ ...handoff, decisions: e.target.value })} placeholder="Decisions, one per line" />
            <textarea value={handoff.blockers} onChange={(e) => setHandoff({ ...handoff, blockers: e.target.value })} placeholder="Blockers, one per line" />
            <input value={handoff.gitBranch} onChange={(e) => setHandoff({ ...handoff, gitBranch: e.target.value })} placeholder="Git branch" />
            <input value={handoff.gitCommit} onChange={(e) => setHandoff({ ...handoff, gitCommit: e.target.value })} placeholder="Git commit" />
            <button className="btn" onClick={async () => {
              await api(`work/${id}/handoff`, {
                method: "POST",
                body: JSON.stringify({
                  summary: handoff.summary,
                  nextAction: handoff.nextAction,
                  resumeInstructions: handoff.resumeInstructions,
                  done: splitList(handoff.done),
                  remaining: splitList(handoff.remaining),
                  filesTouched: splitList(handoff.filesTouched),
                  decisions: splitList(handoff.decisions),
                  blockers: splitList(handoff.blockers),
                  gitBranch: handoff.gitBranch,
                  gitCommit: handoff.gitCommit,
                }),
              });
              await onChange();
              setData(await api(`work/${id}`));
              setHandoff({
                summary: "",
                nextAction: "",
                resumeInstructions: "",
                done: "",
                remaining: "",
                filesTouched: "",
                decisions: "",
                blockers: "",
                gitBranch: "",
                gitCommit: "",
              });
            }}>Save handoff</button>
          </div>
        </section>
        <aside className="stack">
          <div className="panel">
            <h3>Latest brief</h3>
            {data.brief.rules.map((rule: any) => (
              <p key={rule.id}><strong>{rule.title}</strong><br /><span className="muted">{rule.body}</span></p>
            ))}
          </div>
          <div className="panel timeline">
            <h3>Handoffs</h3>
            {data.handoffs.map((entry: any) => (
              <div className="handoff" key={entry.id}>
                <strong>{entry.summary}</strong>
                <div className="muted">{entry.nextAction}</div>
                <div>{entry.resumeInstructions}</div>
                {entry.gitBranch && <div className="muted">Branch {entry.gitBranch}{entry.gitCommit ? ` · ${entry.gitCommit}` : ""}</div>}
                {entry.done?.length > 0 && <div className="muted">Done: {entry.done.join(", ")}</div>}
                {entry.remaining?.length > 0 && <div className="muted">Remaining: {entry.remaining.join(", ")}</div>}
                {entry.filesTouched?.length > 0 && <div className="muted">Files: {entry.filesTouched.join(", ")}</div>}
                {entry.decisions?.length > 0 && <div className="muted">Decisions: {entry.decisions.join(", ")}</div>}
                {entry.blockers?.length > 0 && <div className="muted">Blockers: {entry.blockers.join(", ")}</div>}
              </div>
            ))}
          </div>
        </aside>
      </div>
    </>
  );
}

function ContextEditor({ title, projectId, tick }: { title: string; projectId?: string; tick: number }) {
  const [pages, setPages] = useState<any[]>([]);
  const [ruleRows, setRuleRows] = useState<any[]>([]);
  const query = projectId ? `?projectId=${projectId}` : "";
  async function load() {
    setPages(await api(`context${query}`));
    setRuleRows(await api(`rules${query}`));
  }
  useEffect(() => { load().catch(() => undefined); }, [projectId, tick]);
  return (
    <div className="stack">
      <div className="page-head"><div><h1>{title}</h1></div></div>
      <div className="split">
        <section className="stack">
          <h2>Context</h2>
          {pages.map((page) => (
            <div className="panel stack" key={page.id}>
              <input defaultValue={page.title} onBlur={(e) => api(`context/${page.id}`, { method: "PATCH", body: JSON.stringify({ title: e.target.value, body: page.body }) })} />
              <textarea defaultValue={page.body} onBlur={(e) => api(`context/${page.id}`, { method: "PATCH", body: JSON.stringify({ title: page.title, body: e.target.value }) })} />
            </div>
          ))}
          <button className="btn-ghost" onClick={async () => {
            await api("context", { method: "POST", body: JSON.stringify({ title: "New context", body: "", projectId: projectId || null }) });
            await load();
          }}>Add context page</button>
        </section>
        <section className="stack">
          <h2>Rules</h2>
          {ruleRows.map((rule) => (
            <div className="panel stack" key={rule.id}>
              <input defaultValue={rule.title} onBlur={(e) => api(`rules/${rule.id}`, { method: "PATCH", body: JSON.stringify({ title: e.target.value, body: rule.body, enforcement: rule.enforcement }) })} />
              <textarea defaultValue={rule.body} onBlur={(e) => api(`rules/${rule.id}`, { method: "PATCH", body: JSON.stringify({ title: rule.title, body: e.target.value, enforcement: rule.enforcement }) })} />
            </div>
          ))}
          <button className="btn-ghost" onClick={async () => {
            await api("rules", { method: "POST", body: JSON.stringify({ title: "New rule", body: "", projectId: projectId || null }) });
            await load();
          }}>Add rule</button>
        </section>
      </div>
    </div>
  );
}

function Notifications({ tick }: { tick: number }) {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => {
    api<any[]>("notifications").then(setRows).catch(() => undefined);
  }, [tick]);
  return (
    <div className="stack">
      <div className="page-head"><div><h1>Notifications</h1><p className="muted">Assignments, blocked work, and handoffs.</p></div></div>
      {rows.length === 0 && <p className="muted">Nothing new.</p>}
      {rows.map((row) => (
        <a
          key={row.id}
          className="work-row"
          href={row.href}
          onClick={() => { api(`notifications/${row.id}`, { method: "POST" }).catch(() => undefined); }}
        >
          <span className={`pill ${row.readAt ? "" : "active"}`}>{row.readAt ? "read" : "new"}</span>
          <span>{row.title}<div className="muted">{row.body}</div></span>
        </a>
      ))}
    </div>
  );
}

function Settings({ me, onChange }: { me: Me; onChange: () => Promise<void> }) {
  const [tokens, setTokens] = useState<any[]>([]);
  const [created, setCreated] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [inviteEmailed, setInviteEmailed] = useState(false);
  const [pendingInvites, setPendingInvites] = useState<Array<{ id: string; email: string; url: string }>>([]);
  useEffect(() => {
    api<any[]>("tokens").then(setTokens).catch(() => undefined);
    api<Array<{ id: string; email: string; url: string }>>("invites").then(setPendingInvites).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!me.paddle.enabled || !me.paddle.clientToken) return;
    const initialize = () => (window as any).Paddle?.Initialize({ token: me.paddle.clientToken });
    if ((window as any).Paddle) {
      initialize();
      return;
    }
    const script = document.createElement("script");
    script.src = "https://cdn.paddle.com/paddle/v2/paddle.js";
    script.async = true;
    script.onload = initialize;
    document.body.appendChild(script);
  }, [me.paddle.clientToken, me.paddle.enabled]);
  return (
    <div className="stack">
      <div className="page-head"><div><h1>Settings</h1><p className="muted">{me.user.email} · {me.workspace.plan} · {me.workspace.subscriptionStatus}</p></div></div>
      <section className="panel stack">
        <h2 style={{ margin: 0 }}>Agent tokens</h2>
        <p className="muted">Use a token as a Bearer credential for `/mcp`.</p>
        <button className="btn" onClick={async () => {
          const token = await api<any>("tokens", { method: "POST", body: JSON.stringify({ name: "Coding agent" }) });
          setCreated(token.token);
          setTokens(await api("tokens"));
        }}>Create token</button>
        {created && <div className="mono">{created}</div>}
        {tokens.map((token) => <div key={token.id} className="muted">{token.name} · {token.prefix}…</div>)}
      </section>
      <section className="panel stack">
        <h2 style={{ margin: 0 }}>Team</h2>
        {me.members.map((member) => (
          <div key={member.id} className="row">
            <div>{member.user?.name} · {member.user?.email} · {member.role}</div>
            {me.user.role === "owner" && (
              <>
                <select
                  value={member.role}
                  onChange={async (event) => {
                    await api(`members/${member.id}`, { method: "PATCH", body: JSON.stringify({ role: event.target.value }) });
                    await onChange();
                  }}
                >
                  <option value="owner">owner</option>
                  <option value="member">member</option>
                </select>
                {member.user?.id !== me.user.id && (
                  <button className="btn-ghost" type="button" onClick={async () => {
                    await api(`members/${member.id}`, { method: "DELETE" });
                    await onChange();
                  }}>Remove</button>
                )}
              </>
            )}
          </div>
        ))}
        <form className="row" onSubmit={async (event) => {
          event.preventDefault();
          const invite = await api<any>("invites", { method: "POST", body: JSON.stringify({ email }) });
          setInviteUrl(invite.url);
          setInviteEmailed(Boolean(invite.emailed));
          setEmail("");
          setPendingInvites(await api("invites"));
          await onChange();
        }}>
          <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Invite email" />
          <button className="btn" type="submit">Invite</button>
        </form>
        {inviteUrl && (
          <div className="row">
            <div className="mono">{inviteUrl}</div>
            <span className="muted">{inviteEmailed ? "Invite email sent." : "Email is not configured, so copy this link."}</span>
            <button className="btn-ghost" type="button" onClick={() => navigator.clipboard.writeText(inviteUrl)}>Copy link</button>
          </div>
        )}
        {pendingInvites.map((invite) => (
          <div key={invite.id} className="row">
            <div>
              <div>{invite.email}</div>
              <div className="mono">{invite.url}</div>
            </div>
            <button className="btn-ghost" type="button" onClick={() => navigator.clipboard.writeText(invite.url)}>Copy</button>
            <button className="btn-ghost" type="button" onClick={async () => {
              await api(`invites/${invite.id}`, { method: "DELETE" });
              setPendingInvites(await api("invites"));
            }}>Revoke</button>
          </div>
        ))}
      </section>
      <section className="panel stack">
        <h2 style={{ margin: 0 }}>Hosted billing</h2>
        {me.billing?.hosted && !me.billing.paid && (
          <p className="muted">{me.paddle.enabled ? "Subscribe to invite teammates to this workspace." : "Inviting teammates opens with the paid plan, which isn't on sale yet."}</p>
        )}
        {me.paddle.enabled ? (
          <button className="btn" onClick={async () => {
            if (me.billing?.paid) {
              try {
                const portal = await api<{ url: string }>("billing/portal", { method: "POST" });
                location.href = portal.url;
              } catch (error) {
                alert(error instanceof Error ? error.message : "Could not open the billing portal");
              }
              return;
            }
            const paddle = (window as any).Paddle;
            if (!paddle) {
              alert("Paddle.js is still loading. Try again in a moment.");
              return;
            }
            paddle.Checkout.open({
              items: [{ priceId: me.paddle.priceId, quantity: 1 }],
              customData: { workspace_id: me.workspace.id },
            });
          }}>{me.billing?.paid ? "Manage subscription" : "Subscribe with Paddle"}</button>
        ) : (
          <p className="muted">There is no paid plan on this site, so there is nothing to pay.</p>
        )}
      </section>
      <button className="btn-ghost" onClick={async () => {
        await api("auth/logout", { method: "POST" });
        location.href = "/";
      }}>Sign out</button>
    </div>
  );
}

const BOARD_COLUMNS = WORK_STATUSES;

function KanbanBoard({
  items,
  members,
  onMove,
}: {
  items: WorkItem[];
  members: Me["members"];
  onMove: (id: string, status: string) => Promise<void>;
}) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overColumn, setOverColumn] = useState<string | null>(null);

  return (
    <div className="kanban">
      {BOARD_COLUMNS.map((status) => {
        const columnItems = items.filter((item) => item.status === status);
        return (
          <section
            key={status}
            className={`kanban-col ${overColumn === status ? "over" : ""}`}
            onDragOver={(event) => {
              event.preventDefault();
              setOverColumn(status);
            }}
            onDragLeave={() => setOverColumn((current) => (current === status ? null : current))}
            onDrop={async (event) => {
              event.preventDefault();
              const id = event.dataTransfer.getData("text/plain") || draggingId;
              setOverColumn(null);
              setDraggingId(null);
              if (!id) return;
              const item = items.find((entry) => entry.id === id);
              if (!item || item.status === status) return;
              await onMove(id, status);
            }}
          >
            <header className="kanban-head">
              <span className={`pill ${status}`}>{status}</span>
              <span className="muted">{columnItems.length}</span>
            </header>
            <div className="kanban-cards">
              {columnItems.map((item) => (
                <a
                  key={item.id}
                  className={`kanban-card ${draggingId === item.id ? "dragging" : ""}`}
                  href={`/app/work/${item.id}`}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData("text/plain", item.id);
                    event.dataTransfer.effectAllowed = "move";
                    setDraggingId(item.id);
                  }}
                  onDragEnd={() => {
                    setDraggingId(null);
                    setOverColumn(null);
                  }}
                >
                  <strong>{item.title}</strong>
                  <span className="muted">{item.type} · {item.priority || item.severity || "medium"} · {members.find((member) => member.user?.id === item.assigneeId)?.user?.name || "unassigned"}</span>
                  {(item.lastSession || item.latestHandoff) && (
                    <span className="muted">
                      {item.lastSession?.actorName || item.latestHandoff?.agent || "unknown"}
                      {(item.lastSession?.machine || item.latestHandoff?.machine) ? ` · ${item.lastSession?.machine || item.latestHandoff?.machine}` : ""}
                    </span>
                  )}
                  {item.latestHandoff && <span className="handoff-snippet">{item.latestHandoff.summary}</span>}
                </a>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function SearchOverlay({ projects, onClose }: { projects: Project[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<WorkItem[]>([]);
  useEffect(() => {
    api<WorkItem[]>(`search?q=${encodeURIComponent(query)}`).then(setItems).catch(() => undefined);
  }, [query]);
  return (
    <div className="overlay" onClick={onClose}>
      <div className="overlay-card stack" onClick={(event) => event.stopPropagation()}>
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search issues, tasks, ideas" />
        <WorkList items={items} projects={projects} />
      </div>
    </div>
  );
}

function CaptureOverlay({
  projects,
  defaultProjectId,
  onClose,
  onSaved,
}: {
  projects: Project[];
  defaultProjectId?: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [projectId, setProjectId] = useState(defaultProjectId || projects[0]?.id || "");
  const [type, setType] = useState("idea");
  const [title, setTitle] = useState("");
  return (
    <div className="overlay" onClick={onClose}>
      <form
        className="overlay-card stack"
        onClick={(event) => event.stopPropagation()}
        onSubmit={async (event) => {
          event.preventDefault();
          if (!projectId || !title.trim()) return;
          await api("work", {
            method: "POST",
            body: JSON.stringify({ projectId, type, title, status: "inbox" }),
          });
          await onSaved();
          onClose();
        }}
      >
        <h2 style={{ margin: 0 }}>Capture work</h2>
        <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
        <select value={type} onChange={(e) => setType(e.target.value)}>
          {WORK_TYPES.map((item) => <option key={item}>{item}</option>)}
        </select>
        <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What needs to happen?" />
        <button className="btn" type="submit">Save to inbox</button>
      </form>
    </div>
  );
}

function WorkList({ title, items, projects }: { title?: string; items: WorkItem[]; projects: Project[] }) {
  return (
    <section className="stack">
      {title && <h2 style={{ margin: 0 }}>{title}</h2>}
      <div className="work-list">
        {items.length === 0 && <p className="muted">Nothing here.</p>}
        {items.map((item) => (
          <a className="work-row" key={item.id} href={`/app/work/${item.id}`}>
            <span className={`pill ${item.status}`}>{item.status}</span>
            <span>{item.title}<div className="muted">{projects.find((project) => project.id === item.projectId)?.name} · {item.type}{item.latestHandoff ? ` · ${item.latestHandoff.summary}` : ""}</div></span>
            <span className="muted">{item.priority || item.severity || ""}</span>
          </a>
        ))}
      </div>
    </section>
  );
}
