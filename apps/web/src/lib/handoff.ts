import { and, desc, eq, getTableColumns, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import type { Db } from "../db";
import { activity, agentRuns, checkpoints, handoffs, repos, sessions, teamKeys, workItems } from "../db/schema";
import { addCommit, claimRefusal, FILE_LIMIT, gitDetails, latestGit, pickSession, recoveredHandoff, type Checkpoint, type Commit, type Left } from "./checkpoint";
import { broughtNothing, factReads, readFacts, stoppedNow, withLate, type Facts } from "./facts";
import { repoKey } from "./github-url";
import { id, now, parseJsonArray } from "./ids";
import { givenStatus } from "./given-status";
import type { SeenCommit, State } from "./runs";
import { keyOfTicket, written } from "./teams";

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
export function insertIf<T extends SQLiteTable>(db: Db, table: T, row: { [K in keyof T["$inferInsert"]]: T["$inferInsert"][K] | SQL }, condition: SQL) {
  const values = Object.keys(getTableColumns(table)).map((name) => sql`${(row as Record<string, unknown>)[name] ?? null}`);
  return db.insert(table).select(sql`SELECT ${sql.join(values, sql`, `)} WHERE ${condition}`);
}

export const activityRow = (item: { id: string; workspaceId: string }, actorName: string, kind: string, body: string) => ({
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

/** Sessions with the last sign of them, a commit or a report, and how their run last stopped. */
export const readSessions = (db: Db, which: SQL | undefined) =>
  db
    .select({
      ...getTableColumns(sessions),
      lastSeenAt: sql<number>`max(coalesce(${agentRuns.lastSeenAt}, 0), coalesce(${checkpoints.updatedAt}, 0))`.as("last_sign"),
      stopped: stoppedNow.as("stopped_now"),
    })
    .from(sessions)
    .leftJoin(agentRuns, and(eq(agentRuns.workItemId, sessions.workItemId), eq(agentRuns.sessionId, sessions.id)))
    .leftJoin(checkpoints, eq(checkpoints.sessionId, sessions.id))
    .where(which);

/** The open sessions of a workspace, or on one repo's tickets, newest first. Each comes with the ticket it holds, whatever its status. */
export async function openSessions(db: Db, workspaceId: string, repoId?: string) {
  const found = await db
    .select({
      session: sessions,
      ticketRepoId: sql<string | null>`${workItems.repoId}`.as("ticket_repo"), // not the session's, once the ticket has moved
      title: workItems.title,
      status: sql<string>`${workItems.status}`.as("work_status"), // or it would have the same name as the session's
      number: workItems.number,
      key: teamKeys.key,
    })
    .from(sessions)
    .leftJoin(workItems, eq(workItems.id, sessions.workItemId))
    .leftJoin(teamKeys, keyOfTicket)
    .where(and(eq(sessions.workspaceId, workspaceId), eq(sessions.status, "active")))
    .orderBy(desc(sessions.startedAt));
  // Few are open at a time, so the repo's own are picked here.
  return found.filter((row) => repoId === undefined || row.ticketRepoId === repoId).map(({ session, title, status, number, key }) => ({
    ...session,
    workItem: title === null ? null : { number: written(key, number), title, status },
  }));
}

async function refusal(db: Db, session: SessionRow) {
  const [seen] = await readSessions(db, eq(sessions.id, session.id));
  return new Error(claimRefusal(session, seen.lastSeenAt, now(), seen.stopped));
}

/**
 * Starts a session on work that nobody holds. Null when somebody got there first. `also` adds writes to the same
 * batch, which must hold to the condition they are given: that the session was started. `only` is one more condition
 * for starting it, checked in the write.
 */
export async function openSession(
  db: Db,
  item: Item,
  who: Who,
  log: { kind: string; body: string },
  status = "active",
  also: (session: { id: string }, started: SQL) => BatchItem<"sqlite">[] = () => [],
  only: SQL = sql`1`,
): Promise<SessionRow | null> {
  const session = {
    id: id("ses"),
    workspaceId: item.workspaceId,
    // The one the ticket has by then. The session's work counts only for that repo.
    repoId: sql<string | null>`(SELECT project_id FROM work_items WHERE id = ${item.id})`,
    workItemId: item.id,
    ...who,
    status: "active",
    startedAt: now(),
    endedAt: null,
    runId: null,
  };
  const free = sql`NOT EXISTS (SELECT 1 FROM sessions WHERE workspace_id = ${item.workspaceId} AND status = 'active' AND work_item_id = ${item.id})`;
  const started = sql`EXISTS (SELECT 1 FROM sessions WHERE id = ${session.id})`;
  const [opened] = await db.batch([
    insertIf(db, sessions, session, sql`${free} AND ${only}`).returning(),
    // Work goes on, so an earlier verdict no longer holds.
    db.update(workItems).set({ ...givenStatus(status), proof: null, builtBy: null }).where(and(eq(workItems.id, item.id), started)),
    insertIf(db, activity, activityRow(item, who.actorName, log.kind, log.body), started),
    ...also(session, started),
  ]);
  return opened[0] ?? null;
}

/** Starts a session, or refuses while another one holds the work. A takeover ends that one first. */
export async function startSession(db: Db, item: Item, who: Who, takeover: boolean) {
  const last = await getLastSession(db, item.id);
  let latest = await getLatestHandoff(db, item.id);
  // One that ended without a handoff of its own was only a look at finished work.
  const unfinished = last && (last.status === "active" || !latest);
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
    // Later than the task's others, so that the one written last is the latest, even within a millisecond. And later than
    // the last change of its repo, as what came before that doesn't count.
    createdAt: sql<number>`max(${t}, coalesce((SELECT max(created_at) + 1 FROM handoffs WHERE work_item_id = ${workItemId}), 0),
      coalesce((SELECT repo_changed_at + 1 FROM work_items WHERE id = ${workItemId}), 0))`,
    facts: facts && JSON.stringify(facts),
    automatic,
  };
}

/** What a session's handoff can draw on besides the words. `runId` finds a run that has moved on to another task. */
async function readClaim(db: Db, workItemId: string, sessionId: string, runId?: string) {
  const ofTask = eq(handoffs.workItemId, workItemId);
  const newest = (which: SQL) => db.select().from(handoffs).where(and(ofTask, which)).orderBy(desc(handoffs.createdAt)).limit(1);
  const [[found], checks, [saved], [written], [mine], [kept]] = await db.batch([
    ...factReads(db, workItemId, { sessionId, runId }),
    db.select().from(checkpoints).where(eq(checkpoints.sessionId, sessionId)),
    newest(eq(handoffs.automatic, 0)),
    newest(eq(handoffs.sessionId, sessionId)),
    newest(and(eq(handoffs.sessionId, sessionId), isNotNull(handoffs.facts))!),
  ]);
  // A handoff this claim already has keeps the facts of a run that has moved on.
  const before: Facts | null = kept?.facts ? JSON.parse(kept.facts) : null;
  const facts = readFacts(found, checks, sessionId);
  return {
    facts: before && facts && found.run.sessionId !== sessionId ? withLate(before, facts, found, sessionId) : (facts ?? before),
    nothing: await broughtNothing(found, checks, sessionId),
    saved: saved ? { ...saved, filesTouched: parseJsonArray(saved.filesTouched) } : null,
    written: written ? serializeHandoff(written) : null,
    mine,
  };
}

export async function getHandoff(db: Db, handoffId: string) {
  return serializeHandoff((await db.select().from(handoffs).where(eq(handoffs.id, handoffId)).get())!);
}

/**
 * What to write for a handoff: the handoff with the facts and git details recorded for its session, its activity, and
 * the end of the open session. For one batch, `adds` before `ends`. Nothing is written unless `only` holds.
 */
export async function handoffWrites(db: Db, item: Pick<Item, "id" | "workspaceId" | "repoId">, written: WrittenHandoff, only: SQL = sql`1`) {
  const last = await getLastSession(db, item.id);
  const open = last?.status === "active" ? last : null;
  // What a claim that is over did in another repo says nothing about this one.
  const known = last && (open || last.repoId === item.repoId) ? await readClaim(db, item.id, last.id) : null;
  const named = gitDetails(written, open && known ? known.saved : null);
  // The claim can have ended already, as when an agent corrects its handoff.
  const own = known?.facts && !named.gitBranch && !named.gitCommit ? latestGit(known.saved, known.facts) : null;
  const git = own ? { ...named, gitBranch: own.gitBranch, gitCommit: own.gitCommit } : named;
  const row = handoffRow(
    item.id,
    open?.id || null,
    {
      ...written,
      // Not the branch the folder is on now: that can be main, or somebody else's. It stays in the facts.
      ...git,
      machine: written.machine || open?.machine,
      agent: written.agent || open?.actorName,
    },
    known?.facts ?? null,
    0,
  );
  return {
    id: row.id,
    adds: [insertIf(db, handoffs, row, only), insertIf(db, activity, activityRow(item, row.agent || "agent", "handoff", row.summary), only)],
    ends: [
      db
        .update(sessions)
        .set({ status: "ended", endedAt: now() })
        .where(and(eq(sessions.id, open?.id ?? ""), eq(sessions.status, "active"), sql`EXISTS (SELECT 1 FROM handoffs WHERE id = ${row.id})`)),
    ],
  };
}

/**
 * Ends one claim that was left without a handoff, and writes one from what was recorded. A claim that has a handoff
 * gets no other, however many requests try at once, and nobody else's claim on the task is touched. A resumed claim
 * that brought nothing gets none either, so that the words before it stay the latest. With `news`, an automatic one it
 * already has gets the facts as they are now.
 */
export async function recoverClaim(db: Db, session: SessionRow, left: Left, runId?: string, news = false): Promise<void> {
  const workItemId = session.workItemId!;
  const end = db
    .update(sessions)
    .set({ status: "ended", endedAt: now() })
    .where(and(eq(sessions.id, session.id), eq(sessions.status, "active")));
  // Another report can write the handoff between the read and the write. Then it is read again.
  for (let tries = 0; tries < 5; tries++) {
    const { facts: known, nothing, saved, written, mine } = await readClaim(db, workItemId, session.id, runId);
    // After a crash nobody knows whether anything was left.
    if (nothing && !mine && left !== "taken") return void (await end);
    const facts: Facts | null = known && left === "ended" ? { ...known, stopped: "ended" } : known;
    const handoff = recoveredHandoff(session, saved, mine ? null : written, facts, left);
    if (mine) {
      if (!news || !mine.automatic) return void (await end);
      const files = [...new Set([...parseJsonArray(mine.filesTouched), ...handoff.filesTouched])].slice(0, FILE_LIMIT);
      const update = db
        .update(handoffs)
        .set({ facts: facts && JSON.stringify(facts), gitBranch: handoff.gitBranch, gitCommit: handoff.gitCommit, filesTouched: JSON.stringify(files) })
        .where(and(eq(handoffs.id, mine.id), sql`${handoffs.facts} IS ${mine.facts}`))
        .returning({ id: handoffs.id });
      const [updated] = await db.batch([update, end]);
      if (updated.length) return;
    } else {
      // Read twice and still none: somebody has claimed the task since.
      if (tries) return;
      // What comes late must never hide the words of whoever claimed the task after this one.
      const none = sql`NOT EXISTS (SELECT 1 FROM handoffs WHERE work_item_id = ${workItemId} AND session_id = ${session.id})
        AND NOT EXISTS (SELECT 1 FROM sessions WHERE work_item_id = ${workItemId} AND started_at > ${session.startedAt})`;
      const item = { id: workItemId, workspaceId: session.workspaceId };
      const row = handoffRow(workItemId, session.id, handoff, facts, facts || left !== "taken" ? 1 : 0);
      const [, added] = await db.batch([
        // Before the handoff, because it has the same condition.
        insertIf(db, activity, activityRow(item, session.actorName, "handoff", handoff.summary), none),
        insertIf(db, handoffs, row, none).returning({ id: handoffs.id }),
        end,
      ]);
      if (added.length || !news) return;
    }
  }
}

/** Adds a commit to the open session it belongs to. Says why when it can't. */
export async function recordCommit(db: Db, workspaceId: string, repo: string | null, commit: Commit) {
  const inRepo = (await db.select().from(repos).where(eq(repos.workspaceId, workspaceId)))
    .filter((row) => repo && repoKey(row.repoUrl) === repo)
    .map((row) => row.id);
  if (!inRepo.length && !commit.workId) return { recorded: false, reason: `No project in this workspace uses ${repo || "this repo"}` };
  const open = await db
    .select({ id: sessions.id, workItemId: sessions.workItemId, actorName: sessions.actorName, repoId: sessions.repoId, machine: sessions.machine, branch: checkpoints.gitBranch })
    .from(sessions)
    .leftJoin(checkpoints, eq(checkpoints.sessionId, sessions.id))
    .where(and(eq(sessions.workspaceId, workspaceId), eq(sessions.status, "active")));
  const fits = open.filter((session) => commit.workId || (session.repoId && inRepo.includes(session.repoId)));
  const session = pickSession(fits, commit);
  if (!session?.workItemId) {
    const reason = fits.length > 1 && !commit.workId
      ? "More than one session is open here. Name one with: git config relay.work <work item id or number>"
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
 * `madeAt` says when a commit was made, or at least first seen: one made before that doesn't take its place as the latest.
 */
export async function addCommits(
  db: Db,
  workspaceId: string,
  session: { id: string; workItemId: string; actorName: string },
  commits: Commit[],
  madeAt: Record<string, number> = {},
) {
  const entries = commits.map((commit) => ({ commit, id: `act_${session.workItemId}_${commit.commit.slice(0, 7).toLowerCase()}` }));
  // The checkpoint is read first. Two writers at the same moment can still overwrite each other's, which can lose a
  // commit from its count or leave it on the older one. The activity keeps both.
  const previous: Checkpoint | null = await getCheckpoint(db, session.id);
  const logged = await db.select({ id: activity.id }).from(activity).where(inArray(activity.id, entries.map((entry) => entry.id)));
  const known = new Set(logged.map((row) => row.id));
  const fresh = entries.filter((entry) => !known.has(entry.id));
  if (!fresh.length) return;
  const next = fresh.reduce<Checkpoint | null>((point, { commit }) => {
    const added = addCommit(point, commit);
    if (!point || commit.madeAt === undefined || commit.madeAt >= (madeAt[point.gitCommit] ?? 0)) return added;
    return { ...added, gitBranch: point.gitBranch, gitCommit: point.gitCommit, subject: point.subject };
  }, previous)!;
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

/** Commits that turn out to be on another branch than was reported, as when work is moved off main. */
export async function moveCommits(db: Db, sessionId: string, commits: SeenCommit[]) {
  const [first, ...rest] = commits.map(({ id, made }) =>
    db
      .update(checkpoints)
      .set({ gitBranch: made!.branch || "detached HEAD" })
      .where(and(eq(checkpoints.sessionId, sessionId), eq(checkpoints.gitCommit, id))),
  );
  if (first) await db.batch([first, ...rest]);
}

/**
 * Gives a handoff that names no branch and no commit those of the task's own commits that came after it. The session can
 * be on something else by then. So a commit made since only counts if it took files that the handoff had as uncommitted,
 * and all of them have to be on one branch. Its words and facts stay.
 */
export async function nameCommits(db: Db, sessionId: string, commits: SeenCommit[], { files, uncommitted }: State, offset: number) {
  const nameless = and(eq(handoffs.automatic, 0), isNull(handoffs.gitBranch), isNull(handoffs.gitCommit));
  const row = await db.select().from(handoffs).where(and(eq(handoffs.sessionId, sessionId), nameless)).get();
  if (!row) return;
  const left: string[] = row.facts ? (JSON.parse(row.facts) as Facts).uncommitted : [];
  const isTaken = left.some((file) => files.includes(file) && !uncommitted.includes(file));
  // Git's log has whole seconds.
  const own = commits.filter(({ made }) => isTaken || made!.at + 999 + offset < row.createdAt).sort((a, b) => b.made!.at - a.made!.at);
  if (new Set(own.map(({ made }) => made!.branch)).size !== 1) return;
  await db
    .update(handoffs)
    .set({ gitBranch: own[0].made!.branch || "detached HEAD", gitCommit: own[0].id })
    .where(and(eq(handoffs.id, row.id), nameless));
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
