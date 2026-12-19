import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db";
import { handoffs, sessions } from "../db/schema";
import { parseJsonArray } from "./ids";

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

export async function assertClaimAllowed(db: Db, workItemId: string) {
  const lastSession = await getLastSession(db, workItemId);
  if (!lastSession) return;
  if (lastSession.status === "active") {
    throw new Error("This work is already claimed. Leave a handoff before another session starts.");
  }
  const latest = await getLatestHandoff(db, workItemId);
  if (!latest || latest.createdAt < lastSession.startedAt) {
    throw new Error("The previous session ended without a handoff. Leave a handoff before continuing.");
  }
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
