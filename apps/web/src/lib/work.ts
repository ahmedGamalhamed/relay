import { and, eq, type SQL } from "drizzle-orm";
import { PRIORITIES, SEVERITIES, WORK_STATUSES, WORK_TYPES } from "@relay/shared";
import type { Db } from "../db";
import { activity, members, projects, users, workItems } from "../db/schema";
import { recordActivity } from "./activity";
import { landing } from "./columns";
import { activityRow, insertIf } from "./handoff";
import { id, now } from "./ids";
import { notifyUser } from "./notify";
import { insertNumbered, teamsOf, ticketFrom } from "./teams";
import { firstVerdict, setStatus, type By } from "./work-status";

export type WorkRow = typeof workItems.$inferSelect;
type MergeFields = Pick<WorkRow, "mergedAt" | "mergedPr" | "mergedUrl" | "mergeActed" | "mergeBasis" | "mergeCheckedAt">;
type Actor = By & { userId: string };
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

/**
 * For the app: a ticket with its number as people write it, and without what only the merge check needs, which would make
 * every check look like a change.
 */
export const publicWork = <T extends Omit<WorkRow, "number"> & { number: string | null }>({ mergeActed, mergeBasis, mergeCheckedAt, ...item }: T) => item;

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

/** The id of a parent that was given by its id, its number or a link to it. An empty one stays as it is. */
async function parentOf(db: Db, workspaceId: string, given: string | null | undefined) {
  if (!given) return given;
  const parentId = await ticketFrom(db, workspaceId, String(given));
  const parent = await db
    .select({ id: workItems.id })
    .from(workItems)
    .where(and(eq(workItems.id, parentId ?? ""), eq(workItems.workspaceId, workspaceId)))
    .get();
  if (!parent) throw new Error("Parent not found");
  return parent.id;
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
  const parentId = await parentOf(db, workspaceId, input.parentId);
  await assertAssignee(db, workspaceId, input.assigneeId);
  const [team] = await teamsOf(db, workspaceId);
  const created = now();
  // Triage holds what no person has looked at.
  const status = landing(team, input.status || (actor.type === "human" ? "backlog" : "inbox"));
  const item = {
    id: id("wrk"),
    workspaceId,
    projectId: project.id,
    parentId: parentId || null,
    type: input.type,
    title,
    body: input.body || "",
    status,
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
    teamId: team.id,
    repoChangedAt: null,
    ...firstVerdict(project, status, actor),
  };
  await insertNumbered(db, item);
  // Read again for the number and the column it got.
  const [, [saved]] = await db.batch([
    db.insert(activity).values(activityRow(item, actor.name, "create", `Created ${item.type}`)),
    db.select().from(workItems).where(eq(workItems.id, item.id)),
  ]);
  return saved;
}

export async function updateWorkItem(
  db: Db,
  workspaceId: string,
  itemId: string,
  actor: Actor,
  change: Fields,
  // Apart from change, which the app's request body fills: only a merge moves an item on a condition.
  merge?: { fields: MergeFields; onlyIf: SQL | undefined },
): Promise<{ status: string; says?: string }> {
  const item = await db
    .select()
    .from(workItems)
    .where(and(eq(workItems.id, itemId), eq(workItems.workspaceId, workspaceId)))
    .get();
  if (!item) throw new Error("Work item not found");
  validate(change);
  const parentId = await parentOf(db, workspaceId, change.parentId);
  if (parentId === item.id) throw new Error("Parent not found");
  await assertAssignee(db, workspaceId, change.assigneeId);
  // Undefined leaves a column out, so what someone else saved since the item was read stays.
  const fields = {
    title: change.title?.trim() || undefined,
    body: change.body ?? undefined,
    priority: change.priority || undefined,
    severity: change.severity || undefined,
    assigneeId: change.assigneeId,
    parentId: parentId === undefined ? undefined : parentId || null,
    type: change.type || undefined,
    ...merge?.fields,
  };
  const edited: { status: string; says?: string; was?: string } = change.status
    ? await setStatus(db, item, change.status, actor, {
        fields,
        onlyIf: merge?.onlyIf,
        also: (still, { status: from }, status) => ({
          adds: status === from ? [] : [insertIf(db, activity, activityRow(item, actor.name, "status", `Moved to ${status}`), still)],
        }),
      })
    : (await db.update(workItems).set({ ...fields, updatedAt: now() }).where(eq(workItems.id, item.id)).returning({ status: workItems.status }))[0];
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
  if (change.status === "blocked" && edited.was !== "blocked") {
    await notifyUser(db, {
      workspaceId,
      userId: item.assigneeId || actor.userId,
      title: "Work blocked",
      body: item.title,
      href: `/app/work/${item.id}`,
    });
  }
  return edited;
}
