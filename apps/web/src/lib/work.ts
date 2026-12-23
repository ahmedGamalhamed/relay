import { and, eq, sql, type SQL } from "drizzle-orm";
import { PRIORITIES, SEVERITIES, WORK_STATUSES, WORK_TYPES } from "@relay/shared";
import type { Db } from "../db";
import { members, projects, users, workItems } from "../db/schema";
import { recordActivity } from "./activity";
import { id, now } from "./ids";
import { notifyUser } from "./notify";

export type WorkRow = typeof workItems.$inferSelect;
type MergeFields = Pick<WorkRow, "mergedAt" | "mergedPr" | "mergedUrl" | "mergeActed" | "mergeBasis" | "mergeCheckedAt">;
type Actor = { userId: string; name: string };
type Fields = {
  title?: string;
  body?: string;
  type?: string;
  status?: string;
  priority?: string;
  severity?: string;
  parentId?: string | null;
  assigneeId?: string | null;
};

/** The item is no longer as the caller read it, so nothing was written. */
export class WorkChanged extends Error {}

/** For the app: without what only the merge check needs, which would make every check look like a change. */
export const publicWork = <T extends WorkRow>({ mergeActed, mergeBasis, mergeCheckedAt, ...item }: T) => item;

/**
 * What to write when someone gives an item a status. Taking a merged item out of built or released is a decision that
 * its merge mustn't undo, so the merge counts as used, and the time tells the merge check which others came before it.
 * Worked out in the UPDATE, which sees a merge recorded just before. With no status given, the item keeps the one it has.
 */
export function givenStatus(status: string | undefined) {
  if (!status) return { updatedAt: now() };
  const mergeActed = sql<string | null>`case
    when ${workItems.mergedAt} is null or ${workItems.status} = ${status} or ${workItems.mergeActed} is 'released' then ${workItems.mergeActed}
    when ${workItems.status} in ('built', 'released') then ${workItems.status}
    else ${workItems.mergeActed} end`;
  const mergeBasis = sql<string | null>`case
    when ${workItems.mergedAt} is not null and ${workItems.status} in ('built', 'released') and ${workItems.status} <> ${status} then ${String(now())}
    else ${workItems.mergeBasis} end`;
  return { status, mergeActed, mergeBasis, updatedAt: now() };
}

export function assertAllowed(field: string, value: unknown, allowed: readonly string[]) {
  if (value === undefined || value === null || value === "") return;
  if (!allowed.includes(String(value))) {
    throw new Error(`Invalid ${field}: ${String(value)}. Use one of ${allowed.join(", ")}`);
  }
}

async function assertAssignee(db: Db, workspaceId: string, userId: string | null | undefined) {
  if (!userId) return;
  const member = await db
    .select({ userId: members.userId })
    .from(members)
    .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, userId)))
    .get();
  if (!member) throw new Error("Assignee not found");
}

function validate(input: Fields) {
  assertAllowed("type", input.type, WORK_TYPES);
  assertAllowed("status", input.status, WORK_STATUSES);
  assertAllowed("priority", input.priority, PRIORITIES);
  assertAllowed("severity", input.severity, SEVERITIES);
}

async function assertParent(db: Db, workspaceId: string, parentId: string) {
  const parent = await db
    .select({ id: workItems.id })
    .from(workItems)
    .where(and(eq(workItems.id, parentId), eq(workItems.workspaceId, workspaceId)))
    .get();
  if (!parent) throw new Error("Parent not found");
}

