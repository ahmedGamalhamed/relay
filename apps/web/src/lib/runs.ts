// Stores what the Claude Code plugin reports as an agent works: the folder's git state and the results of checks.
// Reports come from background processes, so they can be late, repeated or out of order. Nothing in one is trusted.
import { and, eq, inArray, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../db";
import { agentRuns, runChecks, sessions, workItems } from "../db/schema";
import { claimsOf, type Claim, type Run } from "./facts";
import { canonicalRepoUrl } from "./github-url";
import { addCommits, openSession, recoverClaim } from "./handoff";
import { id, now } from "./ids";
import { matchProject } from "./projects";
import type { CheckRow } from "./proof";

/** A folder's git facts, as packages/agent-plugin/src/git.mjs reads them, without the folder's path. */
export type State = {
  repo: string | null; branch: string; commit: string | null; commits: Array<{ id: string; subject: string }>;
  files: string[]; uncommitted: string[]; unpushed: number | null; contentId: string | null;
};
export type Report = {
  v: string; agent: string; session: string; agentId?: string; machine?: string; folder?: string; project?: string;
  sentAt: number; state?: State; checks?: Array<CheckRow & { toolUseId: string }>;
  claimed?: { work: string; session: string };
  before?: string;
  stopped?: "limit" | "error" | "ended";
};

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
      return { id: commitId(commit.id, "commits"), subject: text(commit.subject, 200, "commits") };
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
    why: nullable(check.why, (v) => oneOf(v, ["piped", "hidden", "background", "changed"], "why")),
    contentId: contentId(check.contentId),
    listed: nullable(check.listed, () => exact("listed")),
    ranAt: number(check.ranAt, "ranAt"),
  };
  // Cut short, two commands can look the same, so such a pass doesn't count.
  return cut && row.result === "passed" ? { ...row, result: "unknown" } : row;
}

/** Reads a report's body. Fields it doesn't know are ignored, because the plugin can be newer than the server. */
export function parseReport(body: string): Report {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    invalid("not JSON");
  }
  const report = object(json, "not an object");
  return {
    v: filled(report.v, 50, "v"),
    agent: filled(report.agent, 100, "agent"),
    session: filled(report.session, 200, "session"),
    agentId: optional(report.agentId, (v) => text(v, 200, "agentId")),
    machine: optional(report.machine, (v) => text(v, 100, "machine")),
    folder: optional(report.folder, (v) => text(v, 128, "folder")),
    project: optional(report.project, (v) => text(v, 100, "project")),
    sentAt: number(report.sentAt, "sentAt"),
    state: optional(report.state, parseState),
    checks: optional(report.checks, (v) => array(v, "checks").map(parseCheck)),
    claimed: optional(report.claimed, (v) => {
      const claimed = object(v, "claimed");
      return { work: filled(claimed.work, 100, "claimed"), session: filled(claimed.session, 200, "claimed") };
    }),
    before: optional(report.before, (v) => text(v, 100, "before")),
    stopped: optional(report.stopped, (v) => oneOf(v, ["limit", "error", "ended"], "stopped")),
  };
}

/**
 * The subagent's own run if it has one, or else the session's main run. A main run is made on its first report, and a
 * subagent's own with its first claim. `claim` is the reported claim's session, if it is a real one.
 */
