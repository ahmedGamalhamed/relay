// Each team's columns. A ticket's column always has the ticket's status, so whatever writes the one writes the other.
import { and, asc, eq, getTableColumns, inArray, sql, type SQLWrapper } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { COLUMN_NAMES, WORK_STATUSES, type WorkStatus } from "@relay/shared";
import type { Db } from "../db";
import { boardColumns, teams, workItems } from "../db/schema";
import { id } from "./ids";
import { insertIf } from "./insert-if";
import { toTop } from "./place";
import { isConflict } from "./repo-conflict";
import { assertFlag, assertPlace, isLive, putAt, readName } from "./team-rows";
import type { Team } from "./teams";

export type Column = { id: string; teamId: string; name: string; status: WorkStatus; position: number; hidden: boolean };

const { workspaceId: _, ...fields } = getTableColumns(boardColumns);

/** The columns of a workspace's teams, or of one team, for a batch. Those of one status are in the team's own order. */
export function readColumns(db: Db, workspaceId: string, teamId?: string) {
  // By team, as the table has no index on the workspace.
  const itsTeams = db.select({ id: teams.id }).from(teams).where(and(eq(teams.workspaceId, workspaceId), isLive));
  return db
    .select(fields)
    .from(boardColumns)
    .where(teamId === undefined ? inArray(boardColumns.teamId, itsTeams) : and(eq(boardColumns.teamId, teamId), eq(boardColumns.workspaceId, workspaceId)))
    .orderBy(asc(boardColumns.position), asc(boardColumns.id));
}

/** The same, by status and then by the team's own order. */
export async function columnsOf(db: Db, workspaceId: string, teamId?: string): Promise<Column[]> {
  const found = (await readColumns(db, workspaceId, teamId)) as Column[];
  return found.sort((a, b) => WORK_STATUSES.indexOf(a.status) - WORK_STATUSES.indexOf(b.status));
}

/**
 * The column to show a ticket in, from those that columnsOf gave. A Worker from before columns writes only the status, so
 * where the stored column has another one, it is the first of the ticket's status.
 */
export function columnOf(item: { columnId: string | null; status: string; teamId: string | null }, columns: Column[]): Column | undefined {
  const fits = columns.filter((column) => column.teamId === item.teamId && column.status === item.status);
  return fits.find((column) => column.id === item.columnId) ?? fits[0];
}

/** The id of a team's first column of a status, for use in a write. PLACE_WORK in migrate.ts picks the same one. */
export const firstColumn = (teamId: SQLWrapper | string, status: SQLWrapper | string) =>
  sql<string | null>`(SELECT id FROM board_columns WHERE team_id = ${teamId} AND status = ${status} ORDER BY position, id LIMIT 1)`;

/** The same, or `chosen` when that is a column of the team with this status by then. */
export const columnFor = (chosen: SQLWrapper | string | null | undefined, teamId: SQLWrapper | string, status: SQLWrapper | string) =>
  sql<string | null>`coalesce((SELECT id FROM board_columns WHERE id = ${chosen ?? null} AND team_id = ${teamId} AND status = ${status}), ${firstColumn(teamId, status)})`;

/** The id of the column that a ticket shows in, as columnOf finds it, for a query on tickets. */
export const shownColumn = columnFor(workItems.columnId, workItems.teamId, workItems.status);

/** What a reply to an agent says of a ticket's column: its name, when that isn't what its status is called anyway. */
export function columnInReply(item: Parameters<typeof columnOf>[0], columns: Column[]): { column?: string } {
  const name = columnOf(item, columns)?.name;
  return name && name !== COLUMN_NAMES[item.status as WorkStatus] ? { column: name } : {};
}

/** The status that a ticket of this team really gets. Without triage, what is sent there goes to Backlog. */
export const landing = (team: Pick<Team, "triage">, status: string) => (status === "inbox" && !team.triage ? "backlog" : status);

/** The same, worked out in a write from the team's row. */
export const landingIn = (triage: SQLWrapper, status: SQLWrapper | string) => sql<string>`CASE WHEN ${status} = 'inbox' AND NOT ${triage} THEN 'backlog' ELSE ${status} END`;

const NOT_FOUND = "Column not found";

/** The workspace's column with this id, unless its team is deleted. */
export async function findColumn(db: Db, workspaceId: string, columnId: string): Promise<Column> {
  const found = await db
    .select(fields)
    .from(boardColumns)
    .innerJoin(teams, and(eq(teams.id, boardColumns.teamId), isLive))
    .where(and(eq(boardColumns.id, columnId), eq(boardColumns.workspaceId, workspaceId)))
    .get();
  if (!found) throw new Error(NOT_FOUND);
  return found as Column;
}

const inUse = (name: string) => new Error(`Invalid name: this team has a column called ${name} already`);

