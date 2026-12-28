import { sql } from "drizzle-orm";
import { workItems } from "../db/schema";
import { firstColumn } from "./columns";
import { now } from "./ids";

/**
 * What to write when someone gives an item a status. Taking a merged item out of built or released is a decision that
 * its merge mustn't undo, so the merge counts as used, and the time tells the merge check which others came before it.
 * It goes to `column` if that is one of its team's for this status. Else it stays in the column it is in when that has the
 * status, and goes to its team's first one when it doesn't. `teamId` is the team it gets with the status, if it gets one.
 * Worked out in the UPDATE, which sees a merge recorded or a column chosen just before.
 */
export function givenStatus(status: string, { column, teamId }: { column?: string; teamId?: string } = {}) {
  const team = teamId ?? workItems.teamId;
  const mergeActed = sql<string | null>`case
    when ${workItems.mergedAt} is null or ${workItems.status} = ${status} or ${workItems.mergeActed} is 'released' then ${workItems.mergeActed}
    when ${workItems.status} in ('built', 'released') then ${workItems.status}
    else ${workItems.mergeActed} end`;
  const mergeBasis = sql<string | null>`case
    when ${workItems.mergedAt} is not null and ${workItems.status} in ('built', 'released') and ${workItems.status} <> ${status} then ${String(now())}
    else ${workItems.mergeBasis} end`;
  const fits = (id: unknown) => sql`(SELECT id FROM board_columns WHERE id = ${id} AND team_id = ${team} AND status = ${status})`;
  const columnId = sql<string | null>`coalesce(
    ${fits(column ?? null)},
    ${fits(workItems.columnId)},
    ${firstColumn(team, status)})`;
  return { status, columnId, mergeActed, mergeBasis, updatedAt: now() };
}
