// The app's rules that need no browser, so the tests can run them.
import { PASSED, readProof, type Proof } from "../lib/proof.ts";
import type { HomeData, Me } from "./types.ts";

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

export const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Where a ticket's page is. An old Worker's ticket has no number until the next start. */
export const workPath = ({ id, number }: { id: string; number?: string | null }) => `/app/work/${number ?? id}`;

/**
 * What a list says when it was sent only the latest tickets of a finished status. `shown` are those that the filters
 * leave, and older ones could match them too.
 */
export function latestOf({ shown, loaded, all }: { shown: number; loaded: number; all: number }) {
  return all > loaded ? `${shown < loaded ? "from the" : "the"} latest ${loaded} of ${all}` : null;
}

/** How many tickets a repo has in a finished status. An old Worker doesn't say, but it sends them all. */
export const closedIn = ({ closed }: { closed?: Record<string, number> }, status: string) => closed?.[status] ?? 0;

/** The repos with tickets in Backlog, and how many. Null from an old Worker, which doesn't say. */
export const backlogOf = <T extends { id: string }>({ repos, backlogByRepo: counts }: { repos: T[]; backlogByRepo?: Record<string, number> }) =>
  counts ? repos.flatMap((repo) => (counts[repo.id] ? [{ repo, many: counts[repo.id] }] : [])) : null;

/** How many tickets in Backlog have no repo, so that the list adds up to the count above it. */
export const backlogWithoutRepo = ({ backlog = 0, backlogByRepo = {} }: { backlog?: number; backlogByRepo?: Record<string, number> }) =>
  backlog - Object.values(backlogByRepo).reduce((sum, many) => sum + many, 0);

export const isDone = (status: string) => status === "built" || status === "released";

const VERDICTS = { verified: "Verified", unverified: "Unverified", none: "No proof recorded" };
/** A built task's verdict. Null while it isn't built, or while a move is being saved and the verdict isn't known yet. */
export const verdictWords = ({ status, proof }: { status: string; proof?: string | null }) =>
  isDone(status) && proof !== undefined ? VERDICTS[readProof(proof)?.verdict ?? "none"] : null;

/** A card while its move is being saved. Only a built task keeps its verdict, when it is released: the server judges any other move. */
export const moved = <T extends { status: string; proof?: string | null }>(item: T, status: string): T =>
  ({ ...item, status, proof: item.status === "built" && status === "released" ? item.proof : undefined });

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
