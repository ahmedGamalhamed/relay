// Stores what the Claude Code plugin reports as an agent works: the folder's git state and the results of checks.
// Reports come from background processes, so they can be late, repeated or out of order. Nothing in one is trusted.
import { and, eq, inArray, isNull, lt, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../db";
import { agentRuns, apiTokens, repos, runChecks, sessions, workItems } from "../db/schema";
import { claimsOf, fingerprint, isOwn, sawFirst, stintsOf, type Claim, type Run } from "./facts";
import { canonicalRepoUrl } from "./github-url";
import { addCommits, moveCommits, nameCommits, openSession, recoverClaim } from "./handoff";
import { id, now } from "./ids";
import { person, shortTitle } from "./plain-text";
import { pickRepo, reposByAge, withAddress, type RepoRow } from "./repos";
import type { CheckRow } from "./proof";
import { ticketId } from "./teams";
import { fillRepo } from "./ticket-repo";

/**
 * `made` is only on a commit that was made in the session's folder: when, on the computer's clock, and on which branch.
 * One without it was pulled in, or is a merge, or nobody can tell. `wrote` is when it was first written: a rebase and a
 * cherry-pick make a commit again.
 */
export type SeenCommit = { id: string; subject: string; made?: { at: number; branch: string; wrote: number } };
/** A folder's git facts, as packages/agent-plugin/src/git.mjs reads them, without the folder's path. */
export type State = {
  repo: string | null; branch: string; commit: string | null; commits: SeenCommit[];
  files: string[]; uncommitted: string[]; unpushed: number | null; contentId: string | null;
};
export type Report = {
  v: string; agent: string; session: string; agentId?: string; machine?: string; folder?: string; project?: string;
  sentAt: number; state?: State; checks?: Array<CheckRow & { toolUseId: string }>;
  claimed?: { work: string; session: string };
  before?: string; // the id or number of the ticket whose status is about to change
  stopped?: "limit" | "error" | "ended";
  open?: boolean; // with "ended": the last turn was still open, or its report wasn't confirmed
};

/** What the plugin sends when a session starts. `source` is Claude Code's word for how. */
export type Start = Pick<Report, "v" | "agent" | "session" | "machine" | "folder" | "project" | "sentAt"> & { source: string; repo?: string };

const MOST = 50; // Commits or files in a list. Checks are all kept: a dropped failure could leave a false Verified.
const LONGEST = 1000; // A check's command, folder and id.

const invalid = (field: string): never => {
  throw new Error(`Invalid report: ${field}`);
};
function object(value: unknown, field: string) {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : invalid(field);
}
const string = (value: unknown, field: string) => (typeof value === "string" ? value : invalid(field));
const text = (value: unknown, max: number, field: string) => string(value, field).trim().slice(0, max);
const filled = (value: unknown, max: number, field: string) => text(value, max, field) || invalid(field);
const array = (value: unknown, field: string): unknown[] => (Array.isArray(value) ? value : invalid(field));
const list = (value: unknown, field: string) => array(value, field).slice(0, MOST);
const number = (value: unknown, field: string) =>
  typeof value === "number" && value >= 0 && value < 1e15 ? Math.round(value) : invalid(field);
const flag = (value: unknown, field: string) => (typeof value === "boolean" ? value : invalid(field));
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], field: string) =>
  allowed.includes(value as T) ? (value as T) : invalid(field);
const optional = <T>(value: unknown, read: (value: unknown) => T) => (value == null ? undefined : read(value));
const nullable = <T>(value: unknown, read: (value: unknown) => T) => (value == null ? null : read(value));

const commitId = (value: unknown, field: string) => {
  const hash = text(value, 64, field);
  return /^[0-9a-f]{7,64}$/i.test(hash) ? hash : invalid(field);
};
// A cut id could match other content, so one that is too long is no id at all, and neither is an empty one.
const contentId = (value: unknown) =>
  nullable(value, (v) => {
    const hash = string(v, "contentId");
    return hash && hash.length <= 64 ? hash : null;
  });
// The login comes off before the address is cut, or part of a long one would be kept.
const address = (value: unknown) => {
  const whole = string(value, "repo");
  return whole.length > 4000 ? null : (canonicalRepoUrl(whole)?.slice(0, 300) ?? null);
};
const files = (value: unknown, field: string) =>
  list(value ?? [], field).map((file) => string(file, field).slice(0, 300)).filter(Boolean);

function parseState(value: unknown): State {
  const state = object(value, "state");
  return {
    repo: nullable(state.repo, address),
    branch: text(state.branch, 200, "branch"),
    commit: state.commit === null ? null : commitId(state.commit, "commit"),
    commits: list(state.commits ?? [], "commits").map((entry) => {
      const commit = object(entry, "commits");
      const made = optional(commit.made, (value) => {
        const { at, branch, wrote } = object(value, "commits");
        return { at: number(at, "commits"), branch: text(branch, 200, "commits"), wrote: number(wrote, "commits") };
      });
      return { id: commitId(commit.id, "commits"), subject: text(commit.subject, 200, "commits"), ...(made && { made }) };
    }),
    files: files(state.files, "files"),
    uncommitted: files(state.uncommitted, "uncommitted"),
    unpushed: nullable(state.unpushed, (v) => number(v, "unpushed")),
    contentId: contentId(state.contentId),
  };
}

