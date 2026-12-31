// The one place a task's status changes, and where a built task is judged as proven or not.
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../db";
import { agentRuns, repos, runChecks, sessions, workItems } from "../db/schema";
import { asRead, decidedFrom, KEEPS_CHANGING, TRIES } from "./as-read";
import { landing } from "./columns";
import { claimsOf, contentRead, firstClaim, knownCheck, knownContent, offsets, type Facts, type StoredState } from "./facts";
import { givenStatus } from "./given-status";
import { handoffWrites, type WrittenHandoff } from "./handoff";
import { idList, now } from "./ids";
import { ownChecks, type RepoRow } from "./repos";
import { cut, decideLast, decideProof, fewChecks, isFailure, isNotHere, NO_PROOF, NOT_ARRIVED, placeOf, UNSURE, type Proof } from "./proof";
import { ownKey, teamChange, teamToGoTo } from "./team-moves";
import { written as writtenNumber, type Team } from "./teams";
import { repoChange, repoOfWork, repoRefusal } from "./ticket-repo";
import type { WorkRow } from "./work";

/**
 * Whoever is signed in with a token is an agent. Only the signed-in app is a person. A merge on GitHub is neither: it has
 * the pull request, if there was one, and that one's last commit, if it is known. `byNumber` says that the call named the
 * task by its number.
 */
export type By = { type: "agent" | "human"; name: string; byNumber?: boolean } | { type: "merge"; name: string; pr: number | null; head?: string };
export type Change = Partial<Omit<typeof workItems.$inferInsert, "id" | "status" | "proof" | "builtBy">>;

/** What a write left on a ticket, by which someone can tell whether it changed since. */
export type Left = Pick<WorkRow, "updatedAt" | "place">;

/** The item is no longer as the caller read it, so nothing was written. */
export class WorkChanged extends Error {}

export const DONE = ["built", "released"];
const FRESH_FOR = 60_000;
const BEFORE_NUMBERS = "0.1.0"; // the one version of the plugin that sends its status check only for an id

/**
 * Whether an agent needs proof to finish a ticket of this repo. Without a repo it does when any repo of the workspace asks
 * for it, or leaving the repo out would be a way around it. SQLite only looks for one when there is no repo.
 */
const needsProof = (repoId: SQL) => sql<number>`(CASE WHEN ${repoId} IS NULL
  THEN EXISTS (SELECT 1 FROM projects WHERE workspace_id = work_items.workspace_id AND require_proof = 1)
  ELSE (SELECT require_proof FROM projects WHERE id = ${repoId}) END)`.as("needs_proof");

/** Whether the ticket's team has Triage. Null for a ticket without a team. */
const triage = sql<number | null>`(SELECT triage FROM teams WHERE id = work_items.team_id)`.as("triage");

/**
 * Whether no call can come from the run's agent session any more that its plugin sent no check for, though it named the
 * task by number. A main session can finish what its subagent claimed, so it has to have ended or be new enough as well.
 */
const sendsForNumbers = sql<number>`(agent_runs.stopped IS 'ended' OR agent_runs.script_version <> ${BEFORE_NUMBERS})
  AND EXISTS (SELECT 1 FROM agent_runs main
    WHERE main.workspace_id = agent_runs.workspace_id AND main.agent_session_id = agent_runs.agent_session_id AND main.agent_id = ''
      AND (main.stopped IS 'ended' OR main.script_version <> ${BEFORE_NUMBERS}))`.as("sends_for_numbers");

/**
 * What is known about these tasks, by their ids: who has claimed each, newest first, and the runs and checks that count in
 * the repo it has now. `to` is the repo they get with this change, and then each is the task as it will be there. `team` is
 * the team they go to.
 */
