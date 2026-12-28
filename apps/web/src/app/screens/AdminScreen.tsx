// Everything the site's owner can see, on /app/admin. It only reads. The server checks who asks: see lib/admin.ts.
import { useEffect, useState, type ReactNode } from "react";
import { Link, Route, Routes, useParams } from "react-router";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/controls";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { useApi } from "../api";
import { ago, capitalize, clock, longDay } from "../logic";
import { Missing, PageHead, Panel } from "../parts";

type Day = { day: string; signUps: number; claims: number };
type Overview = {
  users: { total: number; week: number };
  usingAgents: { ever: number; week: number };
  workspaces: { total: number; paid: number; overdue: number };
  stored: { projects: number; tickets: number; handoffs: number; notes: number };
  days: Day[];
};
type Page<T> = { rows: T[]; total: number };
type UserRow = { id: string; email: string; name: string; createdAt: number; github: boolean; workspaces: number; agents: number; lastAgentUse: number | null };
type WorkspaceRow = {
  id: string; name: string; owner: string | null; plan: "free" | "paid" | "overdue"; paddleCustomerId: string | null; createdAt: number;
  members: number; projects: number; tickets: number; notes: number; claims: number; lastActive: number | null;
};
type UserData = {
  user: { id: string; email: string; name: string; createdAt: number; github: boolean; githubAccess: boolean };
  workspaces: { id: string; name: string; role: string; joinedAt: number }[];
  agents: { id: string; name: string; clientName: string | null; machine: string | null; access: string; createdAt: number; lastUsedAt: number | null; workspace: string | null }[];
};
type WorkspaceData = {
  workspace: WorkspaceRow;
  members: { id: string; name: string; email: string; role: string; joinedAt: number }[];
  counts: Record<string, number>;
  contentOpen: boolean;
  contentFrom: string;
};
type Content = { id: string; title: string; meta: string; body: string; at: number };

const PAGE = 50; // lib/admin.ts sends this many rows at a time.
const number = (value: number) => value.toLocaleString();
const when = (time: number | null) => (time ? <time dateTime={new Date(time).toISOString()} title={new Date(time).toLocaleString()}>{ago(time)}</time> : <span className="text-faint">never</span>);
const link = "text-fg underline decoration-faint underline-offset-4 hover:decoration-fg";

export default function AdminScreen() {
  return (
    <Routes>
      <Route index element={<Home />} />
      <Route path="users/:id" element={<UserScreen />} />
      <Route path="workspaces/:id" element={<WorkspaceScreen />} />
      <Route path="*" element={<Missing title="There's nothing at this address" />} />
    </Routes>
  );
}

function Tile({ label, value, note }: { label: string; value: number; note: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface px-5 py-4">
      <dt className="text-[13px] text-muted">{label}</dt>
      <dd>
        <span className="block text-2xl font-medium tracking-[-0.025em]">{number(value)}</span>
        <span className="mt-0.5 block text-[13px] text-faint">{note}</span>
      </dd>
    </div>
  );
}

const shortDay = (day: string) => new Date(day).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });

