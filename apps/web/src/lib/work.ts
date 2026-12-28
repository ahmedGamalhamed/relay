import { and, count, eq, inArray, sql, type SQL } from "drizzle-orm";
import { COLUMN_NAMES, parseNumber, PRIORITIES, SEVERITIES, WORK_STATUSES, WORK_TYPES, type WorkStatus } from "@relay/shared";
import type { Db } from "../db";
import { activity, members, users, workItems } from "../db/schema";
import { recordActivity } from "./activity";
import { KEEPS_CHANGING, TRIES } from "./as-read";
import { findColumn, landing, type Column } from "./columns";
import { activityRow } from "./handoff";
import { id, now } from "./ids";
import { insertIf } from "./insert-if";
import { notifyUser } from "./notify";
import { moveToTeam } from "./team-moves";
import { findTeam, insertNumbered, teamsOf, ticketFrom, ticketId } from "./teams";
import { repoOf, setTicketRepo } from "./ticket-repo";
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
  repoId?: string | null; // null or empty for none
};
type Change = Fields & {
  team?: string; // a key or an id
  columnId?: string; // one of the team it is in, or goes to. One of another status is a change of status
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

/**
 * The workspace check for a query on one repo's or team's tickets. With the plus, SQLite can't look them up by workspace,
 * and so go through all of its tickets.
 */
export const alsoInWorkspace = (workspaceId: string) => sql`+${workItems.workspaceId} = ${workspaceId}`;

type Where = { repoId?: string; teamId?: string; type?: string };
const having = (workspaceId: string, statuses: readonly string[], { repoId, teamId, type }: Where) =>
  and(
    repoId === undefined && teamId === undefined ? eq(workItems.workspaceId, workspaceId) : alsoInWorkspace(workspaceId),
    repoId === undefined ? undefined : eq(workItems.repoId, repoId),
    teamId === undefined ? undefined : eq(workItems.teamId, teamId),
    inArray(workItems.status, statuses as string[]),
    type === undefined ? undefined : eq(workItems.type, type),
  );

/**
 * The tickets with one of these statuses, for the app's lists and the tools'. The statuses have to be given: finished
 * tickets only grow in number, and one that is read to be left out costs as much as one that is shown.
 */
export const readWork = (db: Db, workspaceId: string, statuses: readonly string[], where: Where = {}) =>
  db.select().from(workItems).where(having(workspaceId, statuses, where));

/** The ticket whose number was typed as a search, whatever its status. */
export async function searchedNumber(db: Db, workspaceId: string, query: string): Promise<WorkRow | undefined> {
  const found = parseNumber(query) && (await ticketId(db, workspaceId, query));
  return found ? db.select().from(workItems).where(and(eq(workItems.id, found), eq(workItems.workspaceId, workspaceId))).get() : undefined;
}

/** The order they were added in. With the plus, SQLite doesn't take an index that has this order but not the status. */
export const asAdded = sql`+${workItems}.rowid`;

/** How many there are, for each repo and status that has any. */
export const countWork = (db: Db, workspaceId: string, statuses: readonly string[], where: Where = {}) =>
  db
    .select({ repoId: workItems.repoId, status: workItems.status, many: count() })
    .from(workItems)
    .where(having(workspaceId, statuses, where))
    .groupBy(workItems.repoId, workItems.status);

/** All that countWork found, or those with one status. */
export const total = (counts: Array<{ status: string; many: number }>, status?: string) =>
  counts.reduce((sum, row) => (status === undefined || row.status === status ? sum + row.many : sum), 0);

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
  input: Fields & { type: string; title: string },
  // The ticket it follows. Apart from input, which the app's request body fills: only fileFollowUp has checked this.
  follows: Pick<WorkRow, "id" | "teamId"> | null = null,
): Promise<WorkRow> {
  if (!input.type) throw new Error(`Invalid type: ${input.type || "(none)"}. Use one of ${WORK_TYPES.join(", ")}`);
  validate(input);
  const title = String(input.title || "").trim();
  if (!title) throw new Error("Title is required");
  const repo = await repoOf(db, workspaceId, input.repoId);
  const parentId = await parentOf(db, workspaceId, input.parentId);
  await assertAssignee(db, workspaceId, input.assigneeId);
  const created = now();
  // Triage holds what no person has looked at.
  const status = input.status || (actor.type === "human" ? "backlog" : "inbox");
  const item = {
    id: id("wrk"),
    workspaceId,
    repoId: repo?.id ?? null,
    parentId: parentId || null,
    type: input.type,
    title,
    body: input.body || "",
    status,
    priority: input.priority || "medium",
    severity: input.severity || (input.type === "issue" ? "medium" : null),
    assigneeId: input.assigneeId || null,
    createdBy: actor.userId,
    followsId: follows?.id ?? null,
    mergedAt: null,
    mergedPr: null,
    mergedUrl: null,
    mergeActed: null,
    mergeBasis: null,
    mergeCheckedAt: null,
    createdAt: created,
    updatedAt: created,
    repoChangedAt: null,
    ...(await firstVerdict(db, workspaceId, repo, status, actor)),
  };
  // A follow-up is in the team of its ticket. One that is deleted in between takes no ticket, so then it is another.
  for (let tries = 1, number: number | null = null; number === null; tries++) {
    if (tries > TRIES) throw new Error(KEEPS_CHANGING);
    const teams = await teamsOf(db, workspaceId);
    const team = teams.find((one) => one.id === follows?.teamId) ?? teams[0];
    number = await insertNumbered(db, { ...item, status: landing(team, status), teamId: team.id });
  }
  // Read again for the number, the status and the column it got.
  const [, [saved]] = await db.batch([
    db.insert(activity).values(activityRow(item, actor.name, "create", `Created ${item.type}`)),
    db.select().from(workItems).where(eq(workItems.id, item.id)),
  ]);
  return saved;
}

