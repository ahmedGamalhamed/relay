import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "../db";
import { activity, checkpoints, handoffs, projects, sessions, workItems } from "../db/schema";
import { recordActivity } from "./activity";
import { addCommit, claimRefusal, gitDetails, pickSession, recoveredHandoff, type Checkpoint, type Commit } from "./checkpoint";
import { repoKey } from "./github-url";
import { id, now, parseJsonArray } from "./ids";

export function serializeHandoff(row: typeof handoffs.$inferSelect) {
  return {
    ...row,
    done: parseJsonArray(row.done),
    remaining: parseJsonArray(row.remaining),
    filesTouched: parseJsonArray(row.filesTouched),
    decisions: parseJsonArray(row.decisions),
    blockers: parseJsonArray(row.blockers),
  };
}

export async function getLatestHandoff(db: Db, workItemId: string) {
  const row = await db
    .select()
    .from(handoffs)
    .where(eq(handoffs.workItemId, workItemId))
    .orderBy(desc(handoffs.createdAt))
    .get();
  return row ? serializeHandoff(row) : null;
}

export async function getLastSession(db: Db, workItemId: string) {
  return (
    (await db
      .select()
      .from(sessions)
      .where(eq(sessions.workItemId, workItemId))
      .orderBy(desc(sessions.startedAt))
      .get()) || null
  );
}

export async function getCheckpoint(db: Db, sessionId: string) {
  const row = await db.select().from(checkpoints).where(eq(checkpoints.sessionId, sessionId)).get();
  return row ? { ...row, filesTouched: parseJsonArray(row.filesTouched) } : null;
}

/** Starts a session, or refuses while another one holds the work. A takeover ends that one first. */
export async function startSession(
  db: Db,
  item: typeof workItems.$inferSelect,
  who: { actorType: "agent" | "human"; actorName: string; machine: string | null; accountHint: string | null },
  takeover: boolean,
) {
  const last = await getLastSession(db, item.id);
  let latest = await getLatestHandoff(db, item.id);
  const unfinished = last && (last.status === "active" || !latest || latest.createdAt < last.startedAt);
  if (unfinished) {
    const saved = await getCheckpoint(db, last.id);
    if (!takeover) throw new Error(claimRefusal(last, saved?.updatedAt || null, now()));
    latest = await saveHandoff(db, item, { ...recoveredHandoff(last, saved, latest), sessionId: last.id });
  }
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
  await db.insert(sessions).values(session);
  await db.update(workItems).set({ status: "active", updatedAt: now() }).where(eq(workItems.id, item.id));
  await recordActivity(db, {
    workspaceId: item.workspaceId,
    workItemId: item.id,
    actorName: who.actorName,
    kind: unfinished ? "takeover" : latest ? "resume" : "claim",
    body: `${unfinished ? `Took over from ${last.actorName}, now` : latest ? "Resumed" : "Claimed"} on ${who.machine || "unknown machine"}`,
  });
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
  sessionId?: string | null;
};

/** Saves a handoff, fills its git details from the session's commits, and ends the open session. */
export async function saveHandoff(db: Db, item: { id: string; workspaceId: string }, written: WrittenHandoff) {
  const last = await getLastSession(db, item.id);
  const open = last?.status === "active" ? last : null;
  const git = gitDetails(written, open ? await getCheckpoint(db, open.id) : null);
  const row = {
    id: id("hnd"),
    workItemId: item.id,
    sessionId: written.sessionId || open?.id || null,
    summary: written.summary,
    done: JSON.stringify(written.done || []),
    remaining: JSON.stringify(written.remaining || []),
    filesTouched: JSON.stringify(git.filesTouched),
    decisions: JSON.stringify(written.decisions || []),
    blockers: JSON.stringify(written.blockers || []),
    nextAction: written.nextAction || "",
    resumeInstructions: written.resumeInstructions || "",
    gitBranch: git.gitBranch,
    gitCommit: git.gitCommit,
    machine: written.machine || open?.machine || null,
    agent: written.agent || open?.actorName || null,
    createdAt: now(),
    facts: null,
    automatic: 0,
  };
  await db.insert(handoffs).values(row);
  await db
    .update(sessions)
    .set({ status: "ended", endedAt: now() })
    .where(and(eq(sessions.workItemId, item.id), eq(sessions.status, "active")));
  await recordActivity(db, {
    workspaceId: item.workspaceId,
    workItemId: item.id,
    actorName: row.agent || "agent",
    kind: "handoff",
    body: row.summary,
  });
  return serializeHandoff(row);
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