/** One bar for each day. Pointing at a day names it, and the table underneath has the same numbers. */
function Days({ title, days, field }: { title: string; days: Day[]; field: "signUps" | "claims" }) {
  const [at, setAt] = useState<number | null>(null);
  const most = Math.max(...days.map((day) => day[field]));
  const total = days.reduce((sum, day) => sum + day[field], 0);
  const pointed = at === null ? null : days[at];
  return (
    <Panel>
      <div className="mb-4 flex items-baseline justify-between gap-4 text-sm">
        <h2 className="font-medium">{title}</h2>
        <p className="text-right text-muted tabular-nums">{pointed ? `${shortDay(pointed.day)}: ${number(pointed[field])}` : `${number(total)} in 30 days`}</p>
      </div>
      <div aria-hidden onMouseLeave={() => setAt(null)}>
        <div className="mb-1 border-b border-line pb-0.5 text-xs text-faint tabular-nums">{number(most)}</div>
        <div className="flex h-28 border-b border-line">
          {days.map((day, i) => (
            <div key={day.day} className="flex h-full flex-1 items-end px-px" onMouseEnter={() => setAt(i)}>
              <div className={`w-full rounded-t ${at === null || at === i ? "bg-mark" : "bg-mark/45"}`} style={{ height: day[field] ? `max(3px, ${(day[field] / most) * 100}%)` : 0 }} />
            </div>
          ))}
        </div>
        <div className="mt-1.5 flex justify-between text-xs text-faint"><span>{shortDay(days[0].day)}</span><span>{shortDay(days[days.length - 1].day)}</span></div>
      </div>
      <details className="mt-2 text-[13px]">
        <summary className="min-h-9 cursor-pointer py-2 text-muted hover:text-fg">Show as a table</summary>
        <div className="max-h-56 overflow-y-auto">
          <Table label={title} heads={["Day (UTC)", "Count"]} rows={[...days].reverse().map((day) => [day.day, [day.day, number(day[field])]])} />
        </div>
      </details>
    </Panel>
  );
}