export async function readTasks(db: Db, ids: string[], by?: By, to?: RepoRow | null, team?: Pick<Team, "id">) {
  const these = idList(ids);
  const theirRepos = to === undefined ? sql`(SELECT project_id FROM work_items WHERE id IN ${these})` : sql`(${to?.id ?? null})`;
  const [found, repoRows, [target], runRows, checkRows, claimRows] = await db.batch([
    db
      .select({ item: workItems, was: decidedFrom.as("as_read"), triage, key: ownKey, needsProof: needsProof(to === undefined ? sql`work_items.project_id` : sql`${to?.id ?? null}`) })
      .from(workItems)
      .where(inArray(workItems.id, these)),
    db.select().from(repos).where(inArray(repos.id, theirRepos)),
    teamToGoTo(db, team?.id),
    db
      .select({ run: agentRuns, firstClaim, sendsForNumbers })
      .from(agentRuns)
      .where(inArray(agentRuns.id, db.select({ id: sessions.runId }).from(sessions).where(inArray(sessions.workItemId, these)))),
    db.select().from(runChecks).where(inArray(runChecks.workItemId, these)),
    db.select().from(sessions).where(inArray(sessions.workItemId, these)).orderBy(desc(sessions.startedAt), sql`rowid DESC`),
  ]);
  if (team && !target) throw new Error("Team not found");
  const tasks = found.map((current) => {
    const { id } = current.item;
    const sessionRows = claimRows.filter((session) => session.workItemId === id);
    const allRuns = runRows.filter(({ run }) => sessionRows.some((session) => session.runId === run.id));
    const allChecks = checkRows.filter((check) => check.workItemId === id);
    const repo = repoRows.find((row) => row.id === (to === undefined ? current.item.repoId : to?.id));
    const notAllowed = to === undefined || !by ? undefined : repoRefusal(current.item, to, by);
    const change = to === undefined || !by || notAllowed ? null : repoChange(db, current.item, to, by);
    const item: WorkRow = { ...current.item, ...change?.fields };
    // As sessionsFollow writes it.
    const claims = change && current.item.repoId === null ? sessionRows.map((row) => ({ ...row, repoId: row.repoId ?? item.repoId })) : sessionRows;
    const elsewhere = claims.length > 0 && claims[0].repoId !== item.repoId;
    const counts = (session: (typeof claims)[number] | undefined, at: number) => repoOfWork(item, session, at, elsewhere) === item.repoId;
    const everyRun = allRuns.map(readRun);
    const task = {
      item,
      was: current.was,
      triage: target?.triage ?? (current.triage === null || Boolean(current.triage)), // of the team it will be in
      target,
      move: target && by ? teamChange(db, current.item, current.key, target, by) : null,
      change,
      notAllowed, // why they can't give it that repo
      needsProof: Boolean(current.needsProof),
      required: repo ? ownChecks(repo) : [], // the repo's own checks
      claims,
      everyRun,
      runs: everyRun.filter((run) => claims.some((session) => session.runId === run.id && counts(session, session.startedAt))),
      // A run can have claimed the task in one repo and then in another.
      checks: allChecks.filter((check) => {
        const claim = claimAt(everyRun.find((run) => run.id === check.runId), check.ranAt);
        return counts(claims.find((session) => session.id === claim?.session), check.ranAt);
      }),
      /** Whether the last claim was in the repo the task has now. */
      claimedHere: claims.length > 0 && !elsewhere,
    };
    return [id, task] as const;
  });
  return new Map(tasks);
}
export type Task = Awaited<ReturnType<typeof readTasks>> extends Map<string, infer One> ? One : never;

/** The same of one task. */
async function readTask(db: Db, { id }: Pick<WorkRow, "id">, by?: By, to?: RepoRow | null, team?: Pick<Team, "id">): Promise<Task> {
  const task = (await readTasks(db, [id], by, to, team)).get(id);
  if (!task) throw new Error("Work item not found");
  return task;
}

/** A run with its computer's times made comparable with ours. */
function readRun({ run, firstClaim, sendsForNumbers }: { run: typeof agentRuns.$inferSelect; firstClaim: number | null; sendsForNumbers: number }) {
  const { latest, earliest } = offsets(run, firstClaim);
  const state = run.state ? (JSON.parse(run.state) as StoredState) : null;
  return {
    ...run,
    sendsForNumbers: Boolean(sendsForNumbers),
    claims: claimsOf(run),
    state,
    read: state ? contentRead(run, state.idAt, firstClaim) : undefined,
    onComputer: (at: number) => at - latest,
    earliest: (at: number) => at + earliest,
  };
}
type TaskRun = ReturnType<typeof readRun>;

