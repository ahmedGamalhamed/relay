// Writing a ticket only while it is still as it was read. Another call can change it in between, and then it is read again.
import { sql } from "drizzle-orm";

/** All that a change of status, repo or team is decided from and that another call can change. */
export const asRead = (workItemId: string) => sql<string>`(
  SELECT json_array(status, proof, project_id, repo_changed_at, team_id, (SELECT triage FROM teams WHERE id = work_items.team_id),
    (SELECT id || ' ' || status FROM sessions WHERE workspace_id = work_items.workspace_id AND work_item_id = work_items.id
      ORDER BY started_at DESC, rowid DESC LIMIT 1),
    (SELECT max(status_check_at) FROM agent_runs WHERE work_item_id = work_items.id))
  FROM work_items WHERE id = ${workItemId})`;

export const TRIES = 5;
export const KEEPS_CHANGING = "Nothing was saved: this task kept changing at the same moment. Look at it again, then try again.";
