// The one place a task's status changes, and where a built task is judged as proven or not.
import { desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db";
import { agentRuns, projects, runChecks, sessions, workItems } from "../db/schema";
import { claimsOf } from "./facts";
import { now } from "./ids";
import { ownChecks, type ProjectRow } from "./projects";
import { decideProof, isFailure, NOT_ARRIVED, placeOf, type Proof } from "./proof";
import type { WorkRow } from "./work";

/** Whoever is signed in with a token is an agent. Only the signed-in app is a person. */
export type By = { type: "agent" | "human"; name: string };
type Change = Partial<Omit<typeof workItems.$inferInsert, "id" | "status" | "proof" | "builtBy">>;

const DONE = ["built", "released"];
const FRESH_FOR = 60_000;
const NONE: Proof = { verdict: "none", reason: "No proof recorded.", rerun: null, checks: [] };
const CANT_PROVE = "This agent can't record proof.";

/** What is known about a task: its runs, everything they checked, and who has claimed it, newest first. */
async function readTask(db: Db, item: WorkRow) {
  const [[project], runs, checks, claims] = await db.batch([
    db.select().from(projects).where(eq(projects.id, item.projectId)),
    db
      .select({
        run: agentRuns,
        firstClaim: sql<number | null>`(SELECT started_at FROM sessions WHERE id = json_extract(agent_runs.claims, '$[0].session'))`.as("first_claim"),
      })
      .from(agentRuns)
      .where(
        sql`${agentRuns.workspaceId} = ${item.workspaceId}
          AND EXISTS (SELECT 1 FROM json_each(agent_runs.claims) WHERE json_extract(value, '$.work') = ${item.id})`,
      ),
    db.select().from(runChecks).where(eq(runChecks.workItemId, item.id)),
    db.select().from(sessions).where(eq(sessions.workItemId, item.id)).orderBy(desc(sessions.startedAt), sql`rowid DESC`),
  ]);
  return { project, runs: runs.map(readRun), checks, claims };
}

/**
 * A run with its computer's times made comparable with ours. A run's stored times can be too late, by as much as its
 * quickest report was delayed. They can't be before `earliest`, because its first claim was reported after we made it.
 */
function readRun({ run, firstClaim }: { run: typeof agentRuns.$inferSelect; firstClaim: number | null }) {
  const claims = claimsOf(run);
  const latest = run.clockOffset ?? 0;
  const offset = firstClaim === null ? -Infinity : Math.min(latest, firstClaim - claims[0].at);
  return {
    ...run,
    claims,
    state: run.state ? (JSON.parse(run.state) as { contentId: string | null; idAt: number }) : null,
    onComputer: (at: number) => at - latest,
    earliest: (at: number) => at + offset,
  };
}
type Task = Awaited<ReturnType<typeof readTask>>;
type TaskRun = Task["runs"][number];

const claimIn = (run: TaskRun, session: { id: string }) => run.claims.find((claim) => claim.session === session.id);

/** Whether the run's state was read just now, for this status change, and nobody has claimed the task since. */
function isFresh({ claims }: Task, run: TaskRun) {
  const { statusCheckAt } = run;
  if (statusCheckAt === null || now() - statusCheckAt > FRESH_FOR) return false;
  const readAt = run.onComputer(statusCheckAt);
  return claims.every((session) => {
    const own = claimIn(run, session);
    return own ? readAt >= own.at : run.earliest(readAt) > session.startedAt;
  });
}

/** The content the task was last seen with. Null when someone else may have changed it since. */
function lastContent({ runs, claims }: Task, workItemId: string): string | null {
  const run = runs.find((entry) => claimIn(entry, claims[0]));
  if (!run?.state) return null;
  const { contentId, idAt } = run.state;
  // Once the run claimed another task, its folder is about that one.
  const last = run.claims.findLastIndex((claim) => claim.work === workItemId);
  if (idAt > (run.claims[last + 1]?.at ?? Infinity)) return null;
  const others = claims.filter((session) => !claimIn(run, session));
  return others.every(({ endedAt }) => endedAt !== null && endedAt <= run.earliest(idAt)) ? contentId : null;
}

function judge(task: Task, item: WorkRow, by: By): Proof {
  const { project, runs } = task;
  if (!runs.length) return NONE;
  const checks = task.checks.map((check) => {
    const run = runs.find((entry) => entry.id === check.runId);
    return { ...check, earliest: run?.earliest(run.onComputer(check.ranAt)) };
  });
  const required = ownChecks(project);
  if (by.type === "human") return decideProof({ checks, contentId: lastContent(task, item.id), required, fresh: true });
  const [run] = runs
    .filter((entry) => entry.workItemId === item.id)
    .sort((a, b) => (b.statusCheckAt ?? 0) - (a.statusCheckAt ?? 0) || b.lastSeenAt - a.lastSeenAt);
  return decideProof({ checks, contentId: run?.state?.contentId ?? null, required, fresh: Boolean(run) && isFresh(task, run) });
}

const MOST_CHECKS = 10;
/** Shortens a text in the middle, as a reason's end says what happened. */
const cut = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 61)}…${text.slice(-60)}` : text);

/** A proof as it is stored. It goes with every task that is read, so only failures and the newest checks stay. */
function small(proof: Proof): Proof {
  const failures = proof.checks.filter((check) => check.result === "failed");
  const others = proof.checks.filter((check) => check.result !== "failed");
  const kept = new Set([...failures, ...others].slice(0, MOST_CHECKS));
  return {
    ...proof,
    reason: cut(proof.reason, 400),
    checks: proof.checks.filter((check) => kept.has(check)).map((check) => ({ ...check, shown: cut(check.shown, 200), subdir: cut(check.subdir, 200) })),
  };
}

/** What an agent can do to prove the task, ending with `then`. `kept` says the verdict is from earlier. */
function howTo({ project, runs, claims }: Task, item: WorkRow, proof: Proof, then: string, kept: boolean): string {
  const missing = !kept && proof.reason === NOT_ARRIVED;
  // Nothing arrived from whoever had the task last, so it doesn't have the plugin.
  if (!runs.length || ((kept || missing) && !runs.some((run) => claimIn(run, claims[0])))) return CANT_PROVE;
  if (missing) {
    return runs.some((run) => run.workItemId === item.id)
      ? `To prove it, ${then}. If this session hasn't claimed the task, claim it and run its checks first.`
      : `To prove it, claim it with claim_work, run its checks, then ${then}.`;
  }
  const { rerun } = proof;
  // A listed check counts only as it is listed. Any other is also given in words, as Windows PowerShell has no "&&".
  const place = rerun !== null && !ownChecks(project).includes(rerun) ? placeOf(rerun) : null;
  const where = place ? `in the ${place.folder} folder (\`${rerun}\`), on its own and` : "in the repo's main folder, on its own and";
  const run = rerun === null ? "run all the project's tests on their own, without a pipe" : `run \`${place?.command ?? rerun}\` ${where} without a pipe`;
  const steps = isFailure(proof) ? `fix that, then ${run}, or run the same command again` : run;
  return `To prove it, ${kept ? "claim it with claim_work if this session hasn't, " : ""}${steps}. Then ${then}.`;
}

