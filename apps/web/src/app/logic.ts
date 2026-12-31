// The app's rules that need no browser, so the tests can run them.
import { COLUMN_NAMES, parseNumber, safeNextPath, type WorkStatus } from "@relay/shared";
import { columnOn, type BoardColumn, type Placed } from "../lib/board-columns.ts";
import { PASSED, readProof, type Proof } from "../lib/proof.ts";
import { isLetter } from "./board/keys.ts";
import type { Card, CardState, Column, HomeData, Me, Team, WorkData } from "./types.ts";

export { agentName } from "@relay/shared";
export { boardColumns, columnOn, type BoardColumn } from "../lib/board-columns.ts";

/** Where to send someone whose session ended, so they come back to the same screen. */
export function signInPath({ pathname, search }: { pathname: string; search: string }) {
  return `/login?next=${encodeURIComponent(pathname + search)}`;
}

/** The sign-in page's address for another service, without what was typed in Find on the way back. */
export function withoutFind(href: string) {
  const url = new URL(href);
  const next = url.searchParams.get("next");
  if (!next?.includes("?")) return href;
  const [path, query] = next.split(/\?(.*)/s);
  const params = new URLSearchParams(query);
  params.delete("find");
  url.search = signInPath({ pathname: path, search: params.size ? `?${params}` : "" }).slice("/login".length);
  return url.href;
}

/** Takes that out of the sign-in page's own address, as the service's window and its emails get the address too. */
export function dropFind({ location, history }: { location: { href: string }; history: Pick<History, "state" | "replaceState"> }) {
  const href = withoutFind(location.href);
  if (href !== location.href) history.replaceState(history.state, "", href);
}

/** Where to go after signing in. Only this site's own paths: anything else opens the workspace. */
export function afterSignIn(search: string) {
  return safeNextPath(new URLSearchParams(search).get("next"));
}

