// Each team's columns. A ticket's column always has the ticket's status, so whatever writes the one writes the other.
import { and, asc, eq, getTableColumns, sql, type SQLWrapper } from "drizzle-orm";
import { WORK_STATUSES, type WorkStatus } from "@relay/shared";
import type { Db } from "../db";
import { boardColumns } from "../db/schema";
import type { Team } from "./teams";

export type Column = { id: string; teamId: string; name: string; status: WorkStatus; position: number; hidden: boolean };

/** The columns of a workspace's teams, or of one team, by status and then by the team's own order. */
export async function columnsOf(db: Db, workspaceId: string, teamId?: string): Promise<Column[]> {
  const { workspaceId: _, ...fields } = getTableColumns(boardColumns);
  const found = (await db
    .select(fields)
    .from(boardColumns)
    .where(and(eq(boardColumns.workspaceId, workspaceId), teamId === undefined ? undefined : eq(boardColumns.teamId, teamId)))
    .orderBy(asc(boardColumns.position), asc(boardColumns.id))) as Column[];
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
export const firstColumn = (teamId: SQLWrapper | string, status: string) =>
  sql<string | null>`(SELECT id FROM board_columns WHERE team_id = ${teamId} AND status = ${status} ORDER BY position, id LIMIT 1)`;

/** The status that a ticket of this team really gets. Without triage, what is sent there goes to Backlog. */
export const landing = (team: Pick<Team, "triage">, status: string) => (status === "inbox" && !team.triage ? "backlog" : status);
