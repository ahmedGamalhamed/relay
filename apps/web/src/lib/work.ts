import { and, count, eq, inArray, sql, type SQL } from "drizzle-orm";
import { COLUMN_NAMES, parseNumber, PRIORITIES, SEVERITIES, WORK_STATUSES, WORK_TYPES, type WorkStatus } from "@relay/shared";
import type { Db } from "../db";
import { activity, members, users, workItems } from "../db/schema";
import { KEEPS_CHANGING, TRIES } from "./as-read";
import { findColumn, landing, type Column } from "./columns";
import { activityRow } from "./handoff";
import { id, now } from "./ids";
import { insertIf } from "./insert-if";
import { notifyUser } from "./notify";
import { isConflict } from "./repo-conflict";
import { placeTicket } from "./placement";
import { findTeam, insertNumbered, ticketFrom, ticketId, type Team } from "./teams";
import { changeTicket } from "./ticket-change";
import { repoOf } from "./ticket-repo";
import type { RepoRow } from "./repos";
import { firstVerdict, setStatus, type By, type Change as Columns, type Left, type Task } from "./work-status";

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
/** `team` and `repoId` can be any way to name one. What they leave out, placeTicket decides. */
type New = Fields & {
  type: string;
  title: string;
  team?: string;
  columnId?: string; // the column it is added from. It says which team and status, unless those are given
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

/** For a query on one team's tickets. With the plus, SQLite can't look up every ticket without a repo, of all customers. */
export const noRepo = sql`+${workItems.repoId} IS NULL`;

export type Where = { repoId?: string | null; teamId?: string; type?: string }; // null for tickets without a repo, which needs a team
/** The condition for the tickets with one of these statuses. SQLite finds them by an index on the repo or the team, and the status. */
export const having = (workspaceId: string, statuses: readonly string[], { repoId, teamId, type }: Where) =>
  and(
    repoId === undefined && teamId === undefined ? eq(workItems.workspaceId, workspaceId) : alsoInWorkspace(workspaceId),
    repoId === undefined ? undefined : repoId === null ? noRepo : eq(workItems.repoId, repoId),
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

/** How many there are, for each repo, team, status and column that has any. */
export const countWork = (db: Db, workspaceId: string, statuses: readonly string[], where: Where = {}) =>
  db
    .select({ repoId: workItems.repoId, teamId: workItems.teamId, status: workItems.status, columnId: workItems.columnId, many: count() })
    .from(workItems)
    .where(having(workspaceId, statuses, where))
    .groupBy(workItems.repoId, workItems.teamId, workItems.status, workItems.columnId);

/** All that countWork found, or those with one status. */
export const total = (counts: Array<{ status: string; many: number }>, status?: string) =>
  counts.reduce((sum, row) => (status === undefined || row.status === status ? sum + row.many : sum), 0);

/** The same by repo or by team, without those that have none. */
export const totalBy = (counts: Array<{ repoId: string | null; teamId: string | null; many: number }>, by: "repoId" | "teamId") =>
  counts.reduce<Record<string, number>>((sums, { [by]: id, many }) => (id ? { ...sums, [id]: (sums[id] ?? 0) + many } : sums), {});

/** The member of the workspace that a ticket is given to. Null for nobody. */
export async function findAssignee(db: Db, workspaceId: string, userId: string | null | undefined): Promise<{ name: string } | null> {
  if (!userId) return null;
  const member = await db
    .select({ name: users.name })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, userId)))
    .get();
  if (!member) throw new Error("Assignee not found");
  return member;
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

function assertTeamOf(column: Column, teamId: string | null) {
  if (column.teamId !== teamId) throw new Error("Invalid column: it belongs to another team");
}

export function assertStatusOf(column: Column, status: string) {
  if (column.status !== status) throw new Error(`Invalid column: ${column.name} isn't a column for ${status}`);
}

/**
 * The ticket that this person already made with this id in this workspace, when a request comes again as its answer got
 * lost. Null for an id that is new. A ticket that isn't theirs is refused in the same words as an id that is none.
 */
async function madeWith(db: Db, workspaceId: string, userId: Actor["userId"], given: unknown): Promise<WorkRow | null> {
  const invalid = () => new Error("Invalid id: a new ticket needs a new one");
  if (typeof given !== "string" || !/^wrk_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(given)) throw invalid();
  const there = await db.select().from(workItems).where(eq(workItems.id, given)).get();
  if (there && (there.workspaceId !== workspaceId || !userId || there.createdBy !== userId)) throw invalid();
  return there ?? null;
}

