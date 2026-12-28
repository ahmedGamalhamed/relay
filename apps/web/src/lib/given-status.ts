import { sql } from "drizzle-orm";
import { workItems } from "../db/schema";
import { firstColumn } from "./columns";
import { now } from "./ids";

/**
 * What to write when someone gives an item a status. Taking a merged item out of built or released is a decision that
 * its merge mustn't undo, so the merge counts as used, and the time tells the merge check which others came before it.
 * An item that is in a column of this status stays in it, and any other goes to its team's first one.
 * Worked out in the UPDATE, which sees a merge recorded or a column chosen just before.
 */
export function givenStatus(status: string) {
  const mergeActed = sql<string | null>`case
    when ${workItems.mergedAt} is null or ${workItems.status} = ${status} or ${workItems.mergeActed} is 'released' then ${workItems.mergeActed}
    when ${workItems.status} in ('built', 'released') then ${workItems.status}
    else ${workItems.mergeActed} end`;
  const mergeBasis = sql<string | null>`case
    when ${workItems.mergedAt} is not null and ${workItems.status} in ('built', 'released') and ${workItems.status} <> ${status} then ${String(now())}
    else ${workItems.mergeBasis} end`;
  const columnId = sql<string | null>`coalesce(
    (SELECT id FROM board_columns WHERE id = ${workItems.columnId} AND team_id = ${workItems.teamId} AND status = ${status}),
    ${firstColumn(workItems.teamId, status)})`;
  return { status, columnId, mergeActed, mergeBasis, updatedAt: now() };
}
