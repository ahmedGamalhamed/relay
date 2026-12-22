// Stores what the Claude Code plugin reports as an agent works: the folder's git state and the results of checks.
// Reports come from background processes, so they can be late, repeated or out of order. Nothing in one is trusted.
import { and, eq, inArray, sql, type SQLWrapper } from "drizzle-orm";
import type { Db } from "../db";
import { agentRuns, runChecks, sessions } from "../db/schema";
import { canonicalRepoUrl } from "./github-url";
import { addCommits } from "./handoff";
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

/** The subagent's own run if it has one, or else the session's main run, made on its first report. */
async function findRun(db: Db, workspaceId: string, report: Report) {
  const agentId = report.agentId || "";
  const find = async () => {
    const rows = await db
      .select()
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.workspaceId, workspaceId),
          eq(agentRuns.agentSessionId, report.session),
          inArray(agentRuns.agentId, [agentId, ""]),
        ),
      );
    return rows.find((row) => row.agentId === agentId) ?? rows.find((row) => row.agentId === "");
  };
  const found = await find();
  if (found) return found;
  // Another report of the same new session can get there first.
  await db
    .insert(agentRuns)
    .values({
      id: id("run"),
      workspaceId,
      agent: report.agent,
      agentSessionId: report.session,
      scriptVersion: report.v,
      startedAt: now(),
      lastSeenAt: now(),
    })
    .onConflictDoNothing();
  return (await find())!;
}

export async function reportRun(db: Db, workspaceId: string, report: Report): Promise<{ ok: true; notice?: string }> {
  const received = now();
  const run = await findRun(db, workspaceId, report);
  // A subagent without a run of its own counts for the main one, but it can't say how that one stopped.
  const borrowed = run.agentId !== (report.agentId || "");
  const { sentAt } = report;
  // A helper in another folder, such as its own worktree, says nothing about the folder this run works in.
  const elsewhere = borrowed && (report.folder || null) !== run.folderHash;
  const state = elsewhere ? undefined : report.state;
  // Our clock minus the computer's. A delayed report makes it too big, so the smallest one seen is the closest.
  const offset = received - sentAt;
  // Git didn't answer in time, so only the content id says anything.
  const partial = state?.branch === "" && state.commit === null;
  // The stored state carries the times it was read: "at" for its facts and "idAt" for its content id, which a partial
  // state renews alone. A later report without a state doesn't shut out an earlier one.
  const previous: (State & { at: number }) | null = run.state ? JSON.parse(run.state) : null;

  const project =
    !elsewhere && !run.projectId && (state?.repo || report.project)
      ? await matchProject(db, workspaceId, { repoUrl: state?.repo ?? undefined, project: report.project })
      : null;

  // Before the state is stored: if this fails, the next report finds the commits still new.
  if (run.sessionId && state && !partial && (previous?.at ?? 0) <= sentAt) {
    const known = new Set(previous?.commits.map((commit) => commit.id));
    const fresh = state.commits.filter((commit) => !known.has(commit.id)).reverse();
    const session = fresh.length
      ? await db
          .select()
          .from(sessions)
          .where(and(eq(sessions.id, run.sessionId), eq(sessions.workspaceId, workspaceId), eq(sessions.status, "active")))
          .get()
      : undefined;
    if (session?.workItemId) {
      await addCommits(
        db,
        workspaceId,
        { ...session, workItemId: session.workItemId },
        fresh.map((commit) => ({
          commit: commit.id,
          subject: commit.subject,
          branch: state.branch || "detached HEAD",
          files: state.files,
          machine: report.machine || null,
        })),
      );
    }
  }

  // Decided inside the write, so that two reports arriving together can't undo each other.
  const latest = sql`coalesce(${agentRuns.stateAt}, 0) <= ${sentAt}`;
  const ifLatest = (column: SQLWrapper, value: unknown) =>
    sql`CASE WHEN ${latest} THEN ${value} ELSE ${column} END`;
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
      ...(!borrowed && {
        machine: ifLatest(agentRuns.machine, sql`coalesce(${report.machine || null}, ${agentRuns.machine})`),
        folderHash: ifLatest(agentRuns.folderHash, sql`coalesce(${report.folder || null}, ${agentRuns.folderHash})`),
        scriptVersion: ifLatest(agentRuns.scriptVersion, report.v),
      }),
      // A helper's ignored "stopped" mustn't count as news either, or it would hide the main run's own.
      ...(!(borrowed && report.stopped) && {
        stateAt: sql`max(coalesce(${agentRuns.stateAt}, 0), ${sentAt})`,
        stopped: ifLatest(
          agentRuns.stopped,
          report.stopped ?? sql`CASE WHEN ${agentRuns.stopped} IN ('limit', 'error') THEN NULL ELSE ${agentRuns.stopped} END`,
        ),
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
  const inserts = (report.checks ?? []).map((check) =>
    db
      .insert(runChecks)
      .values({
        ...check,
        id: id("chk"),
        runId: run.id,
        workspaceId,
        workItemId: run.workItemId,
        // A check can't have run after its report was made.
        ranAt: sql`${Math.min(check.ranAt, sentAt)} + ${runOffset}`,
      })
      .onConflictDoNothing(),
  );
  await db.batch([move, update, ...inserts]);
  return { ok: true };
}