const claimIn = (run: TaskRun, session: { id: string }) => run.claims.find((claim) => claim.session === session.id);
/** The claim a run held at a time on our clock. What came before the first one goes with that, as taskAt in runs.ts has it. */
const claimAt = (run: TaskRun | undefined, at: number) => run?.claims.findLast((claim) => claim.at <= run.onComputer(at)) ?? run?.claims[0];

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

/** The run that made the task's last claim, if that was in the repo it has now. */
const lastRun = ({ runs, claims, claimedHere }: Task) => (claimedHere ? runs.find((run) => claimIn(run, claims[0])) : undefined);

/** The content the task was last seen with. Null when someone else may have changed it since. */
function lastContent(task: Task, workItemId: string): string | null {
  const run = lastRun(task);
  if (!run?.state) return null;
  const { contentId, idAt } = run.state;
  // Once the run claimed another task, its folder is about that one.
  const last = run.claims.findLastIndex((claim) => claim.work === workItemId);
  if (idAt > (run.claims[last + 1]?.at ?? Infinity)) return null;
  const others = task.claims.filter((session) => !claimIn(run, session));
  return others.every(({ endedAt }) => endedAt !== null && endedAt <= run.earliest(idAt)) ? contentId : null;
}

/** Whether the run last saw exactly this commit in its folder. Its content id then says what the commit holds. */
function sawOnly(run: TaskRun | undefined, commit: string | undefined) {
  const { state } = run ?? {};
  // Read apart, the commit and the content id can be of different code.
  return Boolean(state && commit && state.commit === commit && !state.uncommitted.length && state.at === state.idAt);
}

/** The run an agent's call is judged on: the one on the task with the newest status check. */
const judgedRun = ({ item, runs, claims }: Task): TaskRun | undefined =>
  runs
    .filter((entry) => entry.workItemId === item.id)
    // Its folder is now about its newest claim, and that one can be from before the task's repo changed.
    .filter((entry) => claims.every((session) => session.id !== entry.sessionId || session.repoId === item.repoId))
    .sort((a, b) => (b.statusCheckAt ?? 0) - (a.statusCheckAt ?? 0) || b.lastSeenAt - a.lastSeenAt)[0];

/**
 * Whether this run's status check can prove a call that named the task by its number. Nobody knows which session calls,
 * and one with an older plugin, or without any, sent no check for it. So the check has to come from the session that
 * holds the task, and every other that claimed it must be known not to be such a caller. People don't call.
 */
function provesByNumber({ everyRun, claims }: Task, run: TaskRun) {
  const byAgents = claims.filter((claim) => claim.actorType !== "human");
  return byAgents[0]?.runId === run.id && byAgents.every(({ runId }) => everyRun.some((entry) => entry.id === runId && entry.sendsForNumbers));
}

function judge(task: Task, by: By): Proof {
  const { item, runs, required } = task;
  if (!runs.length) return NO_PROOF;
  const checks = task.checks.map((check) => {
    const run = runs.find((entry) => entry.id === check.runId);
    return { ...check, earliest: run?.earliest(run.onComputer(check.ranAt)) };
  });
  if (by.type === "merge") {
    // The pull request can hold commits that the run never had, and the folder changes that were never pushed.
    const run = lastRun(task);
    const contentId = sawOnly(run, by.head) ? lastContent(task, item.id) : null;
    const proof = decideProof({ checks, contentId, read: run?.read, required, fresh: true });
    if (proof.reason === UNSURE) return { ...proof, reason: "Couldn't confirm that the checks ran on the code that was merged." };
    return proof.verdict === "verified" ? { ...proof, reason: `Checks passed on the code that PR ${by.pr} merged.` } : proof;
  }
  if (by.type === "human") {
    const run = lastRun(task);
    const contentId = run?.state && knownContent(run.state) !== null ? lastContent(task, item.id) : null;
    return decideLast({ checks, contentId, read: run?.read, agentId: run?.agentId ?? "", required });
  }
  const run = judgedRun(task);
  const fresh = run !== undefined && isFresh(task, run) && (!by.byNumber || provesByNumber(task, run));
  return decideProof({ checks, contentId: run?.state?.contentId ?? null, read: run?.read, required, fresh });
}