const refusal = (status: string, ...why: string[]) =>
  new Error([`Nothing was saved: this project requires proof before an agent sets a task to ${status}.`, ...why].filter(Boolean).join(" "));

function cantProve(status: string) {
  return `${CANT_PROVE} Ask a person to mark it built.${status === "released" ? " They also have to release it." : ""}`;
}

/** What to tell an agent about the verdict of a task that is now built or released. */
function says(status: string, proof: Proof, how: string, kept: boolean): string {
  if (proof.verdict === "none") return proof.reason;
  if (proof.verdict === "verified") return kept ? "Verified when it was marked built." : `Verified. ${proof.reason}`;
  return `${status === "built" ? "Built" : "Released"}, but Unverified. ${proof.reason} ${how}`;
}

type Options = {
  fields?: Change; // other columns to change with it
  first?: () => Promise<unknown>; // runs once the status is allowed, before it is written
  instead?: string; // for a refusal: what the agent can still do
};

/**
 * Sets a task's status. Built and released come with a verdict: judged when the task gets there, and kept when a built
 * one is released. Any other status clears it. Where the project requires proof, an agent without it is refused before
 * anything is written. `says` tells an agent about the verdict.
 */
export async function setStatus(
  db: Db,
  item: WorkRow,
  status: string,
  by: By,
  { fields, first, instead = "" }: Options = {},
): Promise<{ status: string; proof: Proof | null; says?: string }> {
  const save = async (verdict: { proof?: string | null; builtBy?: string | null }) => {
    await first?.();
    await db.update(workItems).set({ ...fields, ...verdict, status, updatedAt: now() }).where(eq(workItems.id, item.id));
  };
  if (!DONE.includes(status)) {
    await save({ proof: null, builtBy: null });
    return { status, proof: null };
  }

  const before: Proof = item.proof ? JSON.parse(item.proof) : NONE;
  // An agent may have proven a built task since, but Verified stays.
  const kept = status === "built" ? item.status === "built" && (by.type === "human" || before.verdict === "verified") : DONE.includes(item.status);
  if (kept && by.type === "human") {
    await save({});
    return { status, proof: before };
  }

  const task = await readTask(db, item);
  const proof = kept ? before : small(judge(task, item, by));
  if (by.type === "agent" && task.project.requireProof && proof.verdict !== "verified" && !(kept && item.status === status)) {
    const how = howTo(task, item, proof, kept ? "mark it built again and release it" : "try again", kept);
    if (how === CANT_PROVE) throw refusal(status, cantProve(status), instead);
    throw refusal(status, proof.reason, how, `If you can't, ask a person to ${status === "built" ? "mark it built" : "release it"}.`, instead);
  }
  await save(kept ? {} : { proof: JSON.stringify(proof), builtBy: by.name });
  const again = status === "built" ? "mark it built again" : "mark it built again and release it";
  return { status, proof, says: says(status, proof, howTo(task, item, proof, again, kept), kept) };
}

/** The verdict a new task starts with. No run has worked on it, so a built one has no proof. */
export function firstVerdict(project: ProjectRow, status: string, by: By) {
  if (!DONE.includes(status)) return { proof: null, builtBy: null };
  if (by.type === "agent" && project.requireProof) throw refusal(status, cantProve(status), "You can still create it with another status.");
  return { proof: JSON.stringify(NONE), builtBy: by.name };
}
