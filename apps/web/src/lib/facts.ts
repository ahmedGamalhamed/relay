// What the plugin's reports say about a task, as opposed to what an agent wrote about it.
import { and, desc, eq, gt, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db";
import { agentRuns, runChecks } from "../db/schema";
import { QUIET_AFTER } from "./checkpoint";
import { sha256 } from "./crypto";
import { ownChecks } from "./repos";
import { decideLast, decideProof, fewChecks, type Proof, type RanOn, type Read } from "./proof";
import type { SeenCommit, State } from "./runs";

export type Run = typeof agentRuns.$inferSelect;
/**
 * `at` is on the computer's clock. `was` is only on a resumed claim: the fingerprint of the folder's state then. It is
 * taken off once a report leaves open what the claim brought.
 */
export type Claim = { work: string; session: string; at: number; was?: string | null };
type Check = typeof runChecks.$inferSelect;
/**
 * A run's state as it is stored. `at` is when git was read, and `idAt` when the content id was. `open` is when the
 * session last ended in the middle of a turn, which may have changed the code since.
 */
export type StoredState = State & { at: number; idAt: number; open?: number };
export type OwnCommit = Omit<SeenCommit, "made"> & { made?: { at: number; branch: string } };
export type Facts = {
  at: number; // when git was read
  branch: string;
  commit: string | null;
  commits: OwnCommit[]; // "made" is only on the task's own work, and its time is on our clock
  files: string[];
  uncommitted: string[];
  unpushed: number | null;
  checks: Proof["checks"];
  shared: boolean; // another session was working in the same folder
  stopped: Run["stopped"];
};

/** The run's claims, oldest first. */
export const claimsOf = (run: Pick<Run, "claims">): Claim[] => (run.claims ? JSON.parse(run.claims) : []);

/** When we made the run's first claim. */
export const firstClaim = sql<number | null>`(SELECT started_at FROM sessions WHERE id = json_extract(agent_runs.claims, '$[0].session'))`.as("first_claim");

/**
 * What makes a run's computer's times comparable with ours. With `latest` they can be too late, by as much as its
 * quickest report was delayed. They can't be before `earliest`, because its first claim was reported after we made it.
 */
export function offsets(run: Pick<Run, "claims" | "clockOffset">, firstClaim: number | null) {
  const latest = run.clockOffset ?? 0;
  return { latest, earliest: firstClaim === null ? -Infinity : Math.min(latest, firstClaim - claimsOf(run)[0].at) };
}

/** When the run read the content id of its state. */
export function contentRead(run: Pick<Run, "id" | "claims" | "clockOffset">, idAt: number, firstClaim: number | null): Read {
  const { latest, earliest } = offsets(run, firstClaim);
  return { runId: run.id, at: idAt + latest, earliest: idAt + earliest };
}

/** The content id, unless the session ended in the middle of a turn after it was read. */
export const knownContent = ({ contentId, idAt, open = 0 }: StoredState) => (open > idAt ? null : contentId);

// Another run in the folder, seen within 10 minutes of this one's last report.
const shared = sql<number>`EXISTS (SELECT 1 FROM agent_runs other
  WHERE other.workspace_id = agent_runs.workspace_id AND other.id <> agent_runs.id
    AND other.folder_hash = agent_runs.folder_hash AND other.machine IS agent_runs.machine
    AND other.last_seen_at > agent_runs.last_seen_at - 600000
    AND other.started_at < agent_runs.last_seen_at + 600000
    AND (other.last_seen_at >= agent_runs.last_seen_at
      OR other.stopped IS NOT 'ended'))`.as("shared");

// A subagent stops at a usage limit with its main session, which is the one that reports it.
export const stoppedNow: SQL<Run["stopped"]> = sql`CASE WHEN agent_runs.stopped IS NOT 'ended' AND EXISTS (SELECT 1 FROM agent_runs main
  WHERE main.workspace_id = agent_runs.workspace_id AND main.agent_session_id = agent_runs.agent_session_id
    AND main.agent_id = '' AND main.stopped = 'limit') THEN 'limit' ELSE agent_runs.stopped END`;

// When the other runs of the same agent session first saw each commit.
const seenByOthers = sql<string>`(SELECT json_group_object(id, at) FROM (
  SELECT seen.key AS id, min(seen.value) AS at FROM agent_runs other, json_each(other.commits_seen) seen
  WHERE other.workspace_id = agent_runs.workspace_id AND other.agent_session_id = agent_runs.agent_session_id AND other.id <> agent_runs.id
  GROUP BY seen.key))`.as("seen_by_others");

/** In one folder a session and its subagents all see each commit. It belongs to the one that saw it first. */
export const sawFirst = (agentId: string, at: number, others: number | undefined) =>
  others === undefined || at < others || (at === others && !agentId);

/** A time in which a session held a task, on our clock. `beside` says that it was another one, in the run's folder. */
type Stint = { session: string; work: string; beside: 0 | 1; from: number; to: number | null };

/**
 * When the tasks in `works` were held, and when the folder's other sessions held any. One that left without an end
 * counts for as long as it doesn't look stalled.
 */
export const stintsOf = (works: SQL, folder: SQL = sql`agent_runs.folder_hash`, machine: SQL = sql`agent_runs.machine`) => sql<string>`(
  SELECT json_group_array(json(stint)) FROM (
    SELECT json_object('session', id, 'work', work_item_id, 'beside', 0, 'from', started_at, 'to', ended_at) AS stint
    FROM sessions WHERE work_item_id IN ${works}
    UNION ALL
    SELECT json_object('session', held.id, 'work', held.work_item_id, 'beside', 1, 'from', held.started_at,
      'to', min(coalesce(held.ended_at, other.last_seen_at + ${sql.raw(String(QUIET_AFTER))}), other.last_seen_at + ${sql.raw(String(QUIET_AFTER))}))
    FROM agent_runs other, json_each(other.claims) claim JOIN sessions held ON held.id = json_extract(claim.value, '$.session')
    WHERE other.workspace_id = agent_runs.workspace_id AND other.agent_session_id <> agent_runs.agent_session_id
      AND other.folder_hash = ${folder} AND other.machine IS ${machine}
      AND other.last_seen_at > agent_runs.started_at - ${sql.raw(String(QUIET_AFTER))}))`;

/**
 * Whether a commit is a claim's own work: made in the folder since, and first written since too, or while the same task
 * was held before. A rebase makes the commits of earlier tasks again. When another session in the folder held another
 * task, nobody can tell whose it is.
 */
export function isOwn(made: SeenCommit["made"], claim: Claim, offset: number, stints: Stint[]): boolean {
  if (!made || made.at <= claim.at) return false;
  const [at, wrote] = [made.at + offset, made.wrote + offset];
  const isBefore = ({ session, work, beside, from, to }: Stint) =>
    !beside && work === claim.work && session !== claim.session && from <= wrote && wrote <= (to ?? Infinity);
  // Git's log has whole seconds.
  const isUnclear = ({ work, beside, from, to }: Stint) => beside && work !== claim.work && from <= at + 999 && at <= to!;
  return (made.wrote > claim.at || stints.some(isBefore)) && !stints.some(isUnclear);
}

// The checks that the repo of the run's task lists. A task without a repo has none.
const required = sql<string | null>`(SELECT required_checks FROM projects WHERE id = CASE WHEN agent_runs.work_item_id IS NULL
  THEN agent_runs.project_id ELSE (SELECT project_id FROM work_items WHERE id = agent_runs.work_item_id) END)`.as("required");
const stints = stintsOf(sql`(SELECT json_extract(value, '$.work') FROM json_each(agent_runs.claims))`).as("stints");

const findRuns = (db: Db, which: SQL | undefined, most = 1) =>
  db
    .select({ run: agentRuns, shared, seenByOthers, stints, required, stoppedNow: stoppedNow.as("stopped_now"), firstClaim })
    .from(agentRuns)
    .where(which)
    .orderBy(desc(agentRuns.lastSeenAt))
    .limit(most);

/**
 * The reads readFacts needs, to send in one batch with others. A run that has claimed another task since is only
 * found by its id.
 */
export function factReads(db: Db, workItemId: string, claim: { sessionId?: string; runId?: string } = {}) {
  const which = claim.runId
    ? eq(agentRuns.id, claim.runId)
    : and(eq(agentRuns.workItemId, workItemId), claim.sessionId ? eq(agentRuns.sessionId, claim.sessionId) : undefined);
  return [
    findRuns(db, which),
    db.select().from(runChecks).where(eq(runChecks.workItemId, workItemId)),
  ] as const;
}

// The run recorded a commit, an uncommitted file or a check.
const didWork = sql`(EXISTS (SELECT 1 FROM run_checks WHERE run_id = agent_runs.id) OR (json_extract(agent_runs.state, '$.at') > 0
  AND (json_array_length(agent_runs.state, '$.commits') > 0 OR json_array_length(agent_runs.state, '$.uncommitted') > 0)))`;

/**
 * The same reads for the last session of a repo that ended without ever having a task, but did record something.
 * `except` is a run's id.
 */
export function tasklessReads(db: Db, workspaceId: string, repoId: string, except: string) {
  const last = sql`(SELECT id FROM agent_runs WHERE workspace_id = ${workspaceId} AND project_id = ${repoId} AND agent_id = ''
    AND work_item_id IS NULL AND stopped = 'ended' AND json_extract(state, '$.at') > 0 AND id <> ${except}
    AND ${didWork} ORDER BY last_seen_at DESC LIMIT 1)`;
  return [findRuns(db, eq(agentRuns.id, last)), db.select().from(runChecks).where(eq(runChecks.runId, last))] as const;
}

export type FoundRun = { run: Run; shared: number; seenByOthers: string; stints: string; required: string | null; stoppedNow: Run["stopped"]; firstClaim: number | null };

/**
 * One claim of a run, with how long it was held on the computer's clock and the commits first seen in that time. For a
 * run that never had one, that is all its time.
 */
function held({ run, seenByOthers }: FoundRun, sessionId: string | null) {
  const claims = claimsOf(run);
  const index = claims.findIndex((claim) => claim.session === sessionId);
  const [from, to] = [claims.length ? (claims[index]?.at ?? Infinity) : 0, claims[index + 1]?.at ?? Infinity];
  const others: Record<string, number> = JSON.parse(seenByOthers);
  const seen = Object.entries<number>(JSON.parse(run.commitsSeen ?? "{}"));
  const commits = new Set(seen.filter(([id, at]) => at > from && at <= to && sawFirst(run.agentId, at, others[id])).map(([id]) => id));
  return { claim: claims[index] as Claim | undefined, from, to, commits };
}

/** Says whether two states of a folder are the same. Null when that can't be told. */
export async function fingerprint(stored: string | null | undefined): Promise<string | null> {
  if (!stored) return null;
  const { at, idAt: _, open: __, ...state } = JSON.parse(stored);
  return at && state.contentId !== null ? sha256(JSON.stringify(state)) : null;
}

/** Whether a resumed claim surely brought nothing: no commit, no check, and the folder as it was. */
export async function broughtNothing(found: FoundRun | undefined, checks: Check[], sessionId: string): Promise<boolean> {
  if (!found) return false;
  const { run } = found;
  const { claim, from, to, commits } = held(found, sessionId);
  if (!claim?.was || commits.size) return false;
  // Since the claim, git only said what the content is. That doesn't show a commit.
  const { at, idAt }: { at: number; idAt: number } = JSON.parse(run.state ?? "{}");
  if (idAt > at && idAt > from) return false;
  const since = (check: Check) => check.ranAt - run.clockOffset! >= from && check.ranAt - run.clockOffset! < to;
  return !checks.some((check) => check.runId === run.id && since(check)) && claim.was === (await fingerprint(run.state));
}

/** The facts for one claim of a run. Null when there is no run, or git never answered in it. */
export function readFacts(
  found: FoundRun | undefined,
  checks: Check[],
  sessionId = found?.run.sessionId ?? null,
): Facts | null {
  const state: StoredState | null = found?.run.state ? JSON.parse(found.run.state) : null;
  if (!found || !state?.at) return null;
  const { run } = found;
  const { claim, commits: mine, to } = held(found, sessionId);
  const offset = run.clockOffset ?? 0;
  const stints: Stint[] = JSON.parse(found.stints);
  const commits = state.commits
    .filter((commit) => mine.has(commit.id))
    .map(({ made, ...commit }) =>
      made && (!claim || isOwn(made, claim, offset, stints)) ? { ...commit, made: { at: made.at + offset, branch: made.branch } } : commit,
    );
  return {
    at: state.at + offset,
    branch: state.branch,
    commit: state.commit,
    commits,
    // The state doesn't say which commit touched a file. With no commits of its own, only the uncommitted ones are left.
    files: commits.length ? state.files : state.uncommitted,
    uncommitted: state.uncommitted,
    unpushed: state.unpushed,
    // Read after the next claim, the content is that task's.
    checks: decideLast({
      checks,
      contentId: state.idAt <= to ? knownContent(state) : null,
      read: contentRead(run, state.idAt, found.firstClaim),
      agentId: run.agentId,
      required: ownChecks({ requiredChecks: found.required ?? "[]" }),
      until: to + offset,
    }).checks,
    shared: Boolean(found.shared),
    stopped: found.stoppedNow,
  };
}

/**
 * What earlier facts have of the same run of a check. Its time can only have moved back, when a faster report corrected
 * the clock. Two commands can look the same once trimmed: if their times don't tell them apart either, nothing is known.
 */
export function knownCheck(facts: Facts, { shown, subdir, ranAt }: Facts["checks"][number]) {
  const alike = facts.checks.filter((check) => check.shown === shown && check.subdir === subdir && check.ranAt >= ranAt);
  return alike.find((check) => check.ranAt === ranAt) ?? (new Set(alike.map((check) => check.ranOn)).size === 1 ? alike.at(-1) : undefined);
}

/**
 * The facts of an earlier claim, `before`, with what arrived after its handoff. Once the run's state was read for its
 * next task, only the checks can still be this one's.
 */
export function withLate(before: Facts, now: Facts, found: FoundRun, sessionId: string): Facts {
  const { shared, stopped } = before;
  const isMine = now.at - found.run.clockOffset! <= held(found, sessionId).to;
  const ranOn = (check: Facts["checks"][number]): RanOn => {
    const known = knownCheck(before, check);
    if (!known) return check.ranOn;
    if (!isMine) return known.ranOn;
    if (check.ranOn !== "unknown") return check.ranOn;
    // What was current stays so only for the same reading of git, which a corrected clock moved as far as the check.
    const isSame = known.ranAt - check.ranAt === before.at - now.at;
    return known.ranOn === "current" && !isSame ? "unknown" : known.ranOn;
  };
  return { ...(isMine ? now : before), shared, stopped, checks: now.checks.map((check) => ({ ...check, ranOn: ranOn(check) })) };
}

/** The facts of the run that last worked on a task. */
export async function factsForWork(db: Db, workItemId: string): Promise<Facts | null> {
  const [runs, checks] = await db.batch(factReads(db, workItemId));
  return readFacts(runs[0], checks);
}

const MOST_UNTRACKED = 20;

/**
 * The sessions of a repo seen since a time that did some work but never had a task, newest first. One whose subagent
 * has a task isn't one. A subagent only gets a run of its own with a claim, so each is the only run of its session and
 * its commits are its own.
 */
export async function untrackedRuns(db: Db, workspaceId: string, repoId: string, since: number) {
  const which = and(
    eq(agentRuns.workspaceId, workspaceId),
    eq(agentRuns.repoId, repoId),
    isNull(agentRuns.workItemId),
    gt(agentRuns.lastSeenAt, since),
    sql`NOT EXISTS (SELECT 1 FROM agent_runs other WHERE other.workspace_id = agent_runs.workspace_id
      AND other.agent_session_id = agent_runs.agent_session_id AND other.work_item_id IS NOT NULL)`,
    didWork,
  );
  const newest = db.select({ id: agentRuns.id }).from(agentRuns).where(which).orderBy(desc(agentRuns.lastSeenAt)).limit(MOST_UNTRACKED);
  const [runs, checks] = await db.batch([
    findRuns(db, which, MOST_UNTRACKED),
    db.select().from(runChecks).where(inArray(runChecks.runId, newest)),
  ]);
  return runs.map((found) => {
    const { id, agent, machine, lastSeenAt } = found.run;
    const own = checks.filter((check) => check.runId === id);
    const facts = readFacts(found, own);
    return {
      id,
      agent,
      machine,
      lastSeenAt,
      stopped: found.stoppedNow,
      branch: facts?.branch ?? null,
      commits: facts?.commits.length ?? 0,
      uncommitted: facts?.uncommitted.length ?? 0,
      unpushed: facts?.unpushed ?? null,
      shared: facts?.shared ?? false,
      checks: fewChecks(facts?.checks ?? decideProof({ checks: own, contentId: null, required: [], fresh: true }).checks),
    };
  });
}