function parseCheck(value: unknown): CheckRow & { toolUseId: string } {
  const check = object(value, "checks");
  let cut = false;
  // Not trimmed: these say which command ran where, and a pass clears the failures of the same one.
  const exact = (field: string) => {
    const whole = string(check[field], field);
    cut ||= whole.length > LONGEST;
    return whole.slice(0, LONGEST);
  };
  const row: CheckRow & { toolUseId: string } = {
    toolUseId: filled(check.toolUseId, 200, "toolUseId"),
    checkId: exact("checkId") || invalid("checkId"),
    shown: exact("shown") || invalid("shown"),
    core: exact("core") || invalid("core"),
    subdir: exact("subdir"),
    kind: filled(check.kind, 40, "kind"),
    full: flag(check.full, "full"),
    whole: flag(check.whole, "whole"),
    result: oneOf(check.result, ["passed", "failed", "unknown"], "result"),
    why: nullable(check.why, (v) => oneOf(v, ["piped", "hidden", "background", "changed", "elsewhere"], "why")),
    contentId: contentId(check.contentId),
    listed: nullable(check.listed, () => exact("listed")),
    ranAt: number(check.ranAt, "ranAt"),
  };
  // Cut short, two commands can look the same, so such a pass doesn't count.
  return cut && row.result === "passed" ? { ...row, result: "unknown" } : row;
}

/** Reads a body. Fields it doesn't know are ignored, because the plugin can be newer than the server. */
function parseBody(body: string) {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    invalid("not JSON");
  }
  return object(json, "not an object");
}

/** What every body says: which session of which agent it is, and where. */
const parseSender = (body: Record<string, unknown>) => ({
  v: filled(body.v, 50, "v"),
  agent: filled(body.agent, 100, "agent"),
  session: filled(body.session, 200, "session"),
  machine: optional(body.machine, (v) => text(v, 100, "machine")),
  folder: optional(body.folder, (v) => text(v, 128, "folder")),
  project: optional(body.project, (v) => text(v, 100, "project")),
  sentAt: number(body.sentAt, "sentAt"),
});

export function parseStart(body: string): Start {
  const start = parseBody(body);
  return {
    ...parseSender(start),
    source: text(start.source, 40, "source"),
    repo: optional(start.repo, address) ?? undefined,
  };
}

export function parseReport(body: string): Report {
  const report = parseBody(body);
  return {
    ...parseSender(report),
    agentId: optional(report.agentId, (v) => text(v, 200, "agentId")),
    state: optional(report.state, parseState),
    checks: optional(report.checks, (v) => array(v, "checks").map(parseCheck)),
    claimed: optional(report.claimed, (v) => {
      const claimed = object(v, "claimed");
      return { work: filled(claimed.work, 100, "claimed"), session: filled(claimed.session, 200, "claimed") };
    }),
    before: optional(report.before, (v) => text(v, 100, "before")),
    stopped: optional(report.stopped, (v) => oneOf(v, ["limit", "error", "ended"], "stopped")),
    open: optional(report.open, (v) => flag(v, "open")),
  };
}

/**
 * The runs of the report's agent session, each made when it is first needed. `run` is the subagent's own if it has one,
 * which its first claim makes, or else the main one. `claim` is the reported claim's session, if it is a real one. The
 * workspace's repos come along if the report can be about one, as another round trip would cost a hook too much time.
 */
async function findRun(db: Db, workspaceId: string, report: Report, received: number) {
  const agentId = report.agentId || "";
  const needsRepos = report.claimed || report.state || report.project;
  const find = async () => {
    const [runs, [claim], repoRows = []] = await db.batch([
      db
        .select()
        .from(agentRuns)
        .where(and(eq(agentRuns.workspaceId, workspaceId), eq(agentRuns.agentSessionId, report.session))),
      db
        .select()
        .from(sessions)
        .where(
          and(
            eq(sessions.id, report.claimed?.session ?? ""),
            eq(sessions.workspaceId, workspaceId),
            eq(sessions.workItemId, report.claimed?.work ?? ""),
          ),
        ),
      ...(needsRepos ? [reposByAge(db, workspaceId)] : []),
    ]);
    const main = runs.find((row) => row.agentId === "");
    const run = runs.find((row) => row.agentId === agentId) ?? (claim ? undefined : main);
    return { runs, run, main, claim: claim as typeof claim | undefined, repoRows };
  };
  const { run, main, ...found } = await find();
  if (run && main) return { ...found, run, main };
  // Another report of the same new session can get there first.
  await db
    .insert(agentRuns)
    .values(
      ["", ...(found.claim && agentId ? [agentId] : [])].map((who) => ({
        id: id("run"),
        workspaceId,
        agent: report.agent,
        agentSessionId: report.session,
        agentId: who,
        clockOffset: received - report.sentAt,
        scriptVersion: report.v,
        startedAt: received,
        lastSeenAt: received,
      })),
    )
    .onConflictDoNothing();
  const made = await find();
  return { ...made, run: made.run!, main: made.main! };
}

const claimAt = sql`json_extract(value, '$.at')`;

/**
 * The run's claims with one more, once each and by time. Worked out in the write, so that two can't lose one. SQLite
 * takes "value" from the row that has the lowest "at".
 */
const claimsWith = (claim: string | SQL) => sql`(
  SELECT json_group_array(json(value)) FROM (
    SELECT value, min(${claimAt}) AS at
    FROM (SELECT value FROM json_each(${agentRuns.claims}) UNION ALL SELECT ${claim})
    GROUP BY json_extract(value, '$.session') ORDER BY at))`;