/**
 * The checks of a task that has no verdict yet, as they would be in the one it gets if a person marks it built now.
 * `handedOver` are the facts of its last handoff that has any: where that verdict can't tell the code any more, what was
 * older then still is.
 */
export async function checksSoFar(db: Db, item: WorkRow, handedOver: Facts | undefined): Promise<Proof["checks"]> {
  const { checks } = judge(await readTask(db, item), { type: "human", name: "" });
  const wasOlder = (check: Proof["checks"][number]) => handedOver && knownCheck(handedOver, check)?.ranOn === "older";
  return fewChecks(checks.map((check) => (check.ranOn === "unknown" && wasOlder(check) ? { ...check, ranOn: "older" } : check)));
}

/** A proof as it is stored. It is read with every task, so only some checks stay. */
const small = (proof: Proof): Proof => ({ ...proof, reason: cut(proof.reason, 400), checks: fewChecks(proof.checks) });

/** Whether the task's last claim came from a session that reports to us. */
const lastClaimReports = (task: Task) => lastRun(task) !== undefined;

/** Whom to ask instead of trying again. An agent can't release what a person marked built without proof. */
function askPerson(status: string, built = false): string {
  if (built) return "Otherwise ask a person to release it.";
  return `Otherwise ask a person to mark it built.${status === "released" ? " They also have to release it." : ""}`;
}

/** Why the plugin says nothing about the task. A claim's report can also be lost on its way. */
const noReport = ({ runs, everyRun }: Task) =>
  runs.length
    ? "The last claim on this task didn't come from a session with the Versolle plugin, or its report hasn't reached Versolle."
    : everyRun.length
      ? "The task's repo has changed since a session with the Versolle plugin claimed it, so what that session recorded doesn't count."
      : "No claim on this task from a session with the Versolle plugin has reached Versolle.";

/** What to do about it: this session may have the plugin and have forgotten to claim. */
const claimFirst = (then: string) =>
  `If this session started with a Versolle brief, claim the task with claim_work, run its checks${then.includes(" and ") ? "," : " and"} ${then}.`;

/** What an agent can do to prove the task, ending with `then`. `kept` says the verdict is from earlier. */
function howTo({ item, required, runs }: Task, proof: Proof, then: string, kept: boolean): string {
  if (isNotHere(proof)) {
    return `To prove it, start a session in that folder, if it is a worktree or repo of its own, claim the task there with claim_work and run its checks. Then ${then}.`;
  }
  if (!kept && proof.reason === NOT_ARRIVED) {
    return runs.some((run) => run.workItemId === item.id)
      ? `To prove it, ${then}. If this session hasn't claimed the task, claim it and run its checks first.`
      : `To prove it, claim it with claim_work, run its checks, then ${then}.`;
  }
  const { rerun } = proof;
  // A listed check is given as it is listed. Any other is also given in words, as Windows PowerShell has no "&&".
  const place = rerun !== null && !required.includes(rerun) ? placeOf(rerun) : null;
  const where = place ? `in the ${place.folder} folder (\`${rerun}\`), on its own and` : "in the repo's main folder, on its own and";
  const run = rerun === null ? "run all the project's tests on their own, without a pipe" : `run \`${place?.command ?? rerun}\` ${where} without a pipe`;
  const steps = isFailure(proof) ? `fix that, then ${run}, or run the same command again` : run;
  return `To prove it, ${kept ? "claim it with claim_work if this session hasn't, " : ""}${steps}. Then ${then}.`;
}

const refusal = (status: string, ...why: string[]) =>
  new Error([`Nothing was saved: this repo requires proof before an agent sets a task to ${status}.`, ...why].filter(Boolean).join(" "));

