// Writing a ticket only while it is still as it was read. Another call can change it in between, and then it is read again.
import { sql } from "drizzle-orm";

/** All that a change of status, repo or team is decided from and that another call can change, for a query on tickets. */
export const decidedFrom = sql<string>`json_array(work_items.status, work_items.proof, work_items.project_id, work_items.repo_changed_at, work_items.team_id,
  (SELECT triage FROM teams WHERE id = work_items.team_id),
  (SELECT id || ' ' || status FROM sessions WHERE workspace_id = work_items.workspace_id AND work_item_id = work_items.id
    ORDER BY started_at DESC, rowid DESC LIMIT 1),
  (SELECT max(status_check_at) FROM agent_runs WHERE work_item_id = work_items.id))`;

/** The same of one ticket, for a write that depends on it. */
export const asRead = (workItemId: string) => sql<string>`(SELECT ${decidedFrom} FROM work_items WHERE id = ${workItemId})`;

export const TRIES = 5;
export const KEEPS_CHANGING = "Nothing was saved: this task kept changing at the same moment. Look at it again, then try again.";