/** Agents find a column by its name, in any case, so it can't be another one's or say another status. */
function assertFree(name: string, status: string, others: Array<{ name: string }>) {
  const same = (word: string) => word.toLowerCase() === name.toLowerCase();
  if (WORK_STATUSES.some((other) => other !== status && (same(other) || same(COLUMN_NAMES[other])))) {
    throw new Error(`Invalid name: ${name} is the word for another status`);
  }
  if (others.some((other) => same(other.name))) throw inUse(name);
}

/** Runs a write that gives a column this name, which another one can take at the same moment. */
async function named<T>(name: string | undefined, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    throw name !== undefined && isConflict(error, "board_columns.name") ? inUse(name) : error;
  }
}

const inTeam = (db: Db, teamId: string) => db.select({ id: boardColumns.id, name: boardColumns.name }).from(boardColumns).where(eq(boardColumns.teamId, teamId));
const sameStatus = ({ teamId, status }: Pick<Column, "teamId" | "status">) => sql`team_id = ${teamId} AND status = ${status}`;

/** Adds a column to a team, after its others of that status. */
export async function addColumn(db: Db, teamId: string, given: { name: string; status: string }): Promise<Column> {
  const status = WORK_STATUSES.find((one) => one === given.status);
  if (!status) throw new Error(`Invalid status: ${given.status || "(none)"}. Use one of ${WORK_STATUSES.join(", ")}`);
  const name = readName(given.name);
  assertFree(name, status, await inTeam(db, teamId));
  const row = {
    id: id("col"),
    workspaceId: sql<string>`${teams.workspaceId}`,
    teamId,
    name,
    status,
    position: sql<number>`(SELECT coalesce(max(position) + 1, 0) FROM board_columns WHERE ${sameStatus({ teamId, status })})`,
    hidden: sql<boolean>`0`,
  };
  const [added] = await named(name, () => insertIf(db, boardColumns, row, and(eq(teams.id, teamId), isLive)!, teams).returning(fields));
  if (!added) throw new Error("Team not found");
  return added as Column;
}

/** Changes a column. What is left out stays. `position` is its place among the team's columns of its status, from 0. */
export async function updateColumn(db: Db, columnId: string, change: { name?: string; position?: number; hidden?: boolean }): Promise<Column> {
  const name = change.name === undefined ? undefined : readName(change.name);
  if (change.position !== undefined) assertPlace(change.position);
  if (change.hidden !== undefined) assertFlag("hidden", change.hidden);
  const read = db.select(fields).from(boardColumns).where(eq(boardColumns.id, columnId));
  const column = (await read.get()) as Column | undefined;
  if (!column) throw new Error(NOT_FOUND);
  if (name !== undefined) assertFree(name, column.status, (await inTeam(db, column.teamId)).filter((other) => other.id !== columnId));
  const writes: BatchItem<"sqlite">[] = [];
  if (name !== undefined || change.hidden !== undefined) {
    writes.push(db.update(boardColumns).set({ name, hidden: change.hidden }).where(eq(boardColumns.id, columnId)));
  }
  if (change.position !== undefined) writes.push(putAt(db, boardColumns, columnId, change.position, sameStatus(column)));
  const saved = (await named(name, () => db.batch([...writes, read] as unknown as [typeof read]))).at(-1)![0];
  if (!saved) throw new Error(NOT_FOUND);
  return saved as Column;
}

/**
 * Deletes a column. Its tickets go to the top of the next one of its status, or of the one before it when it was the last.
 * The only one of a status stays. That is checked in the write too, as another one can be deleted at the same moment.
 */
export async function deleteColumn(db: Db, columnId: string): Promise<void> {
  const it = sql`(SELECT position, id FROM board_columns WHERE id = ${columnId})`;
  const column = await db.select().from(boardColumns).where(eq(boardColumns.id, columnId)).get();
  if (!column) throw new Error(NOT_FOUND);
  const others = sql`SELECT id FROM board_columns WHERE ${sameStatus(column as Column)} AND id <> ${columnId}`;
  const next = sql<string>`coalesce(
    (${others} AND (position, id) > ${it} ORDER BY position, id LIMIT 1),
    (${others} ORDER BY position DESC, id DESC LIMIT 1))`;
  const its = and(eq(workItems.teamId, column.teamId), eq(workItems.status, column.status), eq(workItems.columnId, columnId), sql`EXISTS (${others})`)!;
  const [, [gone]] = await db.batch([
    db.update(workItems).set({ columnId: next, place: sql`moving.place` }).from(toTop(its)).where(eq(workItems.id, sql`moving.id`)),
    db.delete(boardColumns).where(and(eq(boardColumns.id, columnId), sql`EXISTS (${others})`)).returning({ id: boardColumns.id }),
  ]);
  if (gone) return;
  const stays = await db.select({ id: boardColumns.id }).from(boardColumns).where(eq(boardColumns.id, columnId)).get();
  throw new Error(stays ? "Invalid column: every status keeps at least one. Hide it instead" : NOT_FOUND);
}