/** A plain C opens Capture. With Ctrl or Cmd it's a copy. */
export function opensCapture(event: { key: string; code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }, typing: boolean) {
  return !typing && isLetter(event, "c") && !event.ctrlKey && !event.metaKey && !event.altKey;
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

/**
 * Whether our API says that what was asked for isn't there. An old Worker answers "Not found" for an address it doesn't know,
 * and a 404 can also come from what is in front of the API.
 */
export const isMissing = (error: { status: number; message: string } | null) => error?.status === 404 && / not found$/.test(error.message);

/** What to say when a board didn't load. An old Worker, which a new page can get during a deploy, only says "Not found". */
export const boardError = (error: { status: number; message: string }) =>
  error.status === 404 && !isMissing(error) ? "The board couldn't be loaded. Try again in a moment." : error.message;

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

/** Where a column's tickets go when it is deleted: the next one of its status, or the one before it. None for the only one, which stays. */
export function columnAfter(columns: Column[], id: string): Column | undefined {
  const { teamId, status } = columns.find((column) => column.id === id)!;
  const same = columns.filter((column) => column.teamId === teamId && column.status === status);
  const at = same.findIndex((column) => column.id === id);
  return same[at + 1] ?? same[at - 1];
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

/** The repo a new ticket starts in: the one on screen, or the one that was asked for, null for none. With several nobody can tell which one is meant, and an agent can't correct a wrong one. */
export function newTicketRepo({ repos }: Pick<Me, "repos">, { repoId, given }: { repoId?: string; given?: string | null }): string | null {
  if (repoId) return repoId;
  if (given === null || repos.some(({ id }) => id === given)) return given ?? null;
  return repos.length === 1 ? repos[0].id : null;
}

type TicketPage = { repoId?: string; teamId?: string; given?: { repoId?: string | null; assigneeId?: string | null } };
/** "" is no repo and nobody. Without `assigneeId` the form doesn't ask for one. */
export type TicketChoice = { repoId: string; teamId: string | undefined; assigneeId: string | undefined };

/** What the form for a new ticket starts with. Someone who left can't get one. */
export function newTicketStart(me: Pick<Me, "repos" | "teams" | "members">, { repoId, teamId, given = {} }: TicketPage): TicketChoice {
  const isHere = given.assigneeId === null || me.members.some(({ user }) => user && user.id === given.assigneeId);
  return {
    repoId: newTicketRepo(me, { repoId, given: given.repoId }) ?? "",
    teamId: newTicketTeam(me, { repoId, teamId })?.id,
    assigneeId: isHere ? (given.assigneeId ?? "") : undefined,
  };
}

/** What is chosen in that form. `kept` is by workspace: another tab can change it while the form is open, and none has the repos of another. */
export const chosenIn = (kept: Record<string, TicketChoice>, me: Pick<Me, "workspace" | "repos" | "teams" | "members">, page: TicketPage): TicketChoice =>
  kept[me.workspace.id] ?? newTicketStart(me, page);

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

export const isDone = (status: string) => status === "built" || status === "released";

const VERDICTS = { verified: "Verified", unverified: "Unverified", none: "No proof recorded" };
/** A built task's verdict. Null while it isn't built, or when its proof wasn't sent. */
export const verdictWords = ({ status, proof }: { status: string; proof?: string | null }) =>
  isDone(status) && proof !== undefined ? VERDICTS[readProof(proof)?.verdict ?? "none"] : null;

/** What a ticket loses in another repo. `hadRepo`: it comes from one. */
export const lostInRepo = (hadRepo: boolean) =>
  hadRepo ? "Its proof and merge are from the old repo and won't count here." : "Its proof was given without this repo's checks and won't count here.";

/** What to ask before a ticket goes to another repo, or to none. Null when it loses nothing. */
export function repoWarning(item: { repoId: string | null; proof?: string | null; mergedAt?: unknown }, to: { requiredChecks: string[] } | null): string | null {
  const judged = (readProof(item.proof)?.verdict ?? "none") !== "none";
  if (item.repoId !== null) return judged || item.mergedAt ? lostInRepo(true) : null;
  return judged && to?.requiredChecks.length ? lostInRepo(false) : null;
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

/** The same with whole words, for a card. */
export function agoInWords(time: number, now = Date.now()) {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${count(hours, "hour")} ago` : `${count(Math.floor(hours / 24), "day")} ago`;
}

const ON_CARD = { verified: "Verified", unverified: "Unverified", none: "No proof" };
/** The line on a card about its state. An agent's claim says when it began, as nothing says that the agent is still at work. */
export function stateWords(state: CardState, now?: number): string {
  if (state.kind === "blocked") return state.reason || "Blocked";
  if (state.kind === "agent") return `Claimed by ${state.agent}, ${agoInWords(state.since, now)}`;
  return [ON_CARD[state.verdict], state.pr !== null && `PR ${state.pr}`].filter(Boolean).join(" · ");
}

/** A card's name for a screen reader: its number and title, and then what its marks say. */
export function cardName(card: Pick<Card, "number" | "title" | "type" | "priority" | "state">, { person, repo }: { person?: string; repo?: string }, now?: number): string {
  const { number, title, type, priority, state } = card;
  const blocked = state?.kind === "blocked" && state.reason ? "Blocked: " : "";
  const marks = [capitalize(type), priority && `${priority} priority`, person && `assigned to ${person}`, repo && `repo ${repo}`, state && blocked + stateWords(state, now)];
  return [[number, title].filter(Boolean).join(" "), ...marks].filter(Boolean).join(", ");
}

/** The first letters of a name's first and last word. A letter can be several characters long. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const ends = words.length > 1 ? [words[0], words.at(-1)!] : words;
  const letters = ends.map((word) => new Intl.Segmenter().segment(word)[Symbol.iterator]().next().value!.segment);
  return letters.join("").toUpperCase() || "?";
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
