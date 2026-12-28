// Work an agent finds while on one ticket. It goes to Triage, where a person accepts or drops it, or to Backlog in a team
// without triage.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { OPEN_STATUSES } from "@relay/shared";
import type { Db } from "../db";
import { teamKeys, workItems } from "../db/schema";
import { keyOfTicket, written } from "./teams";
import { alsoInWorkspace, createWorkItem, type WorkRow } from "./work";

// So one ticket can't fill Triage.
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
  const source = await db.select({ id: workItems.id, teamId: workItems.teamId }).from(workItems).where(and(eq(workItems.id, followsId), inWorkspace)).get();
  if (!source) throw new Error("Work item not found");
  // Without a repo, the one that is there already is in the same team. The plus keeps SQLite from looking up every ticket
  // without a repo, of all customers.
  const alike = input.repoId
    ? and(inWorkspace, eq(workItems.repoId, input.repoId))
    : and(alsoInWorkspace(workspaceId), sql`${workItems.teamId} IS ${source.teamId}`, sql`+${workItems.repoId} IS NULL`);
  // Compared here, not in SQL: SQLite's lower() only handles ASCII.
  const open = await db
    .select()
    .from(workItems)
    .where(and(alike, inArray(workItems.status, OPEN_STATUSES)))
    .orderBy(asc(workItems.createdAt));
  const found = open.find((row) => sameAs(row.title) === sameAs(input.title));
  if (found) return { item: found, existing: true };
  if ((await followUpsOf(db, workspaceId, source.id)).length >= LIMIT) {
    throw new Error(`This ticket already has ${LIMIT} follow-ups. Put the rest in the handoff's remaining list.`);
  }
  return { item: await createWorkItem(db, workspaceId, actor, { ...input, status: "inbox" }, source), existing: false };
}

// What a finished ticket left undone and nobody has filed yet, so it isn't lost in the handoff.
export function leftovers(remaining: string[], filed: Array<{ title: string }>, workId: string): { left: string[]; next: string } | null {
  const titles = new Set(filed.map((item) => sameAs(item.title)));
  const left = remaining.filter((text) => !titles.has(sameAs(text)));
  if (!left.length) return null;
  const next = `Left undone. File each one that is real work with create_work and followsId=${workId}. Leave steps only a person can do in the handoff.`;
  return { left, next };
}

export async function followUpsOf(
  db: Db,
  workspaceId: string,
  workItemId: string,
): Promise<Array<{ id: string; number: string | null; title: string; status: string }>> {
  const found = await db
    .select({ id: workItems.id, number: workItems.number, key: teamKeys.key, title: workItems.title, status: workItems.status })
    .from(workItems)
    .leftJoin(teamKeys, keyOfTicket)
    .where(and(eq(workItems.workspaceId, workspaceId), eq(workItems.followsId, workItemId)))
    .orderBy(asc(workItems.createdAt));
  return found.map(({ key, ...item }) => ({ ...item, number: written(key, item.number) }));
}
