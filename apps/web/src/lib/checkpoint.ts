// Git checkpoints: what a session has committed, sent by the git hook so it costs no model tokens.
// They fill in a handoff's git details, and stand in for the handoff when a session dies without one.

const FILE_LIMIT = 50;
const QUIET_AFTER = 2 * 60 * 60_000;

export type Commit = { branch: string; commit: string; subject: string; files: string[]; machine: string | null; workId?: string };
export type Checkpoint = {
  gitBranch: string;
  gitCommit: string;
  subject: string;
  machine: string | null;
  commits: number;
  filesTouched: string[];
};
type OpenSession = { id: string; workItemId: string | null; machine: string | null; branch: string | null };
type SessionInfo = { actorType: string; actorName: string; machine: string | null; startedAt: number };
type Plan = {
  summary: string;
  nextAction: string;
  resumeInstructions: string;
  remaining: string[];
  decisions: string[];
  blockers: string[];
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

export function recoveredHandoff(session: SessionInfo, saved: Checkpoint | null, previous: Plan | null) {
  const where = session.machine || "the last computer";
  const before = previous
    ? ` The handoff before that said: ${previous.summary} Next: ${previous.nextAction || "not recorded"}. Its remaining list may be out of date.`
    : "";
  return {
    summary: saved
      ? `No handoff was left. Recovered from git: ${saved.commits} commit${saved.commits === 1 ? "" : "s"}, the last one “${saved.subject}”.`
      : "No handoff was left, and no commits were recorded.",
    nextAction: saved
      ? `Read the commits on ${saved.gitBranch}, then continue from there.`
      : "Check the repo for unfinished changes, then continue the task.",
    resumeInstructions: `${session.actorName} stopped without a handoff. Uncommitted changes may still be on ${where}.${before}`,
    done: [] as string[],
    remaining: previous?.remaining || [],
    decisions: previous?.decisions || [],
    blockers: previous?.blockers || [],
    ...gitDetails({}, saved),
    machine: session.machine,
    agent: session.actorName,
  };
}

function ago(ms: number) {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return "just now";
  return minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
}

export function claimRefusal(session: SessionInfo, lastCommitAt: number | null, now: number): string {
  const quiet = now - Math.max(session.startedAt, lastCommitAt || 0);
  const held = `${session.actorName} on ${session.machine || "another computer"} is working on this. Last sign of it: ${ago(quiet)}.`;
  if (session.actorType === "agent" && quiet > QUIET_AFTER) {
    return `${held} It looks stalled. Claim again with takeover: true to continue from its last commit.`;
  }
  return `${held} Ask the user. If that session is gone, claim again with takeover: true.`;
}