/** Notes on the claim the run held at a time that nobody can tell any more whether it brought something. */
const cannotTell = (db: Db, runId: string, at: number) =>
  db
    .update(agentRuns)
    .set({
      claims: sql`coalesce(json_remove(${agentRuns.claims}, '$[' ||
        (SELECT max(key) FROM json_each(${agentRuns.claims}) WHERE ${claimAt} <= ${at}) || '].was'), ${agentRuns.claims})`,
    })
    .where(eq(agentRuns.id, runId));

/**
 * Notes on the state of every run of the session that it ended in the middle of a turn, as a subagent's task ends with it.
 * A state read after that says again what the code is.
 */
const endedOpen = (db: Db, { workspaceId, agentSessionId }: Agent, at: number) =>
  db
    .update(agentRuns)
    .set({ state: sql`json_set(${agentRuns.state}, '$.open', max(${at}, coalesce(json_extract(${agentRuns.state}, '$.open'), 0)))` })
    .where(and(eq(agentRuns.workspaceId, workspaceId), eq(agentRuns.agentSessionId, agentSessionId)));

/** Points the run at the newest of its claims. */
function followNewest(db: Db, runId: string) {
  const newest = (field: SQL) => sql`(SELECT json_extract(value, ${field}) FROM json_each(${agentRuns.claims}) ORDER BY ${claimAt} DESC LIMIT 1)`;
  return db
    .update(agentRuns)
    .set({ workItemId: newest(sql`'$.work'`), sessionId: newest(sql`'$.session'`) })
    .where(eq(agentRuns.id, runId));
}

/** Notes on a claim which run made it, so that a task's runs are found without reading the others. */
const claimedBy = (db: Db, sessionId: string, runId: string) => db.update(sessions).set({ runId }).where(eq(sessions.id, sessionId));

/** The task the run held at a time on the computer's clock. What came before the first claim goes with that one. */
const taskAt = (runId: string | SQL, at: SQL) => sql`(
  SELECT json_extract(value, '$.work') FROM agent_runs, json_each(agent_runs.claims) WHERE agent_runs.id = ${runId}
  ORDER BY ${claimAt} <= ${at} DESC, abs(${claimAt} - ${at}) LIMIT 1)`;

/** An agent session, or one subagent in it. */
type Agent = Pick<Run, "workspaceId" | "agentSessionId" | "agentId">;
const runOf = ({ workspaceId, agentSessionId }: Agent, agentId: string) =>
  and(eq(agentRuns.workspaceId, workspaceId), eq(agentRuns.agentSessionId, agentSessionId), eq(agentRuns.agentId, agentId));

/** Marks an agent's runs as ended if they were running at that time. */
const markEnded = (db: Db, runs: SQL | undefined, at: number | SQL) =>
  db
    .update(agentRuns)
    .set({ stopped: "ended", endedAt: sql`max(coalesce(${agentRuns.endedAt}, 0), ${at})` })
    .where(
      and(
        runs,
        // An older end is from before the session started again.
        sql`${at} >= coalesce(${agentRuns.resumedAt}, 0)`,
        sql`NOT EXISTS (SELECT 1 FROM json_each(${agentRuns.claims}) WHERE ${claimAt} > ${at})`,
      ),
    );

/** The main run's "ends" with one more value. The greatest of each key stays, so two reports can come in any order. */
const mergedEnds = (key: string, value: number | string) => sql`(SELECT key, max(value) AS at FROM (
  SELECT key, value FROM json_each(${agentRuns.ends}) UNION ALL SELECT ${key}, ${value}) GROUP BY key)`;
const endsWith = (key: string, value: number) => sql`(SELECT json_group_object(key, at) FROM ${mergedEnds(key, value)})`;

const MOST_FOLDERS = 20;
/**
 * Which repos the session's folders are of: for each the id of the one with its remote's address, or nothing if there is
 * none here. With the time in front, so that the newest is the greatest. It is kept beside the ends, as a worker from
 * before this leaves alone there what it doesn't know. In the state, that one would take it for a change.
 */
const placeKey = (folder: string) => `in:${folder}`;
const withPlace = (folder: string, repoId: string, at: number) => sql`(SELECT json_group_object(key, at) FROM (
  SELECT key, at, substr(key, 1, 3) = 'in:' AS is_folder, row_number() OVER (PARTITION BY substr(key, 1, 3) = 'in:' ORDER BY at DESC) AS nr
  FROM ${mergedEnds(placeKey(folder), `${String(at).padStart(15, "0")} ${repoId}`)}) WHERE NOT is_folder OR nr <= ${MOST_FOLDERS})`;
function placeOf(main: Run, folder: string | undefined): string | undefined {
  const known: unknown = folder && main.ends ? JSON.parse(main.ends)[placeKey(folder)] : undefined;
  return typeof known === "string" ? known.slice(16) : undefined;
}

/** Writes down an agent's end. A main session takes its subagents with it, also one whose claim arrives later. */
function writeEnd(db: Db, agent: Agent, at: number) {
  const everyRun = and(eq(agentRuns.workspaceId, agent.workspaceId), eq(agentRuns.agentSessionId, agent.agentSessionId));
  const remember = db
    .update(agentRuns)
    .set({ ends: endsWith(agent.agentId, at) })
    .where(runOf(agent, ""));
  return [remember, markEnded(db, agent.agentId ? runOf(agent, agent.agentId) : everyRun, at)] as const;
}