export async function createWorkItem(
  db: Db,
  workspaceId: string,
  actor: Actor,
  input: Fields & { projectId: string; type: string; title: string },
  // Apart from input, which the app's request body fills: only fileFollowUp has checked this.
  followsId: string | null = null,
): Promise<WorkRow> {
  if (!input.type) throw new Error(`Invalid type: ${input.type || "(none)"}. Use one of ${WORK_TYPES.join(", ")}`);
  validate(input);
  const title = String(input.title || "").trim();
  if (!title) throw new Error("Title is required");
  const project = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, input.projectId), eq(projects.workspaceId, workspaceId)))
    .get();
  if (!project) throw new Error("Project not found");
  if (input.parentId) await assertParent(db, workspaceId, input.parentId);
  await assertAssignee(db, workspaceId, input.assigneeId);
  const created = now();
  const item: WorkRow = {
    id: id("wrk"),
    workspaceId,
    projectId: project.id,
    parentId: input.parentId || null,
    type: input.type,
    title,
    body: input.body || "",
    status: input.status || "inbox",
    priority: input.priority || "medium",
    severity: input.severity || (input.type === "issue" ? "medium" : null),
    assigneeId: input.assigneeId || null,
    createdBy: actor.userId,
    followsId,
    mergedAt: null,
    mergedPr: null,
    mergedUrl: null,
    mergeActed: null,
    mergeBasis: null,
    mergeCheckedAt: null,
    createdAt: created,
    updatedAt: created,
  };
  await db.insert(workItems).values(item);
  await recordActivity(db, {
    workspaceId,
    workItemId: item.id,
    actorName: actor.name,
    kind: "create",
    body: `Created ${item.type}`,
  });
  return item;
}

export async function updateWorkItem(
  db: Db,
  workspaceId: string,
  itemId: string,
  actor: Actor,
  change: Fields,
  // Apart from change, which the app's request body fills: only a merge moves an item on a condition.
  merge?: { fields: MergeFields; onlyIf: SQL | undefined },
): Promise<WorkRow> {
  const item = await db
    .select()
    .from(workItems)
    .where(and(eq(workItems.id, itemId), eq(workItems.workspaceId, workspaceId)))
    .get();
  if (!item) throw new Error("Work item not found");
  validate(change);
  if (change.parentId) {
    if (change.parentId === item.id) throw new Error("Parent not found");
    await assertParent(db, workspaceId, change.parentId);
  }
  await assertAssignee(db, workspaceId, change.assigneeId);
  // Undefined leaves a column out, so what someone else saved since the item was read stays.
  const next = {
    title: change.title?.trim() || undefined,
    body: change.body ?? undefined,
    priority: change.priority || undefined,
    severity: change.severity || undefined,
    assigneeId: change.assigneeId,
    parentId: change.parentId === undefined ? undefined : change.parentId || null,
    type: change.type || undefined,
    ...givenStatus(change.status),
    ...merge?.fields,
  };
  const written = await db
    .update(workItems)
    .set(next)
    .where(and(eq(workItems.id, item.id), merge?.onlyIf))
    .returning()
    .get();
  if (!written) throw new WorkChanged("Work item changed");
  if (change.status && change.status !== item.status) {
    await recordActivity(db, {
      workspaceId,
      workItemId: item.id,
      actorName: actor.name,
      kind: "status",
      body: `Moved to ${change.status}`,
    });
  }
  if (change.assigneeId !== undefined && change.assigneeId !== item.assigneeId) {
    const assignee = change.assigneeId
      ? await db.select().from(users).where(eq(users.id, change.assigneeId)).get()
      : null;
    await recordActivity(db, {
      workspaceId,
      workItemId: item.id,
      actorName: actor.name,
      kind: "assign",
      body: assignee ? `Assigned to ${assignee.name}` : "Unassigned",
    });
    await notifyUser(db, {
      workspaceId,
      userId: change.assigneeId,
      title: "Assigned to you",
      body: item.title,
      href: `/app/work/${item.id}`,
    });
  }
  if (change.status === "blocked" && item.status !== "blocked") {
    await notifyUser(db, {
      workspaceId,
      userId: item.assigneeId || actor.userId,
      title: "Work blocked",
      body: item.title,
      href: `/app/work/${item.id}`,
    });
  }
  return written;
}