export async function createWorkItem(
  db: Db,
  workspaceId: string,
  actor: Actor,
  input: New,
  // The ticket it follows. Apart from input, which the app's request body fills: only fileFollowUp sets this.
  followsId: string | null = null,
  // The id that the app made for it, also apart from input. Without one it gets one here.
  givenId?: unknown,
): Promise<WorkRow> {
  const before = givenId === undefined ? null : await madeWith(db, workspaceId, actor.userId, givenId);
  if (before) return before;
  if (!input.type) throw new Error(`Invalid type: ${input.type || "(none)"}. Use one of ${WORK_TYPES.join(", ")}`);
  validate(input);
  const title = String(input.title || "").trim();
  if (!title) throw new Error("Title is required");
  const parentId = await parentOf(db, workspaceId, input.parentId);
  await findAssignee(db, workspaceId, input.assigneeId);
  const column = input.columnId ? await findColumn(db, workspaceId, String(input.columnId)) : undefined;
  if (column && input.status) assertStatusOf(column, input.status);
  const created = now();
  // Triage holds what no person has looked at.
  const status = input.status || column?.status || (actor.type === "human" ? "backlog" : "inbox");
  const item = {
    id: givenId === undefined ? id("wrk") : (givenId as string),
    workspaceId,
    parentId: parentId || null,
    type: input.type,
    title,
    body: input.body || "",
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
    repoChangedAt: null,
    columnId: column?.id,
  };
  const place = {
    team: input.team ? String(input.team) : column?.teamId,
    repo: input.repoId ? String(input.repoId) : undefined,
    followsId: followsId ?? undefined,
    parentId: parentId || undefined,
  };
  // A team that is deleted in between takes no ticket, so then it is placed again.
  for (let tries = 1, number: number | null = null; number === null; tries++) {
    if (tries > TRIES) throw new Error(KEEPS_CHANGING);
    const { team, repo } = await placeTicket(db, workspaceId, place);
    if (column) assertTeamOf(column, team.id);
    const verdict = await firstVerdict(db, workspaceId, repo, status, actor);
    try {
      number = await insertNumbered(db, { ...item, ...verdict, repoId: repo?.id ?? null, status: landing(team, status), teamId: team.id });
    } catch (error) {
      // The same request was quicker the other time. This one saved nothing, and used no number.
      const made = isConflict(error, "work_items.id") && (await madeWith(db, workspaceId, actor.userId, item.id));
      if (made) return made;
      throw error;
    }
  }
  // Read again for the number, the status and the column it got.
  const [, [saved]] = await db.batch([
    db.insert(activity).values(activityRow(item, actor.name, "create", `Created ${item.type}`)),
    db.select().from(workItems).where(eq(workItems.id, item.id)),
  ]);
  return saved;
}

/** What the history says of a change of status. */
export const movedTo = (status: string) => `Moved to ${COLUMN_NAMES[status as WorkStatus].toLowerCase()}`;

type Saving = {
  status?: string; // left out, the ticket keeps its own, unless `column` has another one
  team?: Pick<Team, "id">;
  repo?: RepoRow | null; // null takes it out of its repo
  column?: Column;
  place?: number; // its place in that column, from placeFor
  fields: Columns;
  assignee?: { name: string } | null; // who `fields.assigneeId` is, for the history
  blockedReason?: string;
  onlyIf?: SQL; // one more condition on the ticket for writing it. When it doesn't hold, this throws WorkChanged
  read?: Task; // as setStatus takes it
};

/** Saves a change to a ticket and its lines in the history, at once or not at all. What it names is looked up already, and nobody is told. */
export async function saveChange(
  db: Db,
  item: WorkRow,
  { status, team, repo, column, place, fields, assignee, blockedReason, onlyIf, read }: Saving,
  by: By,
): Promise<{ status: string; says?: string; was?: string; number?: string; left?: Left }> {
  const assigned = (still: SQL) => {
    if (fields.assigneeId === undefined || fields.assigneeId === item.assigneeId) return [];
    return [insertIf(db, activity, activityRow(item, by.name, "assign", assignee ? `Assigned to ${assignee.name}` : "Unassigned"), still)];
  };
  if (!status) {
    const edited = await changeTicket(db, item, { team, repo, column, place, fields, onlyIf, also: assigned }, by);
    if (edited) return edited;
  }
  // A column of the status it has is only another place for it. With any other it gets that column's status.
  return setStatus(db, item, status ?? column!.status, by, {
    fields,
    column: column?.id,
    place,
    blockedReason,
    team,
    repo,
    onlyIf,
    read,
    also: (still, { status: from }, status, at) => ({
      adds: [
        ...(status === from ? [] : [insertIf(db, activity, { ...activityRow(item, by.name, "status", movedTo(status)), createdAt: at }, still)]),
        ...assigned(still),
      ],
    }),
  });
}

/** Changes a ticket. All that the call asks for is saved at once, or nothing is: an agent can be refused a status or a repo. */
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
  for (const field of ["title", "body"] as const) {
    if (typeof (change[field] ?? "") !== "string") throw new Error(`Invalid ${field}: it has to be text`);
  }
  const parentId = await parentOf(db, workspaceId, change.parentId);
  if (parentId === item.id) throw new Error("Parent not found");
  const assignee = await findAssignee(db, workspaceId, change.assigneeId);
  const repo = change.repoId === undefined ? undefined : await repoOf(db, workspaceId, change.repoId);
  const team = change.team ? await findTeam(db, workspaceId, String(change.team)) : undefined;
  const column = change.columnId ? await findColumn(db, workspaceId, String(change.columnId)) : undefined;
  if (column) assertTeamOf(column, team?.id ?? item.teamId);
  if (column && change.status) assertStatusOf(column, change.status);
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
  const edited = await saveChange(db, item, { status: change.status, team, repo, column, fields, assignee, onlyIf: merge?.onlyIf }, actor);
  if (change.assigneeId !== undefined && change.assigneeId !== item.assigneeId) {
    await notifyUser(db, {
      workspaceId,
      userId: change.assigneeId,
      title: "Assigned to you",
      body: item.title,
      href: `/app/work/${item.id}`,
    });
  }
  if (edited.was !== undefined && edited.status === "blocked" && edited.was !== "blocked") {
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