/**
 * What arrived before a subagent's claim, and so was kept on the main run: its checks since then, an end, and whether
 * that was in the middle of a turn.
 */
function takeFromMain(db: Db, run: Run, main: Run) {
  const offset = (runId: string) => sql`(SELECT clock_offset FROM agent_runs WHERE id = ${runId})`;
  const firstClaim = sql`(SELECT json_extract(claims, '$[0].at') FROM agent_runs WHERE id = ${run.id})`;
  return [
    db
      .update(runChecks)
      .set({ runId: run.id, ranAt: sql`${runChecks.ranAt} - ${offset(main.id)} + ${offset(run.id)}` })
      .where(
        and(
          eq(runChecks.runId, main.id),
          eq(runChecks.agentId, run.agentId),
          sql`${runChecks.ranAt} - ${offset(main.id)} >= ${firstClaim}`,
        ),
      ),
    markEnded(
      db,
      eq(agentRuns.id, run.id),
      sql`(SELECT coalesce(max(ended.value), 0) FROM agent_runs main, json_each(main.ends) ended
        WHERE main.id = ${main.id} AND ended.key IN ('', ${run.agentId}))`,
    ),
    db
      .update(agentRuns)
      .set({
        state: sql`json_patch(${agentRuns.state}, json_object('open', coalesce(
          (SELECT json_extract(main.state, '$.open') FROM agent_runs main WHERE main.id = ${main.id}), json_extract(${agentRuns.state}, '$.open'))))`,
      })
      .where(eq(agentRuns.id, run.id)),
  ] as const;
}

/** Every claim of the agent session. Read after the writes, so whichever of two reports comes last sees both. */
const readClaims = (db: Db, agent: Agent) =>
  db
    .select({
      session: sessions,
      runId: sql<string>`run.id`.as("claim_run"), // not "run_id": a batch reads columns by name, and the session has one
      at: sql<number>`json_extract(claim.value, '$.at')`.as("claimed_at"),
      current: sql<number>`run.session_id = ${sessions.id}`.as("is_current"),
      // The run has ended since making it.
      ended: sql<number>`coalesce(run.ended_at >= json_extract(claim.value, '$.at'), 0)`.as("has_ended"),
      stopped: sql<string | null>`run.stopped`.as("run_stopped"),
    })
    .from(sessions)
    .innerJoin(sql`agent_runs run`, sql`run.workspace_id = ${agent.workspaceId} AND run.agent_session_id = ${agent.agentSessionId}`)
    .innerJoin(sql`json_each(run.claims) claim`, sql`json_extract(claim.value, '$.session') = ${sessions.id}`)
    .orderBy(sql`claimed_at`);
type ClaimRow = Awaited<ReturnType<typeof readClaims>>[number];

/**
 * Ends the claims that are open but over: the run has claimed another task since, or has ended. `hasNews` says which
 * others have something new to add to an automatic handoff.
 */
const recoverAll = (db: Db, claims: ClaimRow[], hasNews: (claim: ClaimRow) => boolean = () => false) =>
  Promise.all(
    claims.map((claim) => {
      const { session, runId, current, ended } = claim;
      const over = session.status === "active" && (!current || ended);
      const news = hasNews(claim);
      return (over || news) && recoverClaim(db, session, current ? "ended" : "moved", runId, news);
    }),
  );

/** Ends a run, and the claims it still holds with an automatic handoff each. `at` is on the computer's clock. */
export async function endRun(db: Db, run: Run, at = now() - (run.clockOffset ?? 0)): Promise<void> {
  const [, , claims] = await db.batch([...writeEnd(db, run, Math.max(at, run.stateAt ?? 0)), readClaims(db, run)]);
  await recoverAll(db, claims);
}

const CLOSED = ["built", "released", "dropped"];

/**
 * Claims a resumed session's task again if it is open and free, or says who has it. The claim is dated from the start,
 * so that an end counts by its time: one from before leaves the claim alone, and a later one prevents or ends it. A task
 * without a repo stays without one: nobody has said that it belongs where the session goes on.
 */
