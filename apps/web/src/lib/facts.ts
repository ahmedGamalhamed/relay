// What the plugin's reports say about a task, as opposed to what an agent wrote about it.
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db";
import { agentRuns, runChecks } from "../db/schema";
import { decideProof, type Proof } from "./proof";
import type { State } from "./runs";

export type Run = typeof agentRuns.$inferSelect;
export type Claim = { work: string; session: string; at: number };
export type Facts = {
  at: number; // when git was read
  branch: string;
  commit: string | null;
  commits: Array<{ id: string; subject: string }>;
  files: string[];
  uncommitted: string[];
  unpushed: number | null;
  checks: Proof["checks"];
  shared: boolean; // another session was working in the same folder
  stopped: Run["stopped"];
};

/** The run's claims, oldest first. */
export const claimsOf = (run: Pick<Run, "claims">): Claim[] => (run.claims ? JSON.parse(run.claims) : []);

// Another run in the folder, seen within 10 minutes of this one's last report.
const shared = sql<number>`EXISTS (SELECT 1 FROM agent_runs other
  WHERE other.workspace_id = agent_runs.workspace_id AND other.id <> agent_runs.id
    AND other.folder_hash = agent_runs.folder_hash AND other.machine IS agent_runs.machine
    AND other.started_at < agent_runs.last_seen_at + 600000
    AND (other.last_seen_at >= agent_runs.last_seen_at
      OR (other.last_seen_at > agent_runs.last_seen_at - 600000 AND other.stopped IS NOT 'ended')))`.as("shared");

/**
 * The reads readFacts needs, to send in one batch with others. A run that has claimed another task since is only
 * found by its id.
 */
export function factReads(db: Db, workItemId: string, claim: { sessionId?: string; runId?: string } = {}) {
  const which = claim.runId
    ? eq(agentRuns.id, claim.runId)
    : and(eq(agentRuns.workItemId, workItemId), claim.sessionId ? eq(agentRuns.sessionId, claim.sessionId) : undefined);
  return [
    db.select({ run: agentRuns, shared }).from(agentRuns).where(which).orderBy(desc(agentRuns.lastSeenAt)).limit(1),
    db.select().from(runChecks).where(eq(runChecks.workItemId, workItemId)),
  ] as const;
}

/** The facts for one claim of a run. Null when there is no run, or git never answered in it. */
export function readFacts(
  found: { run: Run; shared: number } | undefined,
  checks: Array<typeof runChecks.$inferSelect>,
  sessionId = found?.run.sessionId,
): Facts | null {
  const run = found?.run;
  const state: (State & { at: number }) | null = run?.state ? JSON.parse(run.state) : null;
  if (!run || !state?.at) return null;
  const claims = claimsOf(run);
  const held = claims.findIndex((claim) => claim.session === sessionId);
  const from = claims[held]?.at ?? Infinity;
  const to = claims[held + 1]?.at ?? Infinity;
  const seen: Record<string, number> = JSON.parse(run.commitsSeen ?? "{}");
  const commits = state.commits.filter((commit) => seen[commit.id] > from && seen[commit.id] <= to);
  return {
    at: state.at + (run.clockOffset ?? 0),
    branch: state.branch,
    commit: state.commit,
    commits,
    // The state doesn't say which commit touched a file. With no commits of its own, only the uncommitted ones are left.
    files: commits.length ? state.files : state.uncommitted,
    uncommitted: state.uncommitted,
    unpushed: state.unpushed,
    checks: decideProof({ checks, contentId: state.contentId, required: [], fresh: true }).checks,
    shared: Boolean(found.shared),
    stopped: run.stopped,
  };
}

/** The facts of the run that last worked on a task. */
export async function factsForWork(db: Db, workItemId: string): Promise<Facts | null> {
  const [runs, checks] = await db.batch(factReads(db, workItemId));
  return readFacts(runs[0], checks);
}
