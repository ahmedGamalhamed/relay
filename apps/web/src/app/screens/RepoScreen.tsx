import { ExternalLink } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Navigate, useLocation, useParams, useSearchParams } from "react-router";
import { Button, LinkButton } from "../../components/ui/Button";
import { Field, Input, Select, Textarea } from "../../components/ui/controls";
import { Empty, ErrorNote, Loading } from "../../components/ui/feedback";
import { siteName } from "../../lib/site";
import { api, useApi, useWorkspace } from "../api";
import { Board, fullScreen } from "../Board";
import { AskFirst } from "../board/AskFirst";
import { DisplayMenu } from "../board/DisplayMenu";
import { FilterBar } from "../board/FilterBar";
import { fromFilter, fromIssuesTab, fromListTab } from "../board/filters";
import { NewTicketButton, type Start } from "../board/NewTicketButton";
import { prefsPage } from "../board/prefs";
import { useBoard } from "../board/useBoard";
import { useDisplay } from "../board/useDisplay";
import { useFilter } from "../board/useFilter";
import { useOpenTicket, type OpenTicket } from "../board/useOpenTicket";
import FormDialog from "../FormDialog";
import { GoneNote } from "../Leave";
import { agentName, ago, boardError, changedFields, count, isMissing } from "../logic";
import { CaptureDialog } from "../Overlays";
import { Checks, Missing, PageHead, Panel, useGone, useKeptFocus, useKnownColumns, useOpenedIn } from "../parts";
import type { GithubData, Repo, RepoAround, Untracked } from "../types";
import { ContextAndRules } from "./ContextScreen";
import { NotesPanel } from "./NotesPanel";
import { RecentChanges } from "./RecentChanges";

const tabs = ["board", "github", "context", "notes"] as const;
const tabNames = { board: "Board", github: "GitHub", context: "Context", notes: "Notes" };

export default function RepoScreen() {
  const { slug = "" } = useParams();
  const { pathname, search, hash, state } = useLocation();
  const [listOf, setListOf] = useState<string | null>(null); // The repo whose old List tab was asked for.
  const issues = fromIssuesTab(search);
  if (issues) return <Navigate replace state={state} to={pathname + issues + hash} />;
  const list = fromListTab(search);
  if (list !== null && listOf !== slug) setListOf(slug);
  if (list === null && listOf !== null && listOf !== slug) setListOf(null); // Coming back to that repo later doesn't ask for it again.
  if (list !== null) return <Navigate replace state={state} to={pathname + list + hash} />;
  return <RepoView key={slug} slug={slug} asList={listOf === slug} onLayout={() => setListOf(null)} />;
}

/** `asList`: until the person chooses a layout, or goes to another page. */
type RepoProps = { slug: string; asList: boolean; onLayout: () => void };