/**
 * Puts a ticket in another column of the status it has, with no new verdict and no effect on its merges. False, with
 * nothing written, when it doesn't have that status or isn't in that team any more, or when the column is gone.
 */
async function putInColumn(db: Db, item: WorkRow, column: Column, actor: Actor): Promise<boolean> {
  const fits = sql`id = ${item.id} AND team_id = ${column.teamId} AND status = ${column.status} AND EXISTS (SELECT 1 FROM board_columns WHERE id = ${column.id})`;
  const elsewhere = sql`EXISTS (SELECT 1 FROM work_items WHERE ${fits} AND column_id IS NOT ${column.id})`;
  const [, put] = await db.batch([
    insertIf(db, activity, activityRow(item, actor.name, "column", `Moved to ${column.name}`), elsewhere),
    db.update(workItems).set({ columnId: column.id, updatedAt: now() }).where(fits).returning({ id: workItems.id }),
  ]);
  return put.length > 0;
}

export async function updateWorkItem(
  db: Db,
  workspaceId: string,
  itemId: string,
  actor: Actor,
  change: Change,
  // Apart from change, which the app's request body fills: only a merge moves an item on a condition.
  merge?: { fields: MergeFields; onlyIf: SQL | undefined },
): Promise<{ status: string; says?: string; number?: string }> {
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
  const repo = change.repoId === undefined ? undefined : await repoOf(db, workspaceId, change.repoId);
  const team = change.team ? await findTeam(db, workspaceId, String(change.team)) : undefined;
  const column = change.columnId ? await findColumn(db, workspaceId, String(change.columnId)) : undefined;
  if (column && column.teamId !== (team?.id ?? item.teamId)) throw new Error("Invalid column: it belongs to another team");
  if (column && change.status && column.status !== change.status) throw new Error(`Invalid column: ${column.name} isn't a column for ${change.status}`);
  const number = team && (await moveToTeam(db, item, team, actor));
  // Of the ticket's own status, a column is only another place for it. Else the ticket gets the column's status.
  const status = column && !change.status && !(await putInColumn(db, item, column, actor)) ? column.status : change.status;
  // First, as an agent can be refused this. With a status it is written together with that.
  if (repo !== undefined && !status) await setTicketRepo(db, item, repo?.id ?? null, actor);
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
  const edited: { status: string; says?: string; was?: string } = status
    ? await setStatus(db, item, status, actor, {
        fields,
        column: column?.id,
        repo,
        onlyIf: merge?.onlyIf,
        also: (still, { status: from }, status) => ({
          adds: status === from ? [] : [insertIf(db, activity, activityRow(item, actor.name, "status", `Moved to ${COLUMN_NAMES[status as WorkStatus].toLowerCase()}`), still)],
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
  if (status === "blocked" && edited.was !== "blocked") {
    await notifyUser(db, {
      workspaceId,
      userId: item.assigneeId || actor.userId,
      title: "Work blocked",
      body: item.title,
      href: `/app/work/${item.id}`,
    });
  }
  return { ...edited, number };
}
