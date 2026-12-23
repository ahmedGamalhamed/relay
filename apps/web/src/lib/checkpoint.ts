// Git checkpoints: what a session has committed, sent by the git hook so it costs no model tokens.
// They fill in a handoff's git details, and stand in for the handoff when a session dies without one.

import type { Facts } from "./facts";
import type { SeenCommit } from "./runs";

export const FILE_LIMIT = 50;
const QUIET_AFTER = 2 * 60 * 60_000;

/** `madeAt` is only known from the plugin. It is on the computer's clock. */
export type Commit = { branch: string; commit: string; subject: string; files: string[]; machine: string | null; workId?: string; madeAt?: number };
export type Checkpoint = {
  gitBranch: string;
  gitCommit: string;
  subject: string;
  machine: string | null;
  commits: number;
  filesTouched: string[];
};
type SavedCheckpoint = Checkpoint & { updatedAt?: number };
type OpenSession = { id: string; workItemId: string | null; machine: string | null; branch: string | null };
/** How a claim came to be left without a handoff. */
export type Left = "ended" | "moved" | "taken";
type SessionInfo = { actorType: string; actorName: string; machine: string | null; startedAt: number };
type Plan = {
  summary: string;
  nextAction: string;
  resumeInstructions: string;
  remaining: string[];
  decisions: string[];
  blockers: string[];
  filesTouched?: string[];
};

/** The open session a commit belongs to, or null when that would be a guess. */
export function pickSession<T extends OpenSession>(open: T[], commit: Pick<Commit, "branch" | "machine" | "workId">): T | null {
  if (commit.workId) return open.find((session) => session.workItemId === commit.workId) || null;
  let fits = open;
  const narrow = (test: (session: T) => boolean) => {
    const rest = fits.filter(test);
    if (rest.length) fits = rest;
  };
  narrow((session) => session.branch === commit.branch);
  narrow((session) => Boolean(session.machine) && session.machine?.toLowerCase() === commit.machine?.toLowerCase());
  return fits.length === 1 ? fits[0] : null;
}

export function addCommit(previous: Pick<Checkpoint, "commits" | "filesTouched"> | null, commit: Commit): Checkpoint {
  return {
    gitBranch: commit.branch,
    gitCommit: commit.commit,
    subject: commit.subject,
    machine: commit.machine,
    commits: (previous?.commits || 0) + 1,
    filesTouched: [...new Set([...(previous?.filesTouched || []), ...commit.files])].slice(0, FILE_LIMIT),
  };
}

export function gitDetails(
  written: { gitBranch?: string | null; gitCommit?: string | null; filesTouched?: string[] },
  saved: Pick<Checkpoint, "gitBranch" | "gitCommit" | "filesTouched"> | null,
) {
  return {
    gitBranch: written.gitBranch || saved?.gitBranch || null,
    gitCommit: written.gitCommit || saved?.gitCommit || null,
    filesTouched: written.filesTouched?.length ? written.filesTouched : saved?.filesTouched || [],
  };
}

/**
 * Git details for a handoff that names none, from the task's own commits only. A session that has ended gets no
 * checkpoints, so its last commits are only in the facts.
 */
export function latestGit(saved: SavedCheckpoint | null, facts: Facts | null) {
  const madeAt = (commit?: SeenCommit) => commit?.made?.at ?? 0;
  const own = facts?.commits.reduce<SeenCommit | undefined>((newest, commit) => (madeAt(commit) > madeAt(newest) ? commit : newest), undefined);
  const last = facts?.commits.find((commit) => commit.id === saved?.gitCommit);
  // A pull can bring back an older one of its own, from another branch.
  if (!facts || !own?.made || own.made.at < (madeAt(last) || (saved?.updatedAt ?? 0))) return gitDetails({}, saved);
  return {
    gitBranch: own.made.branch || "detached HEAD",
    gitCommit: own.id,
    filesTouched: [...new Set([...(saved?.filesTouched || []), ...facts.files])].slice(0, FILE_LIMIT),
  };
}

const LEFT: Record<Left, string> = {
  ended: "The session ended without a handoff.",
  moved: "The agent moved on to another task without a handoff.",
  taken: "The session was taken over before it left a handoff.",
};

/** The handoff for a session that left none: from the facts the plugin recorded, or else from the git hook's commits. */
export function recoveredHandoff(
  session: SessionInfo,
  saved: SavedCheckpoint | null,
  previous: Plan | null,
  facts: Facts | null = null,
  left: Left = "taken",
) {
  const where = session.machine || "the last computer";
  const before = previous
    ? ` The handoff before that said: ${previous.summary} Next: ${previous.nextAction || "not recorded"}. Its remaining list may be out of date.`
    : "";
  const kept = {
    done: [] as string[],
    remaining: previous?.remaining || [],
    decisions: previous?.decisions || [],
    blockers: previous?.blockers || [],
    ...gitDetails({}, saved),
    machine: session.machine,
    agent: session.actorName,
  };
  if (facts || left !== "taken") {
    // It doesn't repeat the facts, because a late report can still change those.
    const unsure = facts ? "" : ` Uncommitted changes may still be on ${where}.`;
    const resume = previous?.resumeInstructions ? ` To resume, it said: ${previous.resumeInstructions}` : "";
    const git = latestGit(saved, facts);
    return {
      ...kept,
      ...git,
      filesTouched: [...new Set([...git.filesTouched, ...(previous?.filesTouched || [])])].slice(0, FILE_LIMIT),
      summary: `Recorded automatically. ${LEFT[left]}`,
      nextAction: "",
      resumeInstructions: `No next step was recorded.${unsure}${before}${resume}`,
    };
  }
  return {
    ...kept,
    summary: saved
      ? `No handoff was left. Recovered from git: ${saved.commits} commit${saved.commits === 1 ? "" : "s"}, the last one “${saved.subject}”.`
      : "No handoff was left, and no commits were recorded.",
    nextAction: saved
      ? `Read the commits on ${saved.gitBranch}, then continue from there.`
      : "Check the repo for unfinished changes, then continue the task.",
    resumeInstructions: `${session.actorName} stopped without a handoff. Uncommitted changes may still be on ${where}.${before}`,
  };
}

function ago(ms: number) {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return "just now";
  return minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
}

/**
 * Why others may take over a session's task without asking, or null while they may not. `lastSeenAt` is its last commit
 * or report, and `stopped` how its run last stopped.
 */
export function stalled(session: Pick<SessionInfo, "actorType" | "startedAt">, lastSeenAt: number | null, now: number, stopped: Facts["stopped"]) {
  if (stopped === "limit") return "limit";
  return session.actorType === "agent" && now - Math.max(session.startedAt, lastSeenAt || 0) > QUIET_AFTER ? "quiet" : null;
}

export function claimRefusal(session: SessionInfo, lastSeenAt: number | null, now: number, stopped: Facts["stopped"] = null): string {
  const quiet = now - Math.max(session.startedAt, lastSeenAt || 0);
  const seen = `${session.actorName} on ${session.machine || "another computer"} is working on this. Last sign of it: ${ago(quiet)}.`;
  const why = stalled(session, lastSeenAt, now, stopped);
  if (why === "limit") return `${seen} It stopped at a usage limit. Claim again with takeover: true to continue its work.`;
  const held = stopped === "error" ? `${seen} Its last turn ended with an error.` : seen;
  if (why === "quiet") {
    return `${held} It looks stalled. Claim again with takeover: true to continue from its last commit.`;
  }
  return `${held} Ask the user. If that session is gone, claim again with takeover: true.`;
}
