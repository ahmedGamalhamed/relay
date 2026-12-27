// Work an agent finds while on one ticket. It goes to Inbox, where a person accepts or drops it, or to Backlog in a team
// without triage.
import { and, asc, eq, notInArray } from "drizzle-orm";
import type { Db } from "../db";
import { workItems } from "../db/schema";
import { createWorkItem, type WorkRow } from "./work";

// So one ticket can't fill the Inbox.
const LIMIT = 10;

const sameAs = (title: string) => title.trim().toLowerCase();

export async function fileFollowUp(
  db: Db,
  workspaceId: string,
  actor: Parameters<typeof createWorkItem>[2],
  followsId: string,
  input: Parameters<typeof createWorkItem>[3],
): Promise<{ item: WorkRow; existing: boolean }> {
  const inWorkspace = eq(workItems.workspaceId, workspaceId);
  const source = await db.select({ id: workItems.id }).from(workItems).where(and(eq(workItems.id, followsId), inWorkspace)).get();
  if (!source) throw new Error("Work item not found");
  // Compared here, not in SQL: SQLite's lower() only handles ASCII.
  const open = await db
    .select()
    .from(workItems)
    .where(and(inWorkspace, eq(workItems.projectId, input.projectId), notInArray(workItems.status, ["released", "dropped"])))
    .orderBy(asc(workItems.createdAt));
  const found = open.find((row) => sameAs(row.title) === sameAs(input.title));
  if (found) return { item: found, existing: true };
  if ((await followUpsOf(db, workspaceId, source.id)).length >= LIMIT) {
    throw new Error(`This ticket already has ${LIMIT} follow-ups. Put the rest in the handoff's remaining list.`);
  }
  return { item: await createWorkItem(db, workspaceId, actor, { ...input, status: "inbox" }, source.id), existing: false };
}

// What a finished ticket left undone and nobody has filed yet, so it isn't lost in the handoff.
export function leftovers(remaining: string[], filed: Array<{ title: string }>, workId: string): { left: string[]; next: string } | null {
  const titles = new Set(filed.map((item) => sameAs(item.title)));
  const left = remaining.filter((text) => !titles.has(sameAs(text)));
  if (!left.length) return null;
  const next = `Left undone. File each one that is real work with create_work and followsId=${workId}. Leave steps only a person can do in the handoff.`;
  return { left, next };
}

export async function followUpsOf(db: Db, workspaceId: string, workItemId: string): Promise<Array<{ id: string; title: string; status: string }>> {
  return db
    .select({ id: workItems.id, title: workItems.title, status: workItems.status })
    .from(workItems)
    .where(and(eq(workItems.workspaceId, workspaceId), eq(workItems.followsId, workItemId)))
    .orderBy(asc(workItems.createdAt));
}