export async function resumeRun(db: Db, run: Run): Promise<{ held?: string }> {
  const { workItemId, sessionId } = run;
  if (!workItemId || !sessionId) return {};
  const look = async () => {
    const [[item], [previous], [holder], [current]] = await db.batch([
      db.select().from(workItems).where(eq(workItems.id, workItemId)),
      db.select().from(sessions).where(eq(sessions.id, sessionId)),
      db
        .select()
        .from(sessions)
        .where(and(eq(sessions.workspaceId, run.workspaceId), eq(sessions.status, "active"), eq(sessions.workItemId, workItemId))),
      db.select({ sessionId: agentRuns.sessionId, state: agentRuns.state }).from(agentRuns).where(eq(agentRuns.id, run.id)),
    ]);
    if (!item || !holder || holder.id === current?.sessionId) return { item, previous, holder, held: {}, state: current?.state };
    // Both the agent and the person read this.
    const held = `This session's task was "${shortTitle(item.title)}" (${item.id}). ${person(holder.actorName, holder.machine || "another computer")} has it now, so this session shouldn't go on with it unless the person says so.`;
    return { item, previous, holder, held: { held }, state: current?.state };
  };
  const { item, previous, holder, held, state } = await look();
  if (!item || !previous || CLOSED.includes(item.status)) return {};
  if (holder) return held;
  const at = run.resumedAt!;
  // Still true when the claim is written: the run hasn't ended, and has claimed nothing since.
  const running = sql`EXISTS (SELECT 1 FROM agent_runs WHERE id = ${run.id} AND stopped IS NOT 'ended'
    AND NOT EXISTS (SELECT 1 FROM json_each(agent_runs.claims) WHERE ${claimAt} >= ${at}))`;
  const was = await fingerprint(state);
  const machine = run.machine || previous.machine;
  const claimed = await openSession(
    db,
    item,
    { actorType: "agent", actorName: previous.actorName, machine, accountHint: previous.accountHint },
    { kind: "resume", body: `Resumed on ${machine || "unknown machine"}` },
    // Nobody has answered yet what it was blocked on.
    item.status === "blocked" ? "blocked" : "active",
    (session, started) => {
      const claim: Claim = { work: item.id, session: session.id, at };
      // After a newer report, nobody can tell what the folder was like at the start.
      const dated = sql`CASE WHEN ${agentRuns.stateAt} > ${at} THEN ${JSON.stringify(claim)} ELSE ${JSON.stringify({ ...claim, was })} END`;
      return [
        db
          .update(agentRuns)
          .set({ workItemId: item.id, sessionId: session.id, claims: claimsWith(dated) })
          .where(and(eq(agentRuns.id, run.id), started)),
        claimedBy(db, session.id, run.id),
      ];
    },
    running,
  );
  return claimed ? {} : (await look()).held;
}

/** A run's newest details win. Decided inside the write, so that two reports arriving together can't undo each other. */
function newestWins(sentAt: number) {
  const latest = sql`coalesce(${agentRuns.stateAt}, 0) <= ${sentAt}`;
  const ifLatest = (column: SQLWrapper, value: unknown, otherwise: SQLWrapper = column) =>
    sql`CASE WHEN ${latest} THEN ${value} ELSE ${otherwise} END`;
  // A late report still fills in what no other has said.
  const known = (column: SQLWrapper, value: string | undefined) =>
    ifLatest(column, sql`coalesce(${value || null}, ${column})`, sql`coalesce(${column}, ${value || null})`);
  return { latest, ifLatest, known };
}

const smallestOffset = (offset: number) => sql`min(coalesce(${agentRuns.clockOffset}, ${offset}), ${offset})`;

/** "status_check_at" moves with the checks. */
const movedCheck = (offset: number) => sql`CASE WHEN ${agentRuns.clockOffset} > ${offset}
  THEN ${agentRuns.statusCheckAt} - ${agentRuns.clockOffset} + ${offset} ELSE ${agentRuns.statusCheckAt} END`;

/**
 * Every check of a run is moved onto our clock by the same amount, so they keep the computer's own order however late a
 * report arrives. When that amount gets smaller, the stored checks move with it. Runs before the run's own update.
 */
function moveChecks(db: Db, runId: string | SQL, offset: number) {
  const runOffset = sql`(SELECT ${agentRuns.clockOffset} FROM ${agentRuns} WHERE ${agentRuns.id} = ${runId})`;
  return db
    .update(runChecks)
    .set({ ranAt: sql`${runChecks.ranAt} - ${runOffset} + ${offset}` })
    .where(and(sql`${runChecks.runId} = ${runId}`, sql`${runOffset} > ${offset}`));
}

/**
 * Saves that a session started, and unless it only went on after a compaction, claims its task again. Also returns the
 * workspace's repos, read on the way.
 */
export async function startRun(
  db: Db,
  workspaceId: string,
  start: Start,
  token: { id: string; machine: string | null },
): Promise<{ run: Run; repos: RepoRow[]; notice?: string }> {
  const received = now();
  const { sentAt, machine, folder } = start;
  const offset = received - sentAt;
  const { ifLatest, known } = newestWins(sentAt);
  const main = runOf({ workspaceId, agentSessionId: start.session, agentId: "" }, "");
  const goesOn = start.source === "compact";
  const [repos, , , [run]] = await db.batch([
    reposByAge(db, workspaceId),
    moveChecks(db, sql`(SELECT ${agentRuns.id} FROM ${agentRuns} WHERE ${main})`, offset),
    db
      .insert(agentRuns)
      .values({
        id: id("run"),
        workspaceId,
        agent: start.agent,
        agentSessionId: start.session,
        clockOffset: offset,
        scriptVersion: start.v,
        startedAt: received,
        lastSeenAt: received,
      })
      .onConflictDoNothing(),
    db
      .update(agentRuns)
      .set({
        lastSeenAt: received,
        machine: known(agentRuns.machine, machine),
        folderHash: known(agentRuns.folderHash, folder),
        scriptVersion: ifLatest(agentRuns.scriptVersion, start.v),
        clockOffset: smallestOffset(offset),
        statusCheckAt: movedCheck(offset),
        ...(!goesOn && {
          // An end counts by its own time. Reports since then only show that the session goes on.
          stopped: sql`CASE WHEN ${agentRuns.stopped} IS NOT 'ended' THEN ${ifLatest(agentRuns.stopped, null)}
            WHEN ${agentRuns.endedAt} >= ${sentAt} THEN 'ended' END`,
          resumedAt: sql`max(coalesce(${agentRuns.resumedAt}, 0), ${sentAt})`,
          stateAt: sql`max(coalesce(${agentRuns.stateAt}, 0), ${sentAt})`,
        }),
      })
      .where(main)
      .returning(),
    // As open_project does: later calls don't always name the computer.
    ...(machine && machine !== token.machine ? [db.update(apiTokens).set({ machine }).where(eq(apiTokens.id, token.id))] : []),
  ]);
  // It can have ended again before its start got here.
  if (goesOn || run.stopped === "ended") return { run, repos };
  return { run, repos, notice: (await resumeRun(db, run)).held };
}

