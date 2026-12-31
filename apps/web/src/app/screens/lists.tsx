// Home and the screens that are one list.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Link } from "react-router";
import { Button, buttonClass, dimmed } from "../../components/ui/Button";
import { Empty, ErrorNote, Loading } from "../../components/ui/feedback";
import { api, useAction, useApi, useWorkspace } from "../api";
import { ago, backlogRows, count, readHome, reposKey, tooSoonAfterChange, triageState, workPath, yourTeams } from "../logic";
import { AddRepoDialog } from "../Overlays";
import { Named, PageHead, Panel, passFocusTo, useKeptFocus, WorkList } from "../parts";
import ConnectScreen from "./ConnectScreen";
import type { HomeData, Notification, WorkItem } from "../types";

function Sessions({ sessions }: { sessions: HomeData["inFlight"] }) {
  return (
    <ul className="divide-y divide-line">
      {sessions.map((session) => {
        const body = (
          <>
            <span className="flex items-center gap-2 text-sm font-medium">
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-ok" />
              <span className="min-w-0 break-words">{session.workItem ? <Named item={session.workItem} /> : "No work item"}</span>
            </span>
            <span className="mt-0.5 block pl-3.5 text-[13px] break-words text-faint">{[session.actorName, session.machine || "unknown computer", session.accountHint, `started ${ago(session.startedAt)}`].filter(Boolean).join(" · ")}</span>
          </>
        );
        return (
          <li key={session.id}>
            {session.workItemId ? <Link to={workPath({ id: session.workItemId, number: session.workItem?.number ?? null })} className="-mx-2 block rounded-lg px-2 py-3 hover:bg-raised">{body}</Link> : <div className="py-3">{body}</div>}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * When a row goes while focus is in it, moves focus on instead of letting it fall to the top of the page.
 * A row this person didn't decide goes to the heading, so their next press of Enter can't accept another ticket.
 */
function passFocusOn(box: HTMLElement, decided: boolean) {
  const row = box.closest("li")!;
  const focused = document.activeElement;
  if (!row.contains(focused)) return;
  const same = `[data-decide="${focused?.getAttribute("data-decide") || "next"}"]`;
  const buttons = Array.from(row.parentElement!.querySelectorAll<HTMLElement>(same));
  const at = buttons.findIndex((button) => row.contains(button));
  const heading = row.closest("section")?.querySelector("h2") ?? document.querySelector("h1");
  const neighbours = decided ? [...buttons.slice(at + 1), ...buttons.slice(0, at).reverse()] : [];
  passFocusTo(heading, neighbours);
}

/** Asks for `me` once for each change in Triage that the sidebar doesn't have, or when a team is new. */
function useKnownTriage(waiting: WorkItem[] | undefined, backlogByTeam?: Record<string, number>) {
  const { me, refreshMe } = useWorkspace();
  const { shown, known } = triageState(waiting ?? [], me.teams, backlogByTeam);
  useEffect(() => {
    if (waiting && shown !== known) void refreshMe();
  }, [waiting && shown]);
}

/** Home's data, for the screens that show it. */
function useHome() {
  const { me, refreshMe } = useWorkspace();
  const reply = useApi<Record<string, unknown>>("home", { live: true });
  const home = { ...reply, data: useMemo(() => reply.data && readHome(reply.data), [reply.data]) };
  useKeptFocus();
  // The sidebar and the lists take repos from `me`, which doesn't refresh by itself. Runs only when Home's repos
  // change, so it asks once even if `me` still differs afterwards.
  const repos = home.data && reposKey(home.data.repos);
  useEffect(() => {
    if (repos && repos !== reposKey(me.repos)) void refreshMe();
  }, [repos]);
  useKnownTriage(home.data?.inbox, home.data?.backlogByTeam);
  return home;
}

/** A follow-up waits in Triage until a person accepts or drops it. */
function Decide({ item }: { item: WorkItem }) {
  const { refresh } = useWorkspace();
  const change = useAction();
  // Stays set: the row is on screen until the list has loaded again, and mustn't be decided twice.
  const [sent, setSent] = useState<"next" | "dropped" | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // The same, for the cleanup below, which only sees what the first render saw.
  const decided = useRef(false);
  // A layout effect's cleanup runs while the row is still in the page.
  useLayoutEffect(() => {
    const element = box.current;
    return () => {
      if (element) passFocusOn(element, decided.current);
    };
  }, []);
  // New data can put this row's buttons under a pointer that was aimed at another ticket's. Whenever the list's data
  // changed, `item` is a new object in every row.
  const changedAt = useRef(0);
  useLayoutEffect(() => {
    changedAt.current = performance.now();
  }, [item]);
  if (!item.follows) return null;
  const off = change.busy || sent !== null;
  const decide = (event: MouseEvent, status: "next" | "dropped") => {
    if (off || tooSoonAfterChange(event, changedAt.current)) return;
    void change.run(async () => {
      await api(`work/${item.id}`, { method: "PATCH", body: { status } });
      decided.current = true;
      setSent(status);
      await refresh();
    });
  };
  return (
    <>
      <div ref={box} className="flex gap-2 px-4 pb-3 pl-9 sm:py-3 sm:pl-0">
        <Button data-decide="next" className={dimmed} aria-disabled={off} aria-label={`Accept ${item.title}`} onClick={(event) => decide(event, "next")}>Accept</Button>
        <Button data-decide="dropped" kind="quiet" className={dimmed} aria-disabled={off} aria-label={`Drop ${item.title}`} onClick={(event) => decide(event, "dropped")}>Drop</Button>
        {/* Says it was saved, in case the list can't load again. */}
        <span role="status" className="self-center text-[13px] text-muted empty:-ml-2">{sent && (sent === "next" ? "Accepted" : "Dropped")}</span>
      </div>
      <ErrorNote message={change.error} className="mx-4 mb-3 basis-full" />
    </>
  );
}

export const followUpActions = (item: WorkItem) => <Decide item={item} />;

export function HomeScreen() {
  const { me } = useWorkspace();
  const flag = `versolle.skipConnect.${me.user.id}`;
  const [skipped, setSkipped] = useState(() => localStorage.getItem(flag) === "1");
  const skip = () => {
    localStorage.setItem(flag, "1");
    setSkipped(true);
  };
  return me.agentConnected || skipped ? <Dashboard /> : <ConnectScreen gate onSkip={skip} />;
}

/** Only how many, for each board that has any. The tickets are there. */
function Backlog({ home }: { home: HomeData }) {
  const { me } = useWorkspace();
  const rows = backlogRows(home, me.teams);
  if (!rows) return null;
  return (
    <section>
      <h2 className="mb-3 text-sm font-medium">Backlog <span className="ml-1 font-normal text-faint">{home.backlog}</span></h2>
      {rows.length ? (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {rows.map(({ name, to, many }) => {
            const line = "flex min-h-11 items-center justify-between gap-4 px-4 py-2 text-sm";
            const words = <><span className="min-w-0 break-words">{name}</span><span className="shrink-0 text-muted">{count(many, "ticket")}</span></>;
            return (
              <li key={to ?? name}>
                {to ? <Link to={to} className={`${line} transition-colors hover:bg-raised focus-visible:-outline-offset-2`}>{words}</Link> : <span className={line}>{words}</span>}
              </li>
            );
          })}
        </ul>
      ) : <WorkList items={[]} />}
    </section>
  );
}

function Dashboard() {
  const { me } = useWorkspace();
  const { data, error, reload } = useHome();
  const [creating, setCreating] = useState(false);
  const groups: [string, WorkItem[], typeof followUpActions?][] = data ? [["Needs you", data.needsYou], ["Active", data.active], ["Next", data.next], ["Triage", data.inbox, followUpActions]] : [];
  // A ticket needs no repo.
  const hasWork = Boolean(data && (me.repos.length || data.backlog || groups.some(([, items]) => items.length)));
  const sorts = !me.teams.length || me.teams.some((team) => team.triage);
  return (
    <>
      <PageHead title="What needs attention" note="Repos, blocked work, and sessions on every computer.">
        <Button onClick={() => setCreating(true)}>Add repo</Button>
      </PageHead>
      <ErrorNote message={error?.message} retry={reload} className="mb-6" />
      {!data && !error && <Loading what="your work" />}
      {data && !me.repos.length && (
        <Empty title="Your repos appear here" className={hasWork ? "mb-8" : ""}>
          {me.agentConnected
            ? <p>Start a session in a repo. In a repo that Versolle doesn't know yet, ask your agent to track the work there, and it adds the repo, with the rules, context, notes and tasks your agents share.</p>
            : <p>Connect your coding agent and it adds each repo it works in, with the rules, context, notes and tasks your agents share.</p>}
          {!me.agentConnected && <Link to="/app/connect" className={`mt-5 ${buttonClass("main", "small")}`}>Connect your coding agent</Link>}
        </Empty>
      )}
      {data && hasWork && (
        <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,1fr)_320px]">
          <div className="grid min-w-0 gap-8">
            {groups.filter(([title, items]) => title !== "Triage" || sorts || items.length).map(([title, items, actions]) => (
              <section key={title}>
                <h2 className="mb-3 text-sm font-medium">{title} <span className="ml-1 font-normal text-faint">{items.length}</span></h2>
                <WorkList items={items} actions={actions} />
              </section>
            ))}
            <Backlog home={data} />
          </div>
          <Panel title="In flight">
            {data.inFlight.length ? <Sessions sessions={data.inFlight} /> : <p className="text-sm text-faint">No agent is working right now</p>}
          </Panel>
        </div>
      )}
      {creating && <AddRepoDialog onClose={() => setCreating(false)} />}
    </>
  );
}

/** Says that nothing waits because Triage is off, and where that can be changed. */
export function TriageOff({ teamKey }: { teamKey: string }) {
  return <Empty title="Triage is off">New work goes to Backlog. You can turn Triage on in <Link to={`/app/settings/teams/${teamKey}`} className="text-fg underline underline-offset-4">Settings</Link>.</Empty>;
}

/** Triage of all your teams. Emails, notifications and agents link here. */
export function InboxScreen() {
  const { me } = useWorkspace();
  const { data, error, reload } = useApi<WorkItem[]>("work?status=inbox");
  useKnownTriage(data ?? undefined);
  const mine = yourTeams(me.teams);
  // A ticket of a team that isn't known yet, or that an old Worker sent, shows too.
  const items = data?.filter(({ teamId }) => !teamId || mine.some(({ id }) => id === teamId) || !me.teams.some(({ id }) => id === teamId));
  const off = mine.length > 0 && !mine.some((team) => team.triage);
  return (
    <>
      <PageHead title="Triage" note={me.teams.length > 1 ? "New work in your teams that hasn't been sorted yet." : "New work that hasn't been sorted yet."} />
      <ErrorNote message={error?.message} retry={reload} className="mb-6" />
      {!items && !error && <Loading what="triage" />}
      {items && (off && !items.length ? <TriageOff teamKey={mine[0].key} /> : <WorkList items={items} empty="Nothing to sort" actions={followUpActions} />)}
    </>
  );
}

export function NeedsYouScreen() {
  const { data, error, reload } = useHome();
  return (
    <>
      <PageHead title="Needs you" note="Blocked work, and work that's built but not released." />
      <ErrorNote message={error?.message} retry={reload} className="mb-6" />
      {data ? <WorkList items={data.needsYou} empty="Nothing is waiting for you" /> : !error && <Loading what="work" />}
    </>
  );
}

export function InFlightScreen() {
  const { data, error, reload } = useHome();
  return (
    <>
      <PageHead title="In flight" note="Sessions that are open now." />
      <ErrorNote message={error?.message} retry={reload} className="mb-6" />
      {!data && !error && <Loading what="sessions" />}
      {data && !data.inFlight.length && <Empty title="No open sessions">When an agent claims a task, its session shows up here.</Empty>}
      {!!data?.inFlight.length && <Panel><Sessions sessions={data.inFlight} /></Panel>}
    </>
  );
}

export function NotificationsScreen() {
  const { refreshMe } = useWorkspace();
  const { data, error, reload } = useApi<Notification[]>("notifications");
  // Opening the link matters more than marking it read, so a failure here stays quiet.
  const markRead = (note: Notification) => {
    if (!note.readAt) api(`notifications/${note.id}`, { method: "POST" }).then(() => Promise.all([refreshMe(), reload()]), () => undefined);
  };
  return (
    <>
      <PageHead title="Notifications" note="Assignments, blocked work, and handoffs." />
      <ErrorNote message={error?.message} retry={reload} className="mb-6" />
      {!data && !error && <Loading what="notifications" />}
      {data && !data.length && <Empty title="Nothing new" />}
      {!!data?.length && (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {data.map((note) => (
            <li key={note.id}>
              <Link to={note.href} onClick={() => markRead(note)} className="flex gap-3 px-4 py-3 hover:bg-raised focus-visible:-outline-offset-2">
                <span className="flex h-5 items-center"><span aria-hidden className={`size-2 rounded-full ${note.readAt ? "" : "bg-fg"}`} /></span>
                <span className="min-w-0 flex-1">
                  <span className={`block text-sm ${note.readAt ? "text-muted" : "font-medium"}`}>{note.title}{!note.readAt && <span className="sr-only"> (new)</span>}</span>
                  <span className="mt-0.5 block text-[13px] break-words text-muted">{note.body}</span>
                </span>
                <span className="shrink-0 text-[13px] text-faint">{ago(note.createdAt)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