/** Wider than a phone, so it scrolls sideways in its own box. */
function Table({ label, heads, rows }: { label: string; heads: string[]; rows: [key: string, cells: ReactNode[]][] }) {
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full text-left text-sm">
        <thead><tr className="border-b border-line text-[13px] text-faint">{heads.map((head) => <th key={head} scope="col" className="py-2.5 pr-5 font-normal whitespace-nowrap last:pr-0">{head}</th>)}</tr></thead>
        <tbody className="divide-y divide-line">
          {rows.map(([key, cells]) => (
            <tr key={key}>{cells.map((cell, i) => <td key={heads[i]} className="max-w-72 truncate py-2.5 pr-5 whitespace-nowrap tabular-nums last:pr-0">{cell}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Pager({ offset, total, move }: { offset: number; total: number; move: (offset: number) => void }) {
  if (total <= PAGE) return null;
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-[13px] text-muted">
      <p>{number(offset + 1)} to {number(Math.min(offset + PAGE, total))} of {number(total)}</p>
      <div className="flex gap-2">
        <Button kind="quiet" disabled={!offset} onClick={() => move(offset - PAGE)}>Newer</Button>
        <Button kind="quiet" disabled={offset + PAGE >= total} onClick={() => move(offset + PAGE)}>Older</Button>
      </div>
    </div>
  );
}

function Rows<T extends { id: string }>({ title, path, search, heads, cells }: { title: string; path: string; search: string; heads: string[]; cells: (row: T) => ReactNode[] }) {
  const [typed, setTyped] = useState("");
  const [{ q, offset }, setAsked] = useState({ q: "", offset: 0 });
  useEffect(() => {
    if (typed.trim() === q) return;
    const wait = setTimeout(() => setAsked({ q: typed.trim(), offset: 0 }), 300);
    return () => clearTimeout(wait);
  }, [typed, q]);
  const { data, error, reload } = useApi<Page<T>>(`${path}?q=${encodeURIComponent(q)}&offset=${offset}`);
  return (
    <Panel className="mt-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-medium">{title}{data && <span className="font-normal text-muted"> · {number(data.total)}</span>}</h2>
        <div className="w-full sm:w-64"><Input type="search" aria-label={search} placeholder={search} value={typed} onChange={(event) => setTyped(event.target.value)} /></div>
      </div>
      <ErrorNote message={error?.message} retry={reload} />
      {!data && !error && <Loading what={title.toLowerCase()} />}
      {data && (data.rows.length ? <Table label={title} heads={heads} rows={data.rows.map((row) => [row.id, cells(row)])} /> : <p className="py-6 text-sm text-faint">Nothing matches</p>)}
      {data && <Pager offset={offset} total={data.total} move={(next) => setAsked({ q, offset: next })} />}
    </Panel>
  );
}

const plans = { free: <span className="text-muted">Free</span>, paid: <span className="text-ok">Paid</span>, overdue: <span className="text-bad">Payment overdue</span> };

function Home() {
  const { data, error, reload } = useApi<Overview>("admin/overview");
  return (
    <>
      <PageHead title="Admin" note="Every account and workspace, your own included. Only you can open this, and nothing can be changed here." />
      <ErrorNote message={error?.message} retry={reload} />
      {!data && !error && <Loading what="totals" />}
      {data && (
        <>
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile label="Users" value={data.users.total} note={`${number(data.users.week)} joined in 7 days`} />
            <Tile label="Used an agent in 7 days" value={data.usingAgents.week} note={`${number(data.usingAgents.ever)} ever did`} />
            <Tile label="Paid workspaces" value={data.workspaces.paid} note={`of ${number(data.workspaces.total)}, ${number(data.workspaces.overdue)} overdue`} />
            <Tile label="Tickets" value={data.stored.tickets} note={`${number(data.stored.handoffs)} handoffs, ${number(data.stored.notes)} notes`} />
          </dl>
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            <Days title="Sign-ups a day" days={data.days} field="signUps" />
            <Days title="Tickets agents claimed a day" days={data.days} field="claims" />
          </div>
        </>
      )}
      <Rows<UserRow>
        title="Users" path="admin/users" search="Search by email or name" heads={["Email", "Name", "Joined", "Signs in with", "Workspaces", "Agents", "Agent last used"]}
        cells={(user) => [<Link to={`/app/admin/users/${user.id}`} className={link}>{user.email}</Link>, user.name, when(user.createdAt), user.github ? "GitHub" : "Google or email", number(user.workspaces), number(user.agents), when(user.lastAgentUse)]}
      />
      <Rows<WorkspaceRow>
        title="Workspaces" path="admin/workspaces" search="Search by name or email" heads={["Name", "Owner", "Plan", "Members", "Repos", "Tickets", "Claims", "Notes", "Last active", "Created"]}
        cells={(row) => [<Link to={`/app/admin/workspaces/${row.id}`} className={link}>{row.name}</Link>, row.owner, plans[row.plan], number(row.members), number(row.projects), number(row.tickets), number(row.claims), number(row.notes), when(row.lastActive), when(row.createdAt)]}
      />
    </>
  );
}

const back = <Link to="/app/admin" className={link}>Back to Admin</Link>;

function UserScreen() {
  const { id = "" } = useParams();
  const { data, error, reload } = useApi<UserData>(`admin/users/${id}`);
  if (!data) return error ? error.status === 404 ? <Missing title="There's no user at this address">{back}</Missing> : <ErrorNote message={error.message} retry={reload} /> : <Loading what="user" />;
  const { user } = data;
  const github = user.github ? (user.githubAccess ? "GitHub, with access to their repositories" : "GitHub") : "Google or email";
  return (
    <>
      <PageHead title={user.email} note={`${user.name} · joined ${clock(user.createdAt)} · signs in with ${github}`}>{back}</PageHead>
      <Panel title="Workspaces">
        {data.workspaces.length
          ? <Table label="Workspaces" heads={["Name", "Role", "Joined"]} rows={data.workspaces.map((row) => [row.id, [<Link to={`/app/admin/workspaces/${row.id}`} className={link}>{row.name}</Link>, capitalize(row.role), when(row.joinedAt)]])} />
          : <p className="text-sm text-faint">None</p>}
      </Panel>
      <Panel title="Connected agents" className="mt-6">
        {data.agents.length
          ? <Table label="Connected agents" heads={["Name", "App", "Computer", "Workspace", "Access", "Connected", "Last used"]} rows={data.agents.map((row) => [row.id, [row.name, row.clientName ?? "", row.machine ?? "", row.workspace ?? "", row.access === "full" ? "Full" : "Read-only", when(row.createdAt), when(row.lastUsedAt)]])} />
          : <p className="text-sm text-faint">None</p>}
      </Panel>
    </>
  );
}

function WorkspaceScreen() {
  const { id = "" } = useParams();
  return <WorkspaceView key={id} id={id} />;
}

function WorkspaceView({ id }: { id: string }) {
  const { data, error, reload } = useApi<WorkspaceData>(`admin/workspaces/${id}`);
  const [kind, setKind] = useState("tickets");
  if (!data) return error ? error.status === 404 ? <Missing title="There's no workspace at this address">{back}</Missing> : <ErrorNote message={error.message} retry={reload} /> : <Loading what="workspace" />;
  const { workspace, members, counts } = data;
  return (
    <>
      <PageHead title={workspace.name} note={<>{plans[workspace.plan]} · created {clock(workspace.createdAt)} · last active {when(workspace.lastActive)}{workspace.paddleCustomerId && <> · Paddle customer {workspace.paddleCustomerId}</>}</>}>{back}</PageHead>
      <Panel title="Members">
        <Table label="Members" heads={["Email", "Name", "Role", "Joined"]} rows={members.map((row) => [row.id, [<Link to={`/app/admin/users/${row.id}`} className={link}>{row.email}</Link>, row.name, capitalize(row.role), when(row.joinedAt)]])} />
      </Panel>
      <Panel title="What it holds" className="mt-6">
        {!data.contentOpen && <p className="mb-4 text-sm text-muted">You can read these from {longDay(data.contentFrom)}, the date people are told in the app and in the privacy policy. Until then, only the counts show.</p>}
        <div role="group" aria-label="Kind" className="flex flex-wrap gap-2">
          {Object.entries(counts).map(([name, many]) => (
            <button key={name} type="button" disabled={!data.contentOpen} aria-pressed={data.contentOpen && kind === name} onClick={() => setKind(name)} className="min-h-9 cursor-pointer rounded-lg border border-line px-3 text-sm text-muted hover:text-fg disabled:cursor-default disabled:hover:text-muted aria-pressed:bg-raised aria-pressed:text-fg">
              {capitalize(kindName(name))} <span className="text-faint tabular-nums">{number(many)}</span>
            </button>
          ))}
        </div>
        {data.contentOpen && <Contents key={kind} workspaceId={id} kind={kind} />}
      </Panel>
    </>
  );
}

/** What people read for a kind. The kind itself is named after its table. */
const kindName = (kind: string) => (kind === "projects" ? "repos" : kind);

function Contents({ workspaceId, kind }: { workspaceId: string; kind: string }) {
  const [offset, setOffset] = useState(0);
  const { data, error, reload } = useApi<Page<Content>>(`admin/workspaces/${workspaceId}/content?kind=${kind}&offset=${offset}`);
  if (!data) return error ? <ErrorNote message={error.message} retry={reload} className="mt-4" /> : <Loading what={kindName(kind)} />;
  if (!data.rows.length) return <p className="pt-6 pb-2 text-sm text-faint">None</p>;
  return (
    <>
      <ul className="mt-4 divide-y divide-line border-t border-line">
        {data.rows.map((row) => {
          const head = (
            <>
              <span className="block text-sm font-medium wrap-anywhere">{row.title || "No ticket"}</span>
              <span className="mt-0.5 block text-[13px] wrap-anywhere text-faint">{row.meta && `${row.meta} · `}{clock(row.at)}</span>
            </>
          );
          return (
            <li key={row.id}>
              {row.body ? (
                <details>
                  <summary className="cursor-pointer py-3 marker:text-faint"><span className="inline-block w-[calc(100%-1.5rem)] align-top">{head}</span></summary>
                  <p className="pb-4 pl-4 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-muted">{row.body}</p>
                </details>
              ) : <div className="py-3 pl-4">{head}</div>}
            </li>
          );
        })}
      </ul>
      <Pager offset={offset} total={data.total} move={setOffset} />
    </>
  );
}
