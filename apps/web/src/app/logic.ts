// The app's rules that need no browser, so the tests can run them.
import { CLOSED_STATUSES, COLUMN_NAMES, parseNumber, WORK_STATUSES, type WorkStatus } from "@relay/shared";
import { PASSED, readProof, type Proof } from "../lib/proof.ts";
import type { Column, HomeData, Me, Team, WorkData } from "./types.ts";

/** Where to send someone whose session ended, so they come back to the same screen. */
export function signInPath({ pathname, search }: { pathname: string; search: string }) {
  return `/login?next=${encodeURIComponent(pathname + search)}`;
}

/** Where to go after signing in. Only this site's own paths: anything else opens the workspace. */
export function afterSignIn(search: string) {
  const next = new URLSearchParams(search).get("next") || "";
  return next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") ? next : "/app";
}

/** A plain C opens Capture. With Ctrl or Cmd it's a copy. */
export function opensCapture(event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }, typing: boolean) {
  return !typing && event.key.toLowerCase() === "c" && !event.ctrlKey && !event.metaKey && !event.altKey;
}

/**
 * Whether a click on a row's button came so soon after the list changed that it was meant for another row. A key press
 * (detail 0) always counts, because focus moves with the button.
 */
export function tooSoonAfterChange(click: { detail: number; timeStamp: number }, changedAt: number) {
  return click.detail !== 0 && click.timeStamp - changedAt < 500;
}

/** The same text for the same repos, in any order. Only what the sidebar and the lists show of them counts. */
export function reposKey(repos: { id: string; name: string; slug: string; repoUrl: string | null }[]) {
  return JSON.stringify(repos.map(({ id, name, slug, repoUrl }) => [id, name, slug, repoUrl]).sort(([a], [b]) => (a! < b! ? -1 : 1)));
}

/** What to save after an edit. Sending other fields too would put their old values back. */
export function changedField(name: string, before: string, after: string): Record<string, string> | null {
  return before === after ? null : { [name]: after };
}

/** The same for a form with several fields. */
export function changedFields(before: Record<string, string>, after: Record<string, string>): Record<string, string> | null {
  const changes = Object.keys(after).map((name) => changedField(name, before[name], after[name]));
  return changes.some(Boolean) ? Object.assign({}, ...changes) : null;
}

/** Whether restoring a note's version would also move it: the snapshot holds the place the note was in then. */
export function restoreMovesNote(
  revision: { entityType: string; snapshot: Record<string, unknown> | null },
  place: { repoId: string | null; topicId: string | null },
) {
  const { entityType, snapshot } = revision;
  if (entityType !== "note" || !snapshot) return false;
  return (snapshot.repoId ?? null) !== (place.repoId ?? null) || (snapshot.topicId ?? null) !== (place.topicId ?? null);
}

/** The message in a failed reply. */
export function errorText(reply: string, status: number) {
  try {
    const { error } = JSON.parse(reply) as { error?: unknown };
    if (typeof error === "string" && error) return error;
  } catch {
    // Not from our API.
  }
  return `Something went wrong (error ${status}). Try again.`;
}

/** The page a repo has now, for its address from when repos were called projects. */
export const repoAddress = ({ pathname, search, hash }: { pathname: string; search: string; hash: string }) =>
  pathname.replace("/app/projects/", "/app/repos/") + search + hash;

/** Goes with a new address for the page that is open, so that it isn't treated as another screen. */
export const SAME_PAGE = { samePage: true };

/** Whether what was asked for isn't there. An old Worker answers "Not found" for an address it doesn't know. */
export const isMissing = (error: { status: number; message: string } | null) => error?.status === 404 && error.message !== "Not found";

type OldReply = Record<string, unknown>;
/** The reply of `me`. An old Worker, which a new page can get during a deploy, calls repos projects and has no teams. */
export function readMe({ projects, ...me }: OldReply): Me {
  return { ...me, repos: me.repos ?? projects ?? [], teams: me.teams ?? [], columns: me.columns ?? [] } as Me;
}
/** The same for Home's. */
export function readHome({ projects, backlogByProject, ...home }: OldReply): HomeData {
  return { ...home, repos: home.repos ?? projects ?? [], ...(backlogByProject !== undefined && { backlogByRepo: backlogByProject }) } as HomeData;
}
/** The same for a ticket's page. */
export function readTicket({ project, item, ...ticket }: OldReply): WorkData {
  const { projectId, ...rest } = item as OldReply;
  return { ...ticket, repo: ticket.repo ?? project ?? null, item: { ...rest, repoId: rest.repoId ?? projectId ?? null } } as WorkData;
}

