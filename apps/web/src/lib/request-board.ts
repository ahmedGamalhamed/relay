// Who has the requests board, who reviews it, and which workspaces' agents may use it.
import { env } from "cloudflare:workers";
import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "../db";
import { requestBoard, workspaces } from "../db/schema";
import { now } from "./ids";

export type WorkspaceRow = typeof workspaces.$inferSelect;

// How long an owner has to close the notice before agents get the feature anyway.
export const NOTICE_DAYS = 14;

/** The workspace that runs the board. Without one there is no board at all, as in a self-hosted copy. */
export function boardWorkspaceId(): string | null {
  return env.RELAY_REQUESTS_WORKSPACE?.trim() || null;
}

export function isReviewer(user: { workspaceId: string; role: string }): boolean {
  return user.role === "owner" && user.workspaceId === boardWorkspaceId();
}

export async function agentAccess(db: Db, workspace: WorkspaceRow): Promise<"none" | "off" | "waiting" | "on"> {
  const board = boardWorkspaceId();
  if (!board) return "none";
  // The setting is added some time after the merge, so the board's age starts at its first use. Read first, so only
  // that first use writes anything.
  let first = await db.select().from(requestBoard).where(eq(requestBoard.workspaceId, board)).get();
  if (!first) {
    first = { workspaceId: board, openedAt: now() };
    await db.insert(requestBoard).values(first).onConflictDoNothing();
  }
  if (workspace.requestsOffAt) return "off";
  if (workspace.requestsNoticeClosedAt) return "on";
  // A workspace created after the board opened gets the same time to read the notice.
  const since = Math.max(first.openedAt, workspace.createdAt);
  return now() - since >= NOTICE_DAYS * 24 * 60 * 60 * 1000 ? "on" : "waiting";
}

export async function setAgentsMaySend(db: Db, workspaceId: string, on: boolean): Promise<void> {
  await db.update(workspaces).set({ requestsOffAt: on ? null : now() }).where(eq(workspaces.id, workspaceId));
  // An owner who used the switch has clearly read the notice.
  await closeNotice(db, workspaceId);
}

export async function closeNotice(db: Db, workspaceId: string): Promise<void> {
  await db
    .update(workspaces)
    .set({ requestsNoticeClosedAt: now() })
    .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.requestsNoticeClosedAt)));
}