export const FORGET_AFTER = 30 * 24 * 60 * 60 * 1000;
const MOST_FORGOTTEN = 50; // A start makes one run, so it always clears more than it adds.

/**
 * What a start writes besides its run: the run's repo, its folder's, and the end of old runs that never had a task, of
 * any workspace, so that those of one that no longer uses the plugin go too.
 */
export function startWrites(db: Db, run: Run, start: Start, repos: RepoRow[], repoId: string | undefined) {
  const place = withAddress(repos, start.repo)?.id ?? "";
  const old = and(
    isNull(agentRuns.workItemId),
    isNull(agentRuns.claims),
    lt(agentRuns.lastSeenAt, now() - FORGET_AFTER),
    // A subagent with a task still needs its main run.
    sql`NOT EXISTS (SELECT 1 FROM agent_runs other WHERE other.workspace_id = ${agentRuns.workspaceId}
      AND other.agent_session_id = ${agentRuns.agentSessionId} AND other.work_item_id IS NOT NULL)`,
  );
  const oldest = db.select({ id: agentRuns.id }).from(agentRuns).where(old).orderBy(agentRuns.lastSeenAt, agentRuns.id).limit(MOST_FORGOTTEN);
  return [
    db
      .update(agentRuns)
      .set({
        repoId: sql`coalesce(${agentRuns.repoId}, ${repoId ?? null})`,
        ...(start.folder && { ends: withPlace(start.folder, place, start.sentAt) }),
      })
      .where(eq(agentRuns.id, run.id)),
    db.delete(runChecks).where(inArray(runChecks.runId, oldest)),
    db.delete(agentRuns).where(inArray(agentRuns.id, oldest)),
  ] as const;
}