/**
 * A repo for the server, in an address and in what is sent. An old Worker only reads projectId, and without it takes a
 * repo's rule, note or page for the whole workspace's. Can go with Release 3, as the old names in `me` and `home`.
 */
export const repoQuery = (repoId: string) => `repoId=${repoId}&projectId=${repoId}`;
export const repoFields = (repoId: string | undefined) => ({ repoId: repoId || null, projectId: repoId || null });

export const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Where a ticket's page is. An old Worker's ticket has no number until the next start. */
export const workPath = ({ id, number }: { id: string; number?: string | null }) => `/app/work/${number ?? id}`;

/**
 * What a list says when it was sent only the latest tickets of a finished status. `shown` are those that the filters
 * leave, and older ones could match them too. A column can have only older ones.
 */
export function latestOf({ shown, loaded, all }: { shown: number; loaded: number; all: number }) {
  if (all && !loaded) return `${count(all, "older ticket")}, not shown here`;
  return all > loaded ? `${shown < loaded ? "from the" : "the"} latest ${loaded} of ${all}` : null;
}

/** How many tickets a repo has in a finished status. An old Worker doesn't say, but it sends them all. */
export const closedIn = ({ closed }: { closed?: Record<string, number> }, status: string) => closed?.[status] ?? 0;

/** The repos with tickets in Backlog, and how many. Null from an old Worker, which doesn't say. */
export const backlogOf = <T extends { id: string }>({ repos, backlogByRepo: counts }: { repos: T[]; backlogByRepo?: Record<string, number> }) =>
  counts ? repos.flatMap((repo) => (counts[repo.id] ? [{ repo, many: counts[repo.id] }] : [])) : null;

/** Where a team's board is. */
export const boardPath = ({ key }: { key: string }) => `/app/team/${key}`;

/** The lines of Home's Backlog, each with the board its tickets are on: the teams, or with one team the repos. Null from an old Worker. */
export function backlogRows(home: HomeData, teams: Team[]): { name: string; to: string | null; many: number }[] | null {
  const repos = backlogOf(home);
  const { backlogByTeam: counts } = home;
  if (!repos) return null;
  if (counts && teams.length > 1) return teams.flatMap((team) => (counts[team.id] ? [{ name: team.name, to: boardPath(team), many: counts[team.id] }] : []));
  const without = backlogWithoutRepo(home);
  return [
    ...repos.map(({ repo, many }) => ({ name: repo.name, to: `/app/repos/${repo.slug}`, many })),
    ...(without > 0 ? [{ name: "No repo", to: teams[0] ? boardPath(teams[0]) : null, many: without }] : []),
  ];
}

/** How many tickets in Backlog have no repo, so that the list adds up to the count above it. */
export const backlogWithoutRepo = ({ backlog = 0, backlogByRepo = {} }: { backlog?: number; backlogByRepo?: Record<string, number> }) =>
  backlog - Object.values(backlogByRepo).reduce((sum, many) => sum + many, 0);

/** The teams in someone's sidebar: the ones they are in, or all when they are in none. */
export function yourTeams<T extends { mine: boolean }>(teams: T[]): T[] {
  const mine = teams.filter((team) => team.mine);
  return mine.length ? mine : teams;
}

/** The sidebar's groups for those teams, in their order. A workspace with one team never reads its name. */
export function teamGroups(teams: Pick<Team, "name" | "triage" | "mine">[]): { heading: string; links: ("Triage" | "Board")[] }[] {
  if (!teams.length) return [{ heading: "Tickets", links: ["Triage"] }]; // from an old Worker, which has no boards
  return yourTeams(teams).map(({ name, triage }) => ({ heading: teams.length === 1 ? "Tickets" : name, links: triage ? ["Triage", "Board"] : ["Board"] }));
}

/** A column on a board. For tickets of several teams it is a status, and then that is its id too. */
export type BoardColumn = {
  id: string;
  name: string;
  status: WorkStatus;
  hidden: boolean;
  /** Triage of a team that turned it off. Nothing goes there, but a Worker from before teams can leave a ticket in it. */
  off?: true;
};
const EIGHT: BoardColumn[] = WORK_STATUSES.map((status) => ({ id: status, name: COLUMN_NAMES[status], status, hidden: false }));

/** The columns for a board with tickets of these teams: the team's own when it is one, and else the eight statuses. */
export function boardColumns(teams: Pick<Team, "id" | "triage">[], columns: Column[]): BoardColumn[] {
  const own = teams.length === 1 ? columns.filter((column) => column.teamId === teams[0].id) : [];
  if (!own.length) return EIGHT;
  return own.map(({ id, name, status, hidden }) => ({ id, name, status, hidden, ...(status === "inbox" && !teams[0].triage && { hidden: true, off: true as const }) }));
}