const refusedWithoutRepo = (...why: string[]) =>
  new Error(
    ["Nothing was saved: a repo in this workspace requires proof, and this ticket has no repo. Claim it with claim_work and its repo, or ask a person to mark it built.", ...why]
      .filter(Boolean)
      .join(" "),
  );

/** What to tell an agent about the verdict of a task that is now built or released. */
function says(status: string, proof: Proof, how: string, kept: boolean): string {
  if (proof.verdict === "none") return `${proof.reason} ${how}`;
  if (proof.verdict === "verified") return kept ? "Verified when it was marked built." : `Verified. ${proof.reason}`;
  return `${status === "built" ? "Built" : "Released"}, but Unverified. ${proof.reason} ${how}`;
}

/** Only a person's name is kept with a verdict. */
const marker = (by: By) => (by.type === "human" ? by.name : null);

/** Whether a verdict outlasts this change of status, as when a built ticket is released. Else it is judged again, or cleared. */
export const keepsVerdict = (from: string, to: string) => (to === "built" ? from === "built" : to === "released" && DONE.includes(from));

/**
 * What a status change does to the verdict, and what to tell an agent about it. `keep` leaves the stored one as it is.
 * `refused` is for an agent that needs proof it doesn't have.
 */
function decide(task: Task, status: string, by: By, instead: string): { proof: Proof | null; keep: boolean; says?: string; refused?: Error } {
  if (!DONE.includes(status)) return { proof: null, keep: false };
  const { item, needsProof } = task;
  const before: Proof = item.proof ? JSON.parse(item.proof) : NO_PROOF;
  // An agent may have proven a built task since, but Verified stays.
  const kept = keepsVerdict(item.status, status) && (status === "released" || by.type !== "agent" || before.verdict === "verified");
  if (by.type === "merge") return { proof: { ...(kept ? before : small(judge(task, by))), merge: { pr: by.pr, to: status } }, keep: kept };
  if (kept && by.type === "human") return { proof: before, keep: true };

  const proof = kept ? before : small(judge(task, by));
  const nothingNew = proof.verdict === "none" || proof.reason === NOT_ARRIVED;
  // Without a report for this verdict, it matters whether the last claim could bring one.
  const unclaimed = (kept || nothingNew) && !lastClaimReports(task);
  // By its id a plugin can send proof that it can't send, or holds back, by number. Without a plugin there is none to send.
  const byId = by.type === "agent" && by.byNumber && !kept && (proof.reason === NOT_ARRIVED || (proof.verdict === "none" && needsProof));
  const useId = byId ? `Name the task by its id, ${item.id}, as proof doesn't always arrive for a number.` : "";
  const isRepeated = kept && item.status === status;
  // Checks that passed don't help without a repo: nobody knows which ones it would ask for.
  if (by.type === "agent" && needsProof && item.repoId === null && !isRepeated) return { proof: before, keep: true, refused: refusedWithoutRepo(instead) };
  if (by.type === "agent" && needsProof && proof.verdict !== "verified" && !isRepeated) {
    const then = kept ? "mark it built again and release it" : "try again";
    const why = unclaimed
      ? [noReport(task), useId, claimFirst(then), askPerson(status, kept)]
      : [proof.reason, useId, howTo(task, proof, then, kept), `If you can't, ask a person to ${status === "built" ? "mark it built" : "release it"}.`];
    return { proof: before, keep: true, refused: refusal(status, ...why, instead) };
  }
  const again = status === "built" ? "mark it built again" : "mark it built again and release it";
  const lead = proof.verdict === "none" ? "" : `${noReport(task)} `;
  const stays = isNotHere(proof) ? " Otherwise it stays Unverified." : "";
  // Without a new claim it is still released then, and mark_built leaves such a task alone.
  const thenAgain = status === "built" ? again : "set it to built with update_work and release it again";
  const how = unclaimed ? lead + claimFirst(again) : howTo(task, proof, thenAgain, kept) + stays;
  // Marking a built task again without new facts says nothing against what was found before.
  const keep = kept || (nothingNew && item.status === "built" && status === "built");
  return { proof: keep ? before : proof, keep, says: says(status, proof, [useId, how].filter(Boolean).join(" "), kept) };
}