async function findRun(db: Db, workspaceId: string, report: Report) {
  const agentId = report.agentId || "";
  const find = async () => {
    const [rows, [claim]] = await db.batch([
      db
        .select()
        .from(agentRuns)
        .where(
          and(
            eq(agentRuns.workspaceId, workspaceId),
            eq(agentRuns.agentSessionId, report.session),
            inArray(agentRuns.agentId, [agentId, ""]),
          ),
        ),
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
    ]);
    const main = rows.find((row) => row.agentId === "");
    const run = rows.find((row) => row.agentId === agentId) ?? (claim ? undefined : main);
    return { run, main, claim: claim as typeof claim | undefined };
  };
  const found = await find();
  if (found.run) return { run: found.run, claim: found.claim };
  // Another report of the same new session can get there first.
  await db
    .insert(agentRuns)
    .values({
      id: id("run"),
      workspaceId,
      agent: report.agent,
      agentSessionId: report.session,
      agentId: found.claim ? agentId : "",
      // The commits the main session made before this aren't the subagent's.
      commitsSeen: found.main?.commitsSeen,
      scriptVersion: report.v,
      startedAt: now(),
      lastSeenAt: now(),
    })
    .onConflictDoNothing();
  const made = await find();
  return { run: made.run!, claim: made.claim };
}

const claimAt = sql`json_extract(value, '$.at')`;

/** The run's claims with one more, once each and by time. Worked out in the write, so that two can't lose one. */
const claimsWith = (claim: Claim) => sql`(
  SELECT json_group_array(json_object('work', work, 'session', session, 'at', at)) FROM (
    SELECT json_extract(value, '$.work') AS work, json_extract(value, '$.session') AS session, min(${claimAt}) AS at
    FROM (SELECT value FROM json_each(${agentRuns.claims}) UNION ALL SELECT ${JSON.stringify(claim)})
    GROUP BY session ORDER BY at))`;

/** Points the run at the newest of its claims. */
function followNewest(db: Db, runId: string) {
  const newest = (field: SQL) => sql`(SELECT json_extract(value, ${field}) FROM json_each(${agentRuns.claims}) ORDER BY ${claimAt} DESC LIMIT 1)`;
  return db
    .update(agentRuns)
    .set({ workItemId: newest(sql`'$.work'`), sessionId: newest(sql`'$.session'`) })
    .where(eq(agentRuns.id, runId));
}

/** The task the run held at a time on the computer's clock. What came before the first claim goes with that one. */
const taskAt = (runId: string, at: SQL) => sql`(
  SELECT json_extract(value, '$.work') FROM agent_runs, json_each(agent_runs.claims) WHERE agent_runs.id = ${runId}
  ORDER BY ${claimAt} <= ${at} DESC, abs(${claimAt} - ${at}) LIMIT 1)`;

/** Marks a run as ended, and with a main session its subagents' runs too. */
function markEnded(db: Db, run: Run, at: number) {
  return db
    .update(agentRuns)
    .set({ stopped: "ended", endedAt: sql`max(coalesce(${agentRuns.endedAt}, 0), ${at})` })
    .where(
      and(
        eq(agentRuns.workspaceId, run.workspaceId),
        eq(agentRuns.agentSessionId, run.agentSessionId),
        run.agentId ? eq(agentRuns.id, run.id) : undefined,
        // An end older than the newest claim is from before the session was resumed.
        sql`NOT EXISTS (SELECT 1 FROM json_each(${agentRuns.claims}) WHERE ${claimAt} > ${at})`,
      ),
    );
}

/**
 * The claims of this agent session that are open but over: the run has claimed another task since, or it or its main
 * session has ended. Read after the writes, so whichever of two reports comes last finds them.
 */
function openButOver(db: Db, run: Run) {
  return db
    .select({ session: sessions, runId: sql<string>`run.id`.as("run_id"), current: sql<string>`run.session_id`.as("current_claim") })
    .from(sessions)
    .innerJoin(sql`agent_runs run`, sql`run.workspace_id = ${run.workspaceId} AND run.agent_session_id = ${run.agentSessionId}`)
    .innerJoin(sql`json_each(run.claims) claim`, sql`json_extract(claim.value, '$.session') = ${sessions.id}`)
    .where(
      and(
        eq(sessions.status, "active"),
        sql`(run.session_id <> ${sessions.id} OR EXISTS (SELECT 1 FROM agent_runs ended
          WHERE ended.workspace_id = run.workspace_id AND ended.agent_session_id = run.agent_session_id
            AND ended.agent_id IN ('', run.agent_id) AND ended.ended_at >= json_extract(claim.value, '$.at')))`,
      ),
    );
}