/** Where a column's tickets go when it is deleted: the next one of its status, or the one before it. None for the only one, which stays. */
export function columnAfter(columns: Column[], id: string): Column | undefined {
  const { teamId, status } = columns.find((column) => column.id === id)!;
  const same = columns.filter((column) => column.teamId === teamId && column.status === status);
  const at = same.findIndex((column) => column.id === id);
  return same[at + 1] ?? same[at - 1];
}

type Placed = { status: string; columnId?: string | null };
/** The column a ticket is in, or the first of its status when that column isn't here. */
export function columnOn(item: Placed, columns: BoardColumn[]): BoardColumn | undefined {
  const fits = columns.filter((column) => column.status === item.status);
  return fits.find((column) => column.id === item.columnId) ?? fits[0];
}

/** Each column with its tickets, without a Triage that is off and empty. */
export function inColumns<T extends Placed>(columns: BoardColumn[], items: T[]): { column: BoardColumn; items: T[] }[] {
  const lists = new Map(columns.map((column) => [column, [] as T[]]));
  for (const item of items) lists.get(columnOn(item, columns)!)?.push(item);
  return columns.map((column) => ({ column, items: lists.get(column)! })).filter(({ column, items }) => !column.off || items.length);
}

/** What to send to put a ticket in a column. Another column of its status is only another place for it. */
export const columnChange = (item: { status: string }, { id, status }: BoardColumn): Record<string, string> => ({
  ...(item.status !== status && { status }),
  ...(id !== status && { columnId: id }),
});

/** A card dropped on a column: how it looks while that is saved, and what to send. */
export const droppedOn = <T extends Placed & { proof?: string | null }>(item: T, column: BoardColumn) => ({
  card: { ...(item.status === column.status ? item : moved(item, column.status)), ...(column.id !== column.status && { columnId: column.id }) },
  change: columnChange(item, column),
});

/** The repo or the team that an address in the app shows. A ticket's number tells its team. */
export function onScreen(pathname: string, { repos, teams }: Pick<Me, "repos" | "teams">) {
  const [, page, name = ""] = pathname.match(/^\/app\/(repos|team|settings\/teams|work)\/([^/]+)/) ?? [];
  const key = page === "work" ? parseNumber(name)?.key : name.toUpperCase();
  return {
    repoId: page === "repos" ? repos.find((repo) => repo.slug === name)?.id : undefined,
    teamId: page && page !== "repos" ? teams.find((team) => team.key === key)?.id : undefined,
  };
}

/** The team a new ticket starts in: the one on screen, the one for the repo on screen, or else the person's first. */
export function newTicketTeam({ repos, teams }: Pick<Me, "repos" | "teams">, { repoId, teamId }: { repoId?: string; teamId?: string }): Team | undefined {
  const repo = repos.find(({ id }) => id === repoId);
  return teams.find(({ id }) => id === teamId) ?? (repo ? (teams.find(({ id }) => id === repo.teamId) ?? teams[0]) : yourTeams(teams)[0]);
}

/** The column a new ticket goes to: the one asked for, or in another team the first of its status. Backlog where Triage is off. */
export function newTicketColumn(columns: BoardColumn[], { id, status }: Pick<BoardColumn, "id" | "status">): BoardColumn {
  const open = columns.filter((column) => !column.off);
  return (columnOn({ status, columnId: id }, open) ?? columnOn({ status: "backlog" }, open))!;
}

/**
 * The same text while the sidebar and the forms have what a team's page shows: its name, key, columns and how many tickets
 * wait in Triage. They are only counted for the teams in the sidebar, so a team outside it counts as having none.
 */
export function teamState(team: Pick<Team, "id" | "name" | "key" | "triage">, waiting: number, columns: Column[] = []) {
  const own = columns.filter(({ teamId }) => teamId === team.id).map(({ id, name, status, hidden }) => [id, name, status, hidden]);
  return JSON.stringify([team.id, team.name, team.key, team.triage, waiting, own]);
}

/**
 * The same text, twice, while the sidebar has what a list with every waiting ticket shows: how many wait in each team it
 * counts, and no team that `me` doesn't have, also not among those with a Backlog.
 */