/**
 * A refusal uses up the status check that came with it, or another session could pass with it later. A newer one stays.
 * They are told apart by the computer's own time, which stays the same when a report moves the check onto our clock.
 */
async function useUpCheck(db: Db, task: Task) {
  const run = judgedRun(task);
  if (!run || run.statusCheckAt === null) return;
  await db
    .update(agentRuns)
    .set({ statusCheckAt: null })
    .where(and(eq(agentRuns.id, run.id), sql`${agentRuns.statusCheckAt} - coalesce(${agentRuns.clockOffset}, 0) = ${run.onComputer(run.statusCheckAt)}`));
}

/**
 * For a call that finishes a ticket and can fail before setStatus judges it. The check that came with it is used up then
 * too. It is read first, as one that arrives while this runs came with another call.
 */
export async function orUseUpCheck<T>(db: Db, item: WorkRow, run: () => Promise<T>): Promise<T> {
  const task = await readTask(db, item);
  try {
    return await run();
  } catch (error) {
    await useUpCheck(db, task);
    throw error;
  }
}

/** `adds` are inserts, held to the condition they are given. `ends` are written after them and need one of their own. */
type Writes = { adds: BatchItem<"sqlite">[]; ends?: BatchItem<"sqlite">[] };
type Options = {
  fields?: Change; // other columns to change with it
  column?: string; // the column it goes to, if that is one of its team's for the status
  place?: number; // its place in that column, from placeFor. Without one, see givenStatus
  blockedReason?: string; // why, for a change to blocked
  team?: Pick<Team, "id">; // the team it goes to with it
  repo?: RepoRow | null; // the repo it gets with it, or null to take it out of its repo
  onlyIf?: SQL; // one more condition on the item for writing it. When it doesn't hold, this throws WorkChanged.
  stays?: string; // an item that has this status by then keeps it, and nothing is written
  // What to save with it, prepared again on every try. `status` is the one it really gets, and `at` its new updated_at.
  also?: (still: SQL, item: WorkRow, status: string, at: number) => Writes | Promise<Writes>;
  instead?: string; // for a refusal: what the agent can still do
  read?: Task; // what readTasks just gave for it, by the same person and with the same repo and team, to go by at first
};

/**
 * Sets a task's status. Built and released come with a verdict: judged when the task gets there, and kept when a built
 * one is released. Any other status clears it. Where the repo requires proof, an agent without it is refused.
 *
 * Another call can change the task between the reading and the writing. So everything is written at once, and only if
 * the task is still as it was read. If it isn't, it is read and judged again. `says` tells an agent about the verdict,
 * `was` is the status it had, and `status` the one it has now, which isn't always the one asked for. `number` is the one it
 * has in `team`, if that is given. `left` is there when it was written.
 */