/** A claim is answered with its repo, which the plugin remembers for a folder without a remote. */
export async function reportRun(db: Db, workspaceId: string, report: Report): Promise<{ ok: true; notice?: string; project?: string }> {
  const received = now();
  const { runs, run, main, claim, repoRows } = await findRun(db, workspaceId, report, received);
  const agentId = report.agentId || "";
  // A subagent without a run of its own counts for the main one, but it can't say how that one stopped.
  const borrowed = run.agentId !== agentId;
  const { sentAt } = report;
  const claimed: Claim | undefined = claim && { work: claim.workItemId!, session: claim.id, at: sentAt };
  const ended = report.stopped === "ended";
  // A helper in another folder, such as its own worktree, says nothing about the folder this run works in.
  const elsewhere = borrowed && (report.folder || null) !== run.folderHash;
  const state = elsewhere ? undefined : report.state;
  const vouchesFor = report.before && ((await ticketId(db, workspaceId, report.before)) ?? report.before);
  // Our clock minus the computer's. A delayed report makes it too big, so the smallest one seen is the closest.
  const offset = received - sentAt;
  // Git didn't answer in time, so only the content id says anything.
  const partial = state?.branch === "" && state.commit === null;
  // The stored state carries the times it was read: "at" for its facts and "idAt" for its content id, which a partial
  // state renews alone. A later report without a state doesn't shut out an earlier one.
  const previous: (State & { at: number; idAt: number }) | null = run.state ? JSON.parse(run.state) : null;

  // claim_work doesn't know which repo the session is in, so a ticket without one gets it here.
  const fills = claim?.status === "active" && claim.repoId === null;
  const asks = !(run.repoId || elsewhere || claim?.repoId);
  const noted = placeOf(main, report.folder);
  const here = state?.repo ? pickRepo(repoRows, { repoUrl: state.repo }) : null;
  // One made by hand with only the same name can be another repo. The run may be of it, but a ticket doesn't get it.
  const own = state?.repo ? (withAddress(repoRows, state.repo) ?? null) : null;
  const place = state && (state.repo || !partial) ? (own?.id ?? "") : undefined;
  // Also when it is the same as before: its newer time keeps out an older report that is still to come.
  const newEnds = report.folder && place !== undefined ? withPlace(report.folder, place, sentAt) : undefined;
  // Only the address of the claim's own folder counts, from before if git was too slow this time: an agent can't correct
  // a wrong repo. Without an address the plugin sends the repo that the folder used last, which can be that of any
  // ticket claimed there, so that one only says which repo the run is of.
  const gives = place === undefined ? (repoRows.find((row) => row.id === noted) ?? null) : own;
  const used = state?.repo ? here : pickRepo(repoRows, { repo: report.project });
  const repo = claim?.repoId && !run.repoId && !elsewhere ? { id: claim.repoId } : asks ? (used ?? (fills ? gives : null)) : null;

  // Before the state is stored: if this fails, the next report finds the commits still new.
  const newest = state && !partial && (previous?.at ?? 0) <= sentAt ? state : null;
  // A claim that arrives late also takes the commits stored since it was made.
  const facts = newest ?? (claimed && previous);
  const claims = claimsOf(run);
  if (claimed && !claims.some((known) => known.session === claimed.session)) claims.push(claimed);
  const holds = claims.sort((a, b) => a.at - b.at).at(-1);
  if (holds && facts) {
    const seen: Record<string, number> = JSON.parse(run.commitsSeen ?? "{}");
    const before = new Map((previous?.commits ?? []).flatMap(({ id, made }) => (made ? [[id, made.branch] as const] : [])));
    const isKnown = ({ id }: SeenCommit) => !claimed && before.has(id);
    const others = runs.filter((other) => other.id !== run.id).map((other): typeof seen => JSON.parse(other.commitsSeen ?? "{}"));
    // Only what this run was the first to see, after the claim, can be this task's.
    const mine = facts.commits.filter(({ id, made }) => {
      const at = seen[id] ?? sentAt;
      return made && at > holds.at && others.every((other) => sawFirst(run.agentId, at, other[id]));
    });
    const moved = facts.commits.filter(({ id, made }) => made && before.has(id) && before.get(id) !== made.branch);
    const [[session], [found]] =
      moved.length || !mine.every(isKnown)
        ? await db.batch([
            db
              .select()
              .from(sessions)
              .where(and(eq(sessions.id, holds.session), eq(sessions.workspaceId, workspaceId), eq(sessions.status, "active"))),
            // The run itself doesn't have this report's folder and claim yet.
            db
              .select({
                stints: stintsOf(
                  sql`(${holds.work})`,
                  sql`coalesce(agent_runs.folder_hash, ${report.folder ?? null})`,
                  sql`coalesce(agent_runs.machine, ${report.machine ?? null})`,
                ),
              })
              .from(agentRuns)
              .where(eq(agentRuns.id, run.id)),
          ])
        : [[], []];
    const earliest = Math.min(run.clockOffset ?? offset, offset);
    const own = found ? mine.filter(({ made }) => isOwn(made, holds, earliest, JSON.parse(found.stints))) : [];
    const fresh = own.filter((commit) => !isKnown(commit)).reverse();
    if (session) await moveCommits(db, session.id, moved);
    else if (fresh.length) await nameCommits(db, holds.session, own, facts, earliest);
    if (session && fresh.length) {
      await addCommits(
        db,
        workspaceId,
        { ...session, workItemId: holds.work },
        fresh.map((commit) => ({
          commit: commit.id,
          subject: commit.subject,
          branch: commit.made!.branch || "detached HEAD",
          files: facts.files,
          machine: report.machine || run.machine,
          madeAt: commit.made!.at,
        })),
        { ...seen, ...Object.fromEntries([...(previous?.commits ?? []), ...facts.commits].flatMap(({ id, made }) => (made ? [[id, made.at]] : []))) },
      );
    }
  }

  const { latest, ifLatest, known } = newestWins(sentAt);
  const factsAt = sql`coalesce(json_extract(${agentRuns.state}, '$.at'), 0)`;
  const idAt = sql`coalesce(json_extract(${agentRuns.state}, '$.idAt'), 0)`;
  const asSent = state && JSON.stringify({ ...state, at: partial ? 0 : sentAt, idAt: sentAt });
  const stored = sql`json_patch(${asSent}, json_object('open', json_extract(${agentRuns.state}, '$.open')))`;
  const newState =
    state &&
    (partial
      ? sql`CASE WHEN ${agentRuns.state} IS NULL THEN ${asSent} WHEN ${idAt} <= ${sentAt}
          THEN json_set(${agentRuns.state}, '$.contentId', ${state.contentId}, '$.idAt', ${sentAt}) ELSE ${agentRuns.state} END`
      : sql`CASE WHEN ${factsAt} > ${sentAt} THEN ${agentRuns.state} WHEN ${idAt} > ${sentAt}
          THEN json_set(${stored}, '$.contentId', json_extract(${agentRuns.state}, '$.contentId'), '$.idAt', ${idAt})
          ELSE ${stored} END`);
  // When each commit was first seen, kept through branch switches, so that an old one never looks new.
  const sawCommits =
    state &&
    sql`(SELECT json_group_object(key, at) FROM (
      SELECT key, min(value) AS at FROM (
        SELECT key, value FROM json_each(${agentRuns.commitsSeen})
        UNION ALL SELECT key, value FROM json_each(${JSON.stringify(Object.fromEntries(state.commits.map((commit) => [commit.id, sentAt])))}))
      GROUP BY key))`;
  // "status_check_at" is when the stored state was read for a status change. A "before" that brought no state clears it,
  // so that an earlier one can't stand in. It does so even when a newer report without a "before" got here first.
  const readAt = state ? sql`${sentAt} + ${smallestOffset(offset)}` : null;
  const update = db
    .update(agentRuns)
    .set({
      lastSeenAt: received,
      ...(repo && { repoId: repo.id }),
      ...(newEnds && run.id === main.id && { ends: newEnds }),
      ...(newState && { state: newState }),
      ...(state && !partial && { commitsSeen: sawCommits }),
      ...(claimed && { claims: claimsWith(JSON.stringify(claimed)) }),
      ...(!borrowed && {
        machine: known(agentRuns.machine, report.machine),
        folderHash: known(agentRuns.folderHash, report.folder),
        scriptVersion: ifLatest(agentRuns.scriptVersion, report.v),
      }),
      // A helper's ignored "stopped" mustn't count as news either, or it would hide the main run's own.
      ...(!(borrowed && report.stopped) && {
        stateAt: sql`max(coalesce(${agentRuns.stateAt}, 0), ${sentAt})`,
        // An end is written by writeEnd, and only a new session start undoes it.
        ...(!ended && {
          stopped: sql`CASE WHEN ${agentRuns.stopped} = 'ended' OR NOT ${latest} THEN ${agentRuns.stopped} ELSE ${report.stopped ?? null} END`,
        }),
      }),
      clockOffset: smallestOffset(offset),
      statusCheckAt: vouchesFor
        ? sql`CASE WHEN ${state ? latest : sql`1`} AND ${idAt} <= ${sentAt} AND ${agentRuns.workItemId} = ${vouchesFor}
            THEN ${readAt} ELSE ${movedCheck(offset)} END`
        : movedCheck(offset),
    })
    .where(eq(agentRuns.id, run.id));

  // A subagent's checks count for its own run from its first claim on, and before that for the main one.
  const homeAt = (ranAt: number) =>
    agentId
      ? sql`coalesce((SELECT own.id FROM agent_runs own WHERE own.workspace_id = ${workspaceId} AND own.agent_session_id = ${report.session}
          AND own.agent_id = ${agentId} AND json_extract(own.claims, '$[0].at') <= ${ranAt}), ${main.id})`
      : sql`${main.id}`;
  // A check can't have run after its report was made.
  const ranAts = (report.checks ?? []).map((check) => Math.min(check.ranAt, sentAt));
  // One insert each, because D1 allows 100 bound values in a query.
  const inserts = (report.checks ?? []).map((check, i) => {
    const ranAt = ranAts[i];
    const home = homeAt(ranAt);
    return db
      .insert(runChecks)
      .values({
        ...check,
        id: id("chk"),
        runId: home,
        agentId,
        workspaceId,
        workItemId: taskAt(home, sql`${ranAt}`),
        ranAt: sql`${ranAt} + (SELECT home.clock_offset FROM agent_runs home WHERE home.id = ${home})`,
      })
      .onConflictDoNothing()
      .returning({ runId: runChecks.runId });
  });
  // The helper's folder may hold work of this claim, and so may a last turn nobody heard about.
  const isOpenEnd = Boolean(ended && !borrowed && report.open);
  const unsure = elsewhere || isOpenEnd;
  const wasSure = claims.filter((known) => known.at <= sentAt).at(-1)?.was;
  // The claim can be older than checks that got here first.
  const link = claimed && [
    followNewest(db, run.id),
    claimedBy(db, claimed.session, run.id),
    ...(agentId ? takeFromMain(db, run, main) : []),
    db
      .update(runChecks)
      .set({ workItemId: taskAt(run.id, sql`(${runChecks.ranAt} - agent_runs.clock_offset)`) })
      .where(eq(runChecks.runId, run.id)),
  ];
  // Not for a claim that is over, or whose ticket has had a repo since it was made: a person can have removed that one.
  const isOpen = sql`EXISTS (SELECT 1 FROM sessions WHERE id = ${claim?.id ?? ""} AND status = 'active' AND project_id IS NULL)`;
  const filled =
    claim && fills && gives ? fillRepo(db, { id: claim.workItemId!, workspaceId }, gives, { name: claim.actorName }, isOpen) : [];
  const placed = newEnds && run.id !== main.id ? [db.update(agentRuns).set({ ends: newEnds }).where(eq(agentRuns.id, main.id))] : [];
  const before = [moveChecks(db, run.id, offset), update, ...placed, ...filled, ...(link ?? []), ...(unsure ? [cannotTell(db, run.id, sentAt)] : []), ...(isOpenEnd ? [endedOpen(db, run, sentAt)] : [])] as const;
  const results: unknown[] = await db.batch([
    ...before,
    ...inserts,
    ...(ended ? writeEnd(db, { workspaceId, agentSessionId: report.session, agentId }, sentAt) : []),
    // Read after the writes, which can have given the claim its repo.
    db.select({ slug: repos.slug }).from(repos).where(eq(repos.id, sql`(SELECT project_id FROM sessions WHERE id = ${claim?.id ?? ""})`)),
    readClaims(db, run),
  ]);
  const claimRows = results.at(-1) as ClaimRow[];
  const [of] = results.at(-2) as Array<{ slug: string }>;
  // The claims whose checks these are. Only a check that wasn't stored yet is news.
  const checked = (results.slice(before.length, before.length + inserts.length) as Array<Array<{ runId: string }>>).flatMap(([stored], i) => {
    const claims = claimRows.filter((row) => row.runId === stored?.runId);
    return claims.filter((row) => row.at <= ranAts[i]).at(-1) ?? claims[0] ?? [];
  });
  // The last turn's report can arrive after the end, or after the next claim. Then the automatic handoff gets its facts
  // too, or this writes it if the end hasn't yet. A repeated or older state is no news: it would only move the times.
  const newer = (Boolean(state) && sentAt > ((partial ? previous?.idAt : previous?.at) ?? 0)) || Boolean(unsure && wasSure);
  await recoverAll(db, claimRows, (row) =>
    row.current ? Boolean(row.ended) && row.stopped === "ended" && ((newer && row.runId === run.id) || checked.includes(row)) : checked.includes(row),
  );
  return { ok: true, ...(of && { project: of.slug }) };
}