export function triageState(waiting: { teamId?: string | null }[], teams: Team[], backlogByTeam: Record<string, number> = {}) {
  const counted = yourTeams(teams).filter((team) => team.triage);
  const named = [...waiting.map(({ teamId }) => teamId), ...Object.keys(backlogByTeam)];
  const unknown = [...new Set(named)].filter((id) => id && !teams.some((team) => team.id === id)).sort();
  return {
    shown: JSON.stringify([counted.map(({ id }) => [id, waiting.filter(({ teamId }) => teamId === id).length]), unknown]),
    known: JSON.stringify([counted.map(({ id, inTriage }) => [id, inTriage]), []]),
  };
}

type Counted = { loaded: number; all: number };
type Finished = { items: Placed[]; closed?: Record<string, number>; closedByColumn?: (Placed & { many: number })[] };
/**
 * For each column with finished tickets, by its id: how many of them the page has and how many there are. Nothing from an
 * old Worker, which sends them all.
 */
export function closedOf({ items, closed, closedByColumn }: Finished, columns: BoardColumn[]): Record<string, Counted> {
  if (!closed) return {};
  const counts = closedByColumn ?? CLOSED_STATUSES.map((status) => ({ status, many: closedIn({ closed }, status) }));
  return Object.fromEntries(
    columns
      .filter(({ status }) => CLOSED_STATUSES.includes(status))
      .map((column) => {
        const here = (item: Placed) => columnOn(item, columns) === column;
        return [column.id, { loaded: items.filter(here).length, all: counts.filter(here).reduce((sum, { many }) => sum + many, 0) }];
      }),
  );
}

/** How many tickets a list stands for: with all of its column that the page has, the older ones count too. */
export const howMany = (shown: number, closed: Counted | undefined) => (closed && shown === closed.loaded ? Math.max(shown, closed.all) : shown);

/** What a column says when the filters leave none of its tickets. `loaded` is how many the page has without them. */
export function whyEmpty(loaded: number, closed: Counted | undefined): string {
  if (closed?.all) return closed.loaded ? "None of the latest tickets fit the filters" : "No recent tickets in this column";
  return loaded ? "None of its tickets fit the filters" : "No tickets in this column";
}

export const isDone = (status: string) => status === "built" || status === "released";

const VERDICTS = { verified: "Verified", unverified: "Unverified", none: "No proof recorded" };
/** A built task's verdict. Null while it isn't built, or while a move is being saved and the verdict isn't known yet. */
export const verdictWords = ({ status, proof }: { status: string; proof?: string | null }) =>
  isDone(status) && proof !== undefined ? VERDICTS[readProof(proof)?.verdict ?? "none"] : null;

/** A card while its move is being saved. Only a built task keeps its verdict, when it is released: the server judges any other move. */
export const moved = <T extends { status: string; proof?: string | null }>(item: T, status: string): T =>
  ({ ...item, status, proof: item.status === "built" && status === "released" ? item.proof : undefined });

/** What to ask before a ticket goes to another repo, or to none. Null when it loses nothing. */
export function repoWarning(item: { repoId: string | null; proof?: string | null; mergedAt?: unknown }, to: { requiredChecks: string[] } | null): string | null {
  const judged = (readProof(item.proof)?.verdict ?? "none") !== "none";
  if (item.repoId !== null) return judged || item.mergedAt ? "Its proof and merge are from the old repo and won't count here." : null;
  return judged && to?.requiredChecks.length ? "Its proof was given without this repo's checks and won't count here." : null;
}

/**
 * Why a built task has its verdict. The server says "current" when it decides, which stops being true later. A mark by a
 * person, `builtBy`, can come after an edit that the agent hasn't reported yet.
 */
export function reasonWords({ reason }: Pick<Proof, "reason">, builtBy: string | null = null) {
  if (reason !== PASSED) return reason;
  return builtBy ? "Checks passed on the code as the agent last reported it." : "Checks passed on the code as it was when this was marked built.";
}

/** What moved the task to the status it has, if a merge did. */
export function mergeWords({ status, proof }: { status: string; proof?: string | null }) {
  const merge = readProof(proof)?.merge;
  if (merge?.to !== status) return null;
  return merge.pr === null ? "Moved by the merge to main" : `Moved by the merge of PR ${merge.pr}`;
}

/** The plugin sends its agent's short name. */
export const agentName = (name: string) => (name === "claude-code" ? "Claude Code" : name);

export const count = (many: number, what: string) => `${many} ${what}${many === 1 ? "" : "s"}`;

/** The time of day, with the date unless that is today. */
export function clock(time: number, now = Date.now(), locale?: string) {
  const [at, today] = [new Date(time), new Date(now)];
  const hour = at.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  if (at.toDateString() === today.toDateString()) return hour;
  const year = at.getFullYear() === today.getFullYear() ? undefined : "numeric";
  return `${at.toLocaleDateString(locale, { day: "numeric", month: "short", year })}, ${hour}`;
}

