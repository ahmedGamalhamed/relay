import { and, desc, eq, getTableColumns, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import type { Db } from "../db";
import { activity, agentRuns, checkpoints, handoffs, projects, sessions, workItems } from "../db/schema";
import { addCommit, claimRefusal, gitDetails, pickSession, recoveredHandoff, type Checkpoint, type Commit, type Left } from "./checkpoint";
import { factReads, readFacts, type Facts } from "./facts";
import { repoKey } from "./github-url";
import { id, now, parseJsonArray } from "./ids";

type SessionRow = typeof sessions.$inferSelect;

export function serializeHandoff(row: typeof handoffs.$inferSelect) {
  return {
    ...row,
    done: parseJsonArray(row.done),
    remaining: parseJsonArray(row.remaining),
    filesTouched: parseJsonArray(row.filesTouched),
    decisions: parseJsonArray(row.decisions),
    blockers: parseJsonArray(row.blockers),
    facts: row.facts ? (JSON.parse(row.facts) as Facts) : null,
  };
}

/**
 * An insert that does nothing unless the condition holds when it is written. Two requests at the same moment can both
 * read that a task is free, but only one of them can write it.
 */
function insertIf<T extends SQLiteTable>(db: Db, table: T, row: { [K in keyof T["$inferInsert"]]: T["$inferInsert"][K] | SQL }, condition: SQL) {
  const values = Object.keys(getTableColumns(table)).map((name) => sql`${(row as Record<string, unknown>)[name] ?? null}`);
  return db.insert(table).select(sql`SELECT ${sql.join(values, sql`, `)} WHERE ${condition}`);
}

const activityRow = (item: { id: string; workspaceId: string }, actorName: string, kind: string, body: string) => ({
  id: id("act"), workspaceId: item.workspaceId, workItemId: item.id, actorName, kind, body, createdAt: now(),
});

export async function getLatestHandoff(db: Db, workItemId: string) {
  const row = await db
    .select()
    .from(handoffs)
    .where(eq(handoffs.workItemId, workItemId))
    .orderBy(desc(handoffs.createdAt))
    .get();
  return row ? serializeHandoff(row) : null;
}

/** The session that holds the work, or else the last one that did. */
export async function getLastSession(db: Db, workItemId: string) {
  return (
    (await db
      .select()
      .from(sessions)
      .where(eq(sessions.workItemId, workItemId))
      .orderBy(eq(sessions.status, "ended"), desc(sessions.startedAt))
      .get()) || null
  );
}

export async function getCheckpoint(db: Db, sessionId: string) {
  const row = await db.select().from(checkpoints).where(eq(checkpoints.sessionId, sessionId)).get();
  return row ? { ...row, filesTouched: parseJsonArray(row.filesTouched) } : null;
}

type Who = { actorType: "agent" | "human"; actorName: string; machine: string | null; accountHint: string | null };
type Item = typeof workItems.$inferSelect;

async function refusal(db: Db, session: SessionRow) {
  const [[run], [saved]] = await db.batch([
    db
      .select({ lastSeenAt: agentRuns.lastSeenAt, stopped: agentRuns.stopped })
      .from(agentRuns)
      .where(and(eq(agentRuns.workItemId, session.workItemId!), eq(agentRuns.sessionId, session.id))),
    db.select({ updatedAt: checkpoints.updatedAt }).from(checkpoints).where(eq(checkpoints.sessionId, session.id)),
  ]);
  return new Error(claimRefusal(session, Math.max(run?.lastSeenAt ?? 0, saved?.updatedAt ?? 0), now(), run?.stopped));
}

/**
 * Starts a session on work that nobody holds. Null when somebody got there first. `also` adds writes to the same
 * batch, which must hold to the condition they are given: that the session was started.
 */
export async function openSession(
  db: Db,
  item: Item,
  who: Who,
  log: { kind: string; body: string },
  status = "active",
  also: (session: SessionRow, started: SQL) => BatchItem<"sqlite">[] = () => [],
): Promise<SessionRow | null> {
  const session = {
    id: id("ses"),
    workspaceId: item.workspaceId,
    projectId: item.projectId,
    workItemId: item.id,
    ...who,
    status: "active",
    startedAt: now(),
    endedAt: null,
  };
  const free = sql`NOT EXISTS (SELECT 1 FROM sessions WHERE workspace_id = ${item.workspaceId} AND status = 'active' AND work_item_id = ${item.id})`;
  const started = sql`EXISTS (SELECT 1 FROM sessions WHERE id = ${session.id})`;
  const [opened] = await db.batch([
    insertIf(db, sessions, session, free).returning({ id: sessions.id }),
    db.update(workItems).set({ status, updatedAt: now() }).where(and(eq(workItems.id, item.id), started)),
    insertIf(db, activity, activityRow(item, who.actorName, log.kind, log.body), started),
    ...also(session, started),
  ]);
  return opened.length ? session : null;
}

/** Starts a session, or refuses while another one holds the work. A takeover ends that one first. */
export async function startSession(db: Db, item: Item, who: Who, takeover: boolean) {
  const last = await getLastSession(db, item.id);
  let latest = await getLatestHandoff(db, item.id);
  const unfinished = last && (last.status === "active" || !latest || latest.createdAt < last.startedAt);
  if (unfinished) {
    if (!takeover) throw await refusal(db, last);
    await recoverClaim(db, last, "taken");
    latest = await getLatestHandoff(db, item.id);
  }
  const session = await openSession(db, item, who, {
    kind: unfinished ? "takeover" : latest ? "resume" : "claim",
    body: `${unfinished ? `Took over from ${last.actorName}, now` : latest ? "Resumed" : "Claimed"} on ${who.machine || "unknown machine"}`,
  });
  if (!session) throw await refusal(db, (await getLastSession(db, item.id))!);
  return { session, latestHandoff: latest };
}

export type WrittenHandoff = {
  summary: string;
  nextAction?: string;
  resumeInstructions?: string;
  done?: string[];
  remaining?: string[];
  filesTouched?: string[];
  decisions?: string[];
  blockers?: string[];
  gitBranch?: string | null;
  gitCommit?: string | null;
  machine?: string | null;
  agent?: string | null;
};

function handoffRow(workItemId: string, sessionId: string | null, written: WrittenHandoff, facts: Facts | null, automatic: 0 | 1) {
  const t = now();
  return {
    id: id("hnd"),
    workItemId,
    sessionId,
    summary: written.summary,
    done: JSON.stringify(written.done || []),
    remaining: JSON.stringify(written.remaining || []),
    filesTouched: JSON.stringify(written.filesTouched || []),
    decisions: JSON.stringify(written.decisions || []),
    blockers: JSON.stringify(written.blockers || []),
    nextAction: written.nextAction || "",
    resumeInstructions: written.resumeInstructions || "",
    gitBranch: written.gitBranch || null,
    gitCommit: written.gitCommit || null,
    machine: written.machine || null,
    agent: written.agent || null,
    // Later than the task's others, so that the one written last is the latest, even within a millisecond.
    createdAt: sql<number>`max(${t}, coalesce((SELECT max(created_at) + 1 FROM handoffs WHERE work_item_id = ${workItemId}), 0))`,
    facts: facts && JSON.stringify(facts),
    automatic,
  };
}

/** What a session's handoff can draw on besides the words. `runId` finds a run that has moved on to another task. */
async function readClaim(db: Db, workItemId: string, sessionId: string, runId?: string) {
  const ofTask = eq(handoffs.workItemId, workItemId);
  const [runs, checks, [saved], [written], [kept]] = await db.batch([
    ...factReads(db, workItemId, { sessionId, runId }),
    db.select().from(checkpoints).where(eq(checkpoints.sessionId, sessionId)),
    db.select().from(handoffs).where(and(ofTask, eq(handoffs.automatic, 0))).orderBy(desc(handoffs.createdAt)).limit(1),
    db
      .select({ facts: handoffs.facts })
      .from(handoffs)
      .where(and(ofTask, eq(handoffs.sessionId, sessionId), isNotNull(handoffs.facts)))
      .orderBy(desc(handoffs.createdAt))
      .limit(1),
  ]);
  return {
    run: runs[0]?.run,
    ranChecks: checks.filter((check) => check.runId === runs[0]?.run.id).length,
    // A handoff this claim already has keeps the facts of a run that has moved on.
    facts: readFacts(runs[0], checks, sessionId) ?? (kept?.facts ? (JSON.parse(kept.facts) as Facts) : null),
    saved: saved ? { ...saved, filesTouched: parseJsonArray(saved.filesTouched) } : null,
    written: written ? serializeHandoff(written) : null,
  };
}

/** Saves a handoff, adds the facts and git details recorded for its session, and ends the open session. */
export async function saveHandoff(db: Db, item: { id: string; workspaceId: string }, written: WrittenHandoff) {
  const last = await getLastSession(db, item.id);
  const open = last?.status === "active" ? last : null;
  const known = last && (await readClaim(db, item.id, last.id));
  const git = gitDetails(written, open && known ? known.saved : null);
  const row = handoffRow(
    item.id,
    open?.id || null,
    {
      ...written,
      ...git,
      gitBranch: git.gitBranch || known?.facts?.branch || null,
      machine: written.machine || open?.machine,
      agent: written.agent || open?.actorName,
    },
    known?.facts ?? null,
    0,
  );
  const [[saved]] = await db.batch([
    db.insert(handoffs).values(row).returning(),
    db
      .update(sessions)
      .set({ status: "ended", endedAt: now() })
      .where(and(eq(sessions.workItemId, item.id), eq(sessions.status, "active"))),
    db.insert(activity).values(activityRow(item, row.agent || "agent", "handoff", row.summary)),
  ]);
  return serializeHandoff(saved);
}

/**
 * Ends one claim that was left without a handoff, and writes one from what was recorded. A claim that has a handoff
 * gets no other, however many requests try at once, and nobody else's claim on the task is touched. With `news`, from
 * a report that came after the end, an automatic one it already has gets the facts as they are now.
 */
export async function recoverClaim(db: Db, session: SessionRow, left: Left, runId?: string, news = false) {
  const workItemId = session.workItemId!;
  const { run, ranChecks, facts: known, saved, written } = await readClaim(db, workItemId, session.id, runId);
  const facts: Facts | null = known && left === "ended" ? { ...known, stopped: "ended" } : known;
  const handoff = recoveredHandoff(session, saved, written, facts, left);
  const automatic = facts || left !== "taken" ? 1 : 0;
  const none = sql`NOT EXISTS (SELECT 1 FROM handoffs WHERE work_item_id = ${workItemId} AND session_id = ${session.id})`;
  const update =
    news && run && facts
      ? db
          .update(handoffs)
          .set({
            facts: JSON.stringify(facts),
            gitBranch: handoff.gitBranch,
            gitCommit: handoff.gitCommit,
            filesTouched: JSON.stringify(handoff.filesTouched),
          })
          .where(
            and(
              eq(handoffs.workItemId, workItemId),
              eq(handoffs.sessionId, session.id),
              eq(handoffs.automatic, 1),
              // If another report has changed the run since it was read, that one writes the newer facts.
              sql`EXISTS (SELECT 1 FROM agent_runs WHERE id = ${run.id} AND state = ${run.state})`,
              sql`(SELECT count(*) FROM run_checks WHERE run_id = ${run.id} AND work_item_id = ${workItemId}) = ${ranChecks}`,
            ),
          )
      : null;
  await db.batch([
    // Before the handoff, because it has the same condition.
    insertIf(db, activity, activityRow({ id: workItemId, workspaceId: session.workspaceId }, session.actorName, "handoff", handoff.summary), none),
    insertIf(db, handoffs, handoffRow(workItemId, session.id, handoff, facts, automatic), none),
    ...(update ? [update] : []),
    db
      .update(sessions)
      .set({ status: "ended", endedAt: now() })
      .where(and(eq(sessions.id, session.id), eq(sessions.status, "active"))),
  ]);
}

/** Adds a commit to the open session it belongs to. Says why when it can't. */
export async function recordCommit(db: Db, workspaceId: string, repo: string | null, commit: Commit) {
  const inRepo = (await db.select().from(projects).where(eq(projects.workspaceId, workspaceId)))
    .filter((project) => repo && repoKey(project.repoUrl) === repo)
    .map((project) => project.id);
  if (!inRepo.length && !commit.workId) return { recorded: false, reason: `No project in this workspace uses ${repo || "this repo"}` };
  const open = await db
    .select({ id: sessions.id, workItemId: sessions.workItemId, actorName: sessions.actorName, projectId: sessions.projectId, machine: sessions.machine, branch: checkpoints.gitBranch })
    .from(sessions)
    .leftJoin(checkpoints, eq(checkpoints.sessionId, sessions.id))
    .where(and(eq(sessions.workspaceId, workspaceId), eq(sessions.status, "active")));
  const fits = open.filter((session) => commit.workId || (session.projectId && inRepo.includes(session.projectId)));
  const session = pickSession(fits, commit);
  if (!session?.workItemId) {
    const reason = fits.length > 1 && !commit.workId
      ? "More than one session is open here. Name one with: git config relay.work <work item id>"
      : "No open session for this repo";
    return { recorded: false, reason };
  }
  const previous = await getCheckpoint(db, session.id);
  if (previous?.gitCommit !== commit.commit) {
    await addCommits(db, workspaceId, { ...session, workItemId: session.workItemId }, [commit]);
  }
  return { recorded: true, work: session.workItemId };
}

/**
 * Adds commits, oldest first, to a session's checkpoint and its task's activity. The git hook and the plugin can both
 * report a commit, even at the same moment, so the activity's id comes from the commit and a second one is left out.
 */
export async function addCommits(
  db: Db,
  workspaceId: string,
  session: { id: string; workItemId: string; actorName: string },
  commits: Commit[],
) {
  const entries = commits.map((commit) => ({ commit, id: `act_${session.workItemId}_${commit.commit.slice(0, 7).toLowerCase()}` }));
  // The checkpoint is read first. Two writers at the same moment can still overwrite each other's, which can lose a
  // commit from its count or leave it on the older one. The activity keeps both.
  const previous: Checkpoint | null = await getCheckpoint(db, session.id);
  const logged = await db.select({ id: activity.id }).from(activity).where(inArray(activity.id, entries.map((entry) => entry.id)));
  const known = new Set(logged.map((row) => row.id));
  const fresh = entries.filter((entry) => !known.has(entry.id));
  if (!fresh.length) return;
  const next = fresh.slice(1).reduce((point, entry) => addCommit(point, entry.commit), addCommit(previous, fresh[0].commit));
  const row = { ...next, filesTouched: JSON.stringify(next.filesTouched), updatedAt: now() };
  // Together, so that a failed write leaves the commit to be added next time.
  await db.batch([
    db
      .insert(checkpoints)
      .values({ sessionId: session.id, workspaceId, ...row })
      .onConflictDoUpdate({ target: checkpoints.sessionId, set: row }),
    ...fresh.map(({ commit, id: activityId }) =>
      db
        .insert(activity)
        .values({
          id: activityId,
          workspaceId,
          workItemId: session.workItemId,
          actorName: session.actorName,
          kind: "commit",
          body: `${commit.commit.slice(0, 7)} ${commit.subject}`,
          createdAt: now(),
        })
        .onConflictDoNothing(),
    ),
  ]);
}

export async function assertHandoffExists(db: Db, workItemId: string) {
  const latest = await getLatestHandoff(db, workItemId);
  if (!latest) throw new Error("Leave a handoff before marking this work built.");
  return latest;
}

export function resumePacket(handoff: Awaited<ReturnType<typeof getLatestHandoff>>) {
  if (!handoff) return null;
  return {
    summary: handoff.summary,
    nextAction: handoff.nextAction,
    resumeInstructions: handoff.resumeInstructions,
    remaining: handoff.remaining,
    blockers: handoff.blockers,
    filesTouched: handoff.filesTouched,
    decisions: handoff.decisions,
    gitBranch: handoff.gitBranch,
    gitCommit: handoff.gitCommit,
    machine: handoff.machine,
    agent: handoff.agent,
  };
}