/** The run's own claim, if the run has ended since making it. */
function endedClaim(db: Db, runId: string) {
  return db
    .select()
    .from(sessions)
    .where(
      sql`${sessions.id} = (SELECT run.session_id FROM agent_runs run, json_each(run.claims) claim
        WHERE run.id = ${runId} AND run.stopped = 'ended' AND json_extract(claim.value, '$.session') = run.session_id
          AND json_extract(claim.value, '$.at') <= run.ended_at)`,
    );
}

const recoverAll = (db: Db, over: Awaited<ReturnType<typeof openButOver>>, news = false) =>
  Promise.all(
    over.map(({ session, runId, current }) => {
      const left = session.id === current ? "ended" : "moved";
      return recoverClaim(db, session, left, runId, news && left === "ended");
    }),
  );

/** Ends a run, and the claims it still holds with an automatic handoff each. `at` is on the computer's clock. */
export async function endRun(db: Db, run: Run, at = now() - (run.clockOffset ?? 0)): Promise<void> {
  const [, over] = await db.batch([markEnded(db, run, Math.max(at, run.stateAt ?? 0)), openButOver(db, run)]);
  await recoverAll(db, over);
}

const CLOSED = ["built", "released", "dropped"];

/** Claims a resumed session's task again if it is open and free, or says who has it. */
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
      db.select({ sessionId: agentRuns.sessionId }).from(agentRuns).where(eq(agentRuns.id, run.id)),
    ]);
    const theirs = holder && holder.id !== current?.sessionId;
    const held = theirs ? { held: `${holder.actorName} on ${holder.machine || "another computer"} now has "${item?.title}".` } : {};
    return { item, previous, holder, held };
  };
  const { item, previous, holder, held } = await look();
  if (!item || !previous || CLOSED.includes(item.status)) return {};
  if (holder) return held;
  // Later than every report so far, so that a late one from before can't end this claim.
  const at = Math.max(now() - (run.clockOffset ?? 0), (run.stateAt ?? 0) + 1);
  const machine = run.machine || previous.machine;
  const claimed = await openSession(
    db,
    item,
    { actorType: "agent", actorName: previous.actorName, machine, accountHint: previous.accountHint },
    { kind: "resume", body: `Resumed on ${machine || "unknown machine"}` },
    // Nobody has answered yet what it was blocked on.
    item.status === "blocked" ? "blocked" : "active",
    (session, started) => [
      db
        .update(agentRuns)
        .set({ sessionId: session.id, claims: claimsWith({ work: item.id, session: session.id, at }) })
        .where(and(eq(agentRuns.id, run.id), started)),
    ],
  );
  return claimed ? {} : (await look()).held;
}