export function ago(time: number, now = Date.now()) {
  const minutes = Math.round((now - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h ago`;
  return `${Math.round(minutes / 60 / 24)}d ago`;
}

/** Who wrote a note or a topic, and who has changed it since when that is someone else. */
export function noteByline(note: { agent: string | null; machine: string | null; updatedBy: string | null; createdBy?: string | null }) {
  const name = note.agent ?? note.createdBy;
  // A person has no computer to name. With neither name, the last to change it is all there is to show.
  const writer = !note.agent && note.createdBy ? note.createdBy : `${note.agent ?? note.updatedBy ?? "someone"}${note.machine ? ` on ${note.machine}` : ""}`;
  return name && note.updatedBy && note.updatedBy !== name ? `${writer} · changed by ${note.updatedBy}` : writer;
}

export function mergeLabel({ mergedAt, mergedPr }: { mergedAt: number | null; mergedPr: number | null }) {
  if (mergedAt === null) return null;
  return mergedPr === null ? "On main" : `Merged · PR ${mergedPr}`;
}

/** Why an active ticket is still open after its merge. */
export function openTicketMerge(item: { status: string; mergedAt: number | null; mergedPr: number | null }, latestHandoff: { remaining: string[] } | null) {
  if (item.status !== "active" || item.mergedAt === null) return null;
  const merged = item.mergedPr === null ? "Its work is on main." : `PR ${item.mergedPr} merged.`;
  return `${merged} ${latestHandoff?.remaining.length ? "This ticket stays open because work is left on it." : "This ticket is still open."}`;
}

export function asksAboutReleases(item: { status: string; mergedAt: number | null }, repo: { repoUrl: string | null; mergeReleases: "yes" | "no" | null } | null) {
  return item.status === "built" && item.mergedAt !== null && Boolean(repo?.repoUrl) && repo?.mergeReleases === null;
}

/** What the ticket page says after someone answers. */
export function releaseNote(answer: "yes" | "no", item: { status: string }, repo: { mergesProblem: string | null }) {
  if (answer === "no") return "Merged tickets stay in Built until someone releases them.";
  const moving = item.status === "built" && !repo.mergesProblem;
  return `Merged tickets now move to Released by themselves.${moving ? " This one moves in a moment." : ""}`;
}

/** A date written as 2027-01-15, in words. It is a day and not a moment, so it's the same day everywhere. */
export const longDay = (day: string, locale?: string) =>
  new Date(day).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/**
 * What a reviewer can do with a request, in the order of its buttons. Mirrors the server's table, ACTIONS in
 * lib/request-review.ts, which has the last word.
 */
export function reviewActions({ status, publishedBefore }: { status: string; publishedBefore: boolean }) {
  const fresh = status === "new";
  const waiting = fresh || status === "open";
  const offered = {
    publish: fresh || status === "declined",
    build: waiting,
    merge: waiting,
    decline: waiting,
    reopen: status === "shipped",
    edit: true,
    unpublish: publishedBefore,
  };
  return (Object.keys(offered) as (keyof typeof offered)[]).filter((action) => offered[action]);
}

/** The requests a duplicate can be merged into, narrowed to those whose title has every word typed. */
export function mergeTargets<T extends { id: string; title: string; status: string }>(list: T[], from: string, query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter(
    (one) => one.id !== from && (one.status === "open" || one.status === "planned") && words.every((word) => one.title.toLowerCase().includes(word)),
  );
}

type Ticket = { title: string; body: string };
type RequestText = { title: string; problem: string };

/**
 * What Build's ticket fields hold, and so what is sent. A field the reviewer hasn't typed in follows their edit of the
 * request, so that a detail they take out of the request doesn't stay in the ticket.
 */
export function shownTicket(draft: Ticket, stored: RequestText, edited: RequestText, typed: Partial<Ticket>): Ticket {
  // The draft's body is its first line, the problem and the link line, a blank line apart (ticketDraft in
  // lib/request-review.ts). Cut at the first and last blank line: the problem's words can be in the other two as well.
  const body =
    edited.problem === stored.problem
      ? draft.body
      : draft.body.slice(0, draft.body.indexOf("\n\n") + 2) + edited.problem.trim() + draft.body.slice(draft.body.lastIndexOf("\n\n"));
  const title = edited.title === stored.title ? draft.title : edited.title.trim();
  return { title: typed.title ?? title, body: typed.body ?? body };
}