function RepoView({ slug, asList, onLayout }: RepoProps) {
  const [busy, setBusy] = useState(false); // In the middle of a drag, nothing may move the board.
  const [isSaving, setIsSaving] = useState(false);
  const { data, error, reload } = useApi<RepoAround>(`repos/${slug}?items=0`, { live: true, paused: busy });
  const beside = useOpenTicket();
  const [params, setParams] = useSearchParams();
  const tab = tabs.find((name) => name === params.get("tab")) || "board";
  const [editing, setEditing] = useState(false);
  const [tick, setTick] = useState(0);
  const changed = () => setTick((n) => n + 1);
  const isGone = isMissing(error);
  const goes = useGone(isGone, data !== null);
  const openedIn = useOpenedIn();
  if (goes) return <Missing title="This repo doesn't exist"><p>It may be in another workspace.</p></Missing>;
  if (!data) return error ? <ErrorNote message={error.message} retry={reload} /> : <Loading what="repo" />;

  const { repo } = data;
  // The ticket is only beside the board.
  const goTo = (name: (typeof tabs)[number]) =>
    setParams(() => {
      const next = new URLSearchParams(location.search); // The router can be a moment behind it, when a filter has just changed.
      next.delete("ticket");
      if (name === "board") next.delete("tab");
      else next.set("tab", name);
      return next;
    });
  const isBoard = tab === "board";
  return (
    <div className={isBoard ? fullScreen : ""}>
      <PageHead title={repo.name} note={repo.description}>
        {repo.repoUrl && <a href={repo.repoUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center gap-1.5 px-2 text-sm text-muted hover:text-fg">Open repo<ExternalLink aria-hidden className="size-3.5" /></a>}
        <Button kind="quiet" onClick={() => setEditing(true)}>Edit</Button>
      </PageHead>
      {isGone ? <GoneNote what="repo" openedIn={openedIn} /> : <ErrorNote message={error?.message} retry={reload} className="mb-6" />}
      {repo.repoUrl && repo.mergesProblem === "no_access" && (
        <Panel className="mb-6">
          <p className="text-sm leading-relaxed text-muted"><span className="text-fg">{siteName} can't see this repo's merges.</span> Sign in with GitHub using an account that can open the repo, and it checks again within a few minutes.</p>
          <div className="mt-4"><GithubSignIn /></div>
        </Panel>
      )}
      <nav aria-label="Repo" className="-mx-5 mb-6 flex overflow-x-auto border-b border-line px-5 lg:-mx-9 lg:px-9">
        {tabs.map((name) => (
          <button key={name} type="button" aria-current={tab === name ? "page" : undefined} onClick={() => goTo(name)}
            className={`min-h-11 shrink-0 cursor-pointer border-b px-3 text-sm transition-colors focus-visible:-outline-offset-2 ${tab === name ? "border-fg text-fg" : "border-transparent text-muted hover:text-fg"}`}>{tabNames[name]}</button>
        ))}
      </nav>
      {(isBoard || isSaving) && <Tickets repo={repo} isBoard={isBoard} asList={asList} onLayout={onLayout} busy={busy} onBusy={setBusy} onSaving={setIsSaving} beside={beside} workspaceId={isGone ? openedIn : undefined} />}
      {isBoard && !!data.untracked.length && <UntrackedSessions sessions={data.untracked} />}
      {tab === "github" && (repo.repoUrl ? <Github slug={slug} /> : (
        <Empty title="Connect a GitHub repo">
          <p>Add the repo's address to see its branches, pull requests and issues here.</p>
          <Button className="mt-5" onClick={() => setEditing(true)}>Add address</Button>
        </Empty>
      ))}
      {tab === "context" && <><ContextAndRules repoId={repo.id} refresh={tick} onChanged={changed} /><RecentChanges repoId={repo.id} refresh={tick} onChanged={changed} /></>}
      {tab === "notes" && <><NotesPanel repoId={repo.id} refresh={tick} onChanged={changed} /><RecentChanges repoId={repo.id} refresh={tick} onChanged={changed} /></>}
      {editing && <EditRepo repo={repo} onClose={() => setEditing(false)} />}
    </div>
  );
}

type TicketsProps = Pick<RepoProps, "asList" | "onLayout"> & { repo: Repo; isBoard: boolean; busy: boolean; onBusy: (busy: boolean) => void; onSaving: (isSaving: boolean) => void; beside: OpenTicket; workspaceId?: string };

/** The repo's tickets. The other tabs don't ask for them, and only have this until every change is saved: it can have a question. */
function Tickets({ repo, isBoard, asList, onLayout, busy, onBusy, onSaving, beside, workspaceId }: TicketsProps) {
  const filter = useFilter(true);
  const { board, error, reload, ahead: _, isSaving, question, again, ...rest } = useBoard({ repo: repo.slug }, busy, filter.shown);
  useEffect(() => onSaving(isSaving), [isSaving]);
  // The columns of a board for several teams are statuses.
  useKnownColumns(board?.shared ? board.columns.map(({ id }) => ({ columnId: id })) : undefined);
  useKeptFocus();
  const { me } = useWorkspace();
  const shared = board?.shared ?? false;
  const display = useDisplay({ page: prefsPage(me.user.id, { repo: repo.id }), shared, manyRepos: false, asList, onLayout });
  const [adding, setAdding] = useState<Start | null>(null);
  if (!board) return error ? <ErrorNote message={boardError(error)} retry={reload} /> : <Loading what="tickets" />;
  if (!isBoard) return <AskFirst question={question} />;
  return (
    <>
      {/* The page says it when the repo is gone. */}
      <ErrorNote message={error && !isMissing(error) ? boardError(error) : null} retry={reload} className="mb-6" />
      <FilterBar filter={filter} left={rest.left} again={again} onRepo>
        <DisplayMenu display={display} shared={shared} onRepo />
        <NewTicketButton columns={board.columns} onOpen={setAdding} />
      </FilterBar>
      <Board {...rest} board={board} reload={reload} filter={filter.shown} repoId={repo.id} onClear={filter.clear} display={display} teamId={shared ? me.teams[0]?.id : undefined} isBusy={busy} onBusy={onBusy} beside={beside} />
      <AskFirst question={question} />
      {adding && <CaptureDialog adding repoId={repo.id} column={adding.column} given={fromFilter(filter.filter)} workspaceId={workspaceId} onClose={() => setAdding(null)} />}
    </>
  );
}

function EditRepo({ repo, onClose }: { repo: Repo; onClose: () => void }) {
  const { me, refresh } = useWorkspace();
  // As the dialog opened. Only what changed is sent: "yes" starts a check on GitHub, the page can be a moment old, and
  // nobody else's change since is undone.
  const [before] = useState({
    description: repo.description || "",
    repoUrl: repo.repoUrl || "",
    mergeReleases: repo.mergeReleases || "",
    requiredChecks: repo.requiredChecks.join("\n"),
    requireProof: repo.requireProof ? "yes" : "",
    team: repo.teamId ?? me.teams[0]?.id ?? "",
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
      title={`Edit ${repo.name}`}
      action="Save repo"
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
        await api(`repos/${repo.slug}`, { method: "PATCH", body });
        await refresh();
      }}
    >
      <Field label="Description"><Textarea {...field("description")} /></Field>
      <Field label="GitHub repo"><Input {...field("repoUrl")} placeholder="https://github.com/org/repo" /></Field>
      {me.teams.length > 1 && (
        <Field label="Team for new tickets">
          <Select {...field("team")}>
            {me.teams.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </Select>
        </Field>
      )}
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
  const { data, error, reload } = useApi<GithubData>(`repos/${slug}/github`);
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