export async function setStatus(
  db: Db,
  item: WorkRow,
  asked: string,
  by: By,
  { fields, column, place, blockedReason, team, repo, onlyIf, stays, also, instead = "", read }: Options = {},
): Promise<{ status: string; proof: Proof | null; says?: string; was: string; number?: string; left?: Left }> {
  for (let tries = 0; tries < TRIES; tries++) {
    const task = (tries === 0 && read) || (await readTask(db, item, by, repo, team));
    const status = landing(task, asked);
    const { change, move, target, notAllowed } = task;
    if (notAllowed) {
      await useUpCheck(db, task);
      throw notAllowed;
    }
    if (task.item.status === stays) {
      await useUpCheck(db, task);
      return { ...decide(task, stays, by, instead), status: stays, was: stays };
    }
    const { proof, keep, says, refused } = decide(task, status, by, instead);
    if (refused) {
      await useUpCheck(db, task);
      throw refused;
    }
    const unchanged = and(sql`${asRead(item.id)} IS ${task.was}`, move?.holds)!;
    const still = onlyIf ? sql`(${unchanged} AND EXISTS (SELECT 1 FROM work_items WHERE id = ${item.id} AND ${onlyIf}))` : unchanged;
    const updatedAt = now();
    const more: Writes = (await also?.(still, task.item, status, updatedAt)) ?? { adds: [] };
    const adds = [...(move?.adds(still) ?? []), ...(change?.adds(still) ?? []), ...more.adds];
    const ends = [...(change?.ends ?? []), ...(more.ends ?? [])];
    // A merge that releases a built task leaves its verdict and only adds itself.
    const verdict = {
      ...((!keep || by.type === "merge") && { proof: proof && JSON.stringify(proof) }),
      ...(!keep && { builtBy: proof && marker(by) }),
    };
    const update = db
      .update(workItems)
      .set({ ...givenStatus(status, { column, teamId: team?.id, place, blockedReason }), ...fields, ...change?.set, ...move?.set, ...verdict, updatedAt })
      .where(and(eq(workItems.id, item.id), still))
      .returning({ number: workItems.number, updatedAt: workItems.updatedAt, place: workItems.place });
    // A status check is good for one call. After the update, which no longer finds the task as it was read.
    const useCheck = db
      .update(agentRuns)
      .set({ statusCheckAt: null })
      .where(
        and(
          eq(agentRuns.workItemId, item.id),
          sql`EXISTS (SELECT 1 FROM work_items WHERE id = ${item.id} AND status = ${status} AND updated_at = ${updatedAt})`,
        ),
      );
    const writes = [...adds, update, useCheck, ...ends] as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]];
    const [saved] = ((await db.batch(writes)) as unknown as Array<Array<Left & { number: number | null }>>)[adds.length];
    if (saved) return { status, proof, says, was: task.item.status, left: { updatedAt: saved.updatedAt, place: saved.place }, ...(target && { number: writtenNumber(target.key, saved.number)! }) };
    if (onlyIf) throw new WorkChanged("Work item changed");
  }
  throw new Error(KEEPS_CHANGING);
}

/** Saves a handoff, with the status it comes with if any. When the status is refused, the handoff isn't saved either. */
export async function leaveHandoff(
  db: Db,
  item: WorkRow,
  written: WrittenHandoff,
  status: string | null,
  by: By,
): Promise<{ handoffId: string; status: string; says?: string }> {
  let handoffId = "";
  const prepare = async (still?: SQL, current = item) => {
    const { id, ...writes } = await handoffWrites(db, current, written, still);
    handoffId = id;
    return writes;
  };
  if (!status) {
    const { adds, ends } = await prepare();
    const touch = db.update(workItems).set({ updatedAt: now() }).where(eq(workItems.id, item.id)).returning({ status: workItems.status });
    const [[task]] = await db.batch([touch, ...adds, ...ends]);
    return { handoffId, status: task.status };
  }
  const set = await setStatus(db, item, status, by, {
    blockedReason: written.blockers?.[0],
    also: prepare,
    instead: "To save the handoff now, leave out the status.",
  });
  return { handoffId, ...set };
}

/** The verdict a new task starts with. No run has worked on it, so a built one has no proof. */
export async function firstVerdict(db: Db, workspaceId: string, repo: RepoRow | null, status: string, by: By) {
  if (!DONE.includes(status)) return { proof: null, builtBy: null };
  if (by.type === "agent" && !repo) {
    const strict = await db.select({ id: repos.id }).from(repos).where(and(eq(repos.workspaceId, workspaceId), eq(repos.requireProof, 1))).limit(1).get();
    if (strict) throw refusedWithoutRepo();
  }
  if (by.type === "agent" && repo?.requireProof) {
    const then = `mark it built${status === "released" ? " and release it" : ""}`;
    throw refusal(
      status,
      "A new task has no proof yet, so create it with another status.",
      `Then, if this session started with a Versolle brief, claim it with claim_work, run its checks and ${then}.`,
      askPerson(status),
    );
  }
  return { proof: JSON.stringify(NO_PROOF), builtBy: marker(by) };
}