export async function reportRun(db: Db, workspaceId: string, report: Report): Promise<{ ok: true; notice?: string }> {
  const received = now();
  const { run, claim } = await findRun(db, workspaceId, report);
  // A subagent without a run of its own counts for the main one, but it can't say how that one stopped.
  const borrowed = run.agentId !== (report.agentId || "");
  const { sentAt } = report;
  const claimed: Claim | undefined = claim && { work: claim.workItemId!, session: claim.id, at: sentAt };
  const ended = report.stopped === "ended" && !borrowed;
  // A helper in another folder, such as its own worktree, says nothing about the folder this run works in.
  const elsewhere = borrowed && (report.folder || null) !== run.folderHash;
  const state = elsewhere ? undefined : report.state;
  // Our clock minus the computer's. A delayed report makes it too big, so the smallest one seen is the closest.
  const offset = received - sentAt;
  // Git didn't answer in time, so only the content id says anything.
  const partial = state?.branch === "" && state.commit === null;
  // The stored state carries the times it was read: "at" for its facts and "idAt" for its content id, which a partial
  // state renews alone. A later report without a state doesn't shut out an earlier one.
  const previous: (State & { at: number; idAt: number }) | null = run.state ? JSON.parse(run.state) : null;

  const project =
    run.projectId || elsewhere
      ? null
      : claim?.projectId
        ? { id: claim.projectId }
        : state?.repo || report.project
          ? await matchProject(db, workspaceId, { repoUrl: state?.repo ?? undefined, project: report.project })
          : null;

  // Before the state is stored: if this fails, the next report finds the commits still new.
  const newest = state && !partial && (previous?.at ?? 0) <= sentAt ? state : null;
  // A claim that arrives late also takes the commits stored since it was made.
  const facts = newest ?? (claimed && previous);
  const claims = claimsOf(run);
  if (claimed && !claims.some((known) => known.session === claimed.session)) claims.push(claimed);
  const holds = claims.sort((a, b) => a.at - b.at).at(-1);
  if (holds && facts) {
    const seen: Record<string, number> = JSON.parse(run.commitsSeen ?? "{}");
    const known = new Set(claimed ? [] : previous?.commits.map((commit) => commit.id));
    // Only what was first seen after the claim is this task's.
    const fresh = facts.commits.filter((commit) => !known.has(commit.id) && (seen[commit.id] ?? sentAt) > holds.at).reverse();
    const session = fresh.length
      ? await db
          .select()
          .from(sessions)
          .where(and(eq(sessions.id, holds.session), eq(sessions.workspaceId, workspaceId), eq(sessions.status, "active")))
          .get()
      : undefined;
    if (session) {
      await addCommits(
        db,
        workspaceId,
        { ...session, workItemId: holds.work },
        fresh.map((commit) => ({
          commit: commit.id,
          subject: commit.subject,
          branch: facts.branch || "detached HEAD",
          files: facts.files,
          machine: report.machine || run.machine,
        })),
      );
    }
  }

  // Decided inside the write, so that two reports arriving together can't undo each other.
  const latest = sql`coalesce(${agentRuns.stateAt}, 0) <= ${sentAt}`;
  const ifLatest = (column: SQLWrapper, value: unknown, otherwise: SQLWrapper = column) =>
    sql`CASE WHEN ${latest} THEN ${value} ELSE ${otherwise} END`;
  // A late report still fills in what no other has said.
  const known = (column: SQLWrapper, value: string | undefined) =>
    ifLatest(column, sql`coalesce(${value || null}, ${column})`, sql`coalesce(${column}, ${value || null})`);
  const factsAt = sql`coalesce(json_extract(${agentRuns.state}, '$.at'), 0)`;
  const idAt = sql`coalesce(json_extract(${agentRuns.state}, '$.idAt'), 0)`;
  const stored = state && JSON.stringify({ ...state, at: partial ? 0 : sentAt, idAt: sentAt });
  const newState =
    state &&
    (partial
      ? sql`CASE WHEN ${agentRuns.state} IS NULL THEN ${stored} WHEN ${idAt} <= ${sentAt}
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
  // "status_check_at" is when the stored state was read for a status change. It moves with the checks, and a "before"
  // that brought no state clears it, so that an earlier one can't stand in. It does so even when a newer report without
  // a "before" got here first.
  const movedCheck = sql`CASE WHEN ${agentRuns.clockOffset} > ${offset}
    THEN ${agentRuns.statusCheckAt} - ${agentRuns.clockOffset} + ${offset} ELSE ${agentRuns.statusCheckAt} END`;
  const readAt = state ? sql`${sentAt} + min(coalesce(${agentRuns.clockOffset}, ${offset}), ${offset})` : null;
  const update = db
    .update(agentRuns)
    .set({
      lastSeenAt: received,
      ...(project && { projectId: project.id }),
      ...(newState && { state: newState }),
      ...(state && !partial && { commitsSeen: sawCommits }),
      ...(claimed && { claims: claimsWith(claimed) }),
      ...(!borrowed && {
        machine: known(agentRuns.machine, report.machine),
        folderHash: known(agentRuns.folderHash, report.folder),
        scriptVersion: ifLatest(agentRuns.scriptVersion, report.v),
      }),
      // A helper's ignored "stopped" mustn't count as news either, or it would hide the main run's own.
      ...(!(borrowed && report.stopped) && {
        stateAt: sql`max(coalesce(${agentRuns.stateAt}, 0), ${sentAt})`,
        // An end is written by markEnded, and only a new session start undoes it.
        ...(!ended && {
          stopped: sql`CASE WHEN ${agentRuns.stopped} = 'ended' OR NOT ${latest} THEN ${agentRuns.stopped} ELSE ${report.stopped ?? null} END`,
        }),
      }),
      clockOffset: sql`min(coalesce(${agentRuns.clockOffset}, ${offset}), ${offset})`,
      statusCheckAt: report.before
        ? sql`CASE WHEN ${state ? latest : sql`1`} AND ${idAt} <= ${sentAt} AND ${agentRuns.workItemId} = ${report.before}
            THEN ${readAt} ELSE ${movedCheck} END`
        : movedCheck,
    })
    .where(eq(agentRuns.id, run.id));

  // Every check of a run is moved onto our clock by the same amount, so they keep the computer's own order however
  // late a report arrives. When that amount gets smaller, the stored checks move with it. Runs before the update.
  const runOffset = sql`(SELECT ${agentRuns.clockOffset} FROM ${agentRuns} WHERE ${agentRuns.id} = ${run.id})`;
  const move = db
    .update(runChecks)
    .set({ ranAt: sql`${runChecks.ranAt} - ${runOffset} + ${offset}` })
    .where(and(eq(runChecks.runId, run.id), sql`${runOffset} > ${offset}`));

  // One insert each, because D1 allows 100 bound values in a query.
  const inserts = (report.checks ?? []).map((check) => {
    // A check can't have run after its report was made.
    const ranAt = Math.min(check.ranAt, sentAt);
    return db
      .insert(runChecks)
      .values({
        ...check,
        id: id("chk"),
        runId: run.id,
        workspaceId,
        workItemId: taskAt(run.id, sql`${ranAt}`),
        ranAt: sql`${ranAt} + ${runOffset}`,
      })
      .onConflictDoNothing()
      .returning({ id: runChecks.id });
  });
  // The claim can be older than checks that got here first.
  const link = claimed && [
    followNewest(db, run.id),
    db
      .update(runChecks)
      .set({ workItemId: taskAt(run.id, sql`(${runChecks.ranAt} - agent_runs.clock_offset)`) })
      .where(eq(runChecks.runId, run.id)),
  ];
  const before = [move, update, ...(link ?? [])] as const;
  const results: unknown[] = await db.batch([
    ...before,
    ...inserts,
    ...(ended ? [markEnded(db, run, sentAt)] : []),
    ...(claimed || ended ? [openButOver(db, run)] : []),
    endedClaim(db, run.id),
  ]);
  // The last turn's report can arrive after the end. Then the automatic handoff gets its facts too, or this writes it
  // if the end hasn't yet. Nothing else is news: a repeated or older report would only move the times.
  const newer = Boolean(state) && sentAt > ((partial ? previous?.idAt : previous?.at) ?? 0);
  const added = (results.slice(before.length, before.length + inserts.length) as unknown[][]).some((rows) => rows.length);
  const news = newer || added;
  const over = claimed || ended ? (results.at(-2) as Awaited<ReturnType<typeof openButOver>>) : [];
  await recoverAll(db, over, news);
  const [late] = results.at(-1) as Awaited<ReturnType<typeof endedClaim>>;
  if (late && news && !over.some(({ session }) => session.id === late.id)) await recoverClaim(db, late, "ended", run.id, true);
  return { ok: true };
}
