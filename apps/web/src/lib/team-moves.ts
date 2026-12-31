// Tickets that go to another team: one that is moved, or all of a team that is deleted. The number a ticket had is kept in
// former_numbers, so it still opens the ticket. A claim, the proof, the merge and the repo stay as they are.
import { and, eq, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../db";
import { activity, formerNumbers, repos, teamKeys, teamMembers, teams, workItems } from "../db/schema";
import { firstColumn, landingIn } from "./columns";
import { activityRow } from "./handoff";
import { insertIf } from "./insert-if";
import { topInOrder } from "./place";
import { DELETED, isLive } from "./team-rows";
import { activityFor, findTeam, settleRepos, TO_BACKLOG, teamsOf, written, type Team } from "./teams";
import type { WorkRow } from "./work";

/** The numbers that tickets have now, to keep before they get others. `which` picks the tickets. */
const keepNumbers = (db: Db, which: SQL) =>
  db.insert(formerNumbers).select(sql`SELECT workspace_id, team_id, number, id FROM work_items WHERE number IS NOT NULL AND ${which}`);

/** The team a ticket goes to, for a batch that reads both. Nothing if it is deleted, or for no id. */
export const teamToGoTo = (db: Db, teamId: string | undefined) =>
  db
    .select({ id: teams.id, name: teams.name, key: teamKeys.key, triage: teams.triage })
    .from(teams)
    .innerJoin(teamKeys, and(eq(teamKeys.teamId, teams.id), sql`${teamKeys.current} = 1`))
    .where(and(eq(teams.id, sql`${teamId ?? null}`), isLive));

/** The key of the ticket's own team, for a query on tickets. */
export const ownKey = sql<string | null>`(SELECT key FROM team_keys WHERE team_id = work_items.team_id AND current = 1)`.as("own_key");

/**
 * What to write when a ticket goes to another team. Null when it is there already. The caller gives it a column there, and
 * the status that `landing` gives by the new team. All of it only while `holds`: the team is there with the same Triage.
 */
export function teamChange(db: Db, item: WorkRow, key: string | null, team: Pick<Team, "id" | "name" | "key" | "triage">, by: { name: string }) {
  const before = written(key, item.number);
  if (item.teamId === team.id && before) return null;
  const number = sql<number>`(SELECT last_number FROM teams WHERE id = ${team.id})`;
  const line = sql<string>`${`Moved ${before ? `from ${before} ` : ""}to ${team.name} as ${team.key}-`} || (${number} + 1)`;
  return {
    set: { teamId: team.id, number },
    holds: sql`EXISTS (SELECT 1 FROM teams WHERE id = ${team.id} AND ${isLive} AND triage = ${team.triage ? 1 : 0})`,
    // Before that write, which takes the number that the last of these counts up to.
    adds: (still: SQL): BatchItem<"sqlite">[] => [
      keepNumbers(db, sql`id = ${item.id} AND ${still}`),
      insertIf(db, activity, { ...activityRow(item, by.name, "team", ""), body: line }, still),
      db.update(teams).set({ lastNumber: sql`${teams.lastNumber} + 1` }).where(and(eq(teams.id, team.id), still)),
    ],
  };
}

/**
 * Deletes a team. Its tickets, in the order of their numbers, and its repos go to the team `moveTo`, a key or an id. All
 * in one batch, and only while both teams are there: two owners who delete each other's team at once would otherwise leave
 * none. The row and its keys stay for the old numbers. The tickets' updated_at stays, as the lists of finished ones go by it.
 */
export async function deleteTeam(db: Db, workspaceId: string, teamId: string, moveTo: string, by: { name: string }): Promise<void> {
  const found = await teamsOf(db, workspaceId);
  const team = found.find((one) => one.id === teamId);
  if (!team) throw new Error("Team not found");
  if (found.length === 1) throw new Error("Invalid team: a workspace keeps at least one team");
  if (!moveTo) throw new Error("Invalid moveTo: say which team its tickets go to");
  const target = await findTeam(db, workspaceId, moveTo);
  if (target.id === teamId) throw new Error("Invalid moveTo: choose another team than the one to delete");

  const both = sql`(SELECT count(*) FROM teams WHERE id IN (${teamId}, ${target.id}) AND ${isLive}) = 2`;
  const triage = sql`(SELECT triage FROM teams WHERE id = ${target.id})`;
  const status = landingIn(triage, sql`work_items.status`);
  // The team's tickets with the number and the place each one gets.
  const moving = sql`(
    SELECT id, workspace_id, number AS old, ${topInOrder(status)} AS place, (SELECT last_number FROM teams WHERE id = ${target.id}) + ROW_NUMBER() OVER (ORDER BY number, rowid) AS number
    FROM work_items WHERE team_id = ${teamId}
  ) AS moving`;
  const line = sql`'Moved ' || CASE WHEN old IS NULL THEN '' ELSE ${`from ${team.key}-`} || old || ' ' END || ${`to ${target.name} as ${target.key}-`} || number`;
  const [deleted] = (
    await db.batch([
      keepNumbers(db, sql`team_id = ${teamId} AND ${both}`),
      activityFor(db, by, "team", line, sql`FROM ${moving} WHERE ${both}`),
      activityFor(db, by, "status", sql`${TO_BACKLOG}`, sql`FROM work_items WHERE team_id = ${teamId} AND status = 'inbox' AND NOT ${triage} AND ${both}`),
      db
        .update(workItems)
        .set({ teamId: target.id, number: sql`moving.number`, status, columnId: firstColumn(target.id, status), place: sql`moving.place` })
        .from(moving)
        .where(and(eq(workItems.id, sql`moving.id`), both)),
      db
        .update(teams)
        .set({ lastNumber: sql`max(${teams.lastNumber}, coalesce((SELECT max(number) FROM work_items WHERE team_id = ${target.id}), 0))` })
        .where(and(eq(teams.id, target.id), both)),
      settleRepos(db, workspaceId),
      db.update(repos).set({ teamId: target.id }).where(and(eq(repos.workspaceId, workspaceId), eq(repos.teamId, teamId), both)),
      db.update(teamKeys).set({ current: false }).where(and(eq(teamKeys.teamId, teamId), eq(teamKeys.workspaceId, workspaceId), sql`${teamKeys.current} = 1`, both)),
      db.delete(teamMembers).where(and(eq(teamMembers.teamId, teamId), both)),
      db.update(teams).set({ position: DELETED }).where(and(eq(teams.id, teamId), both)).returning({ id: teams.id }),
    ])
  ).at(-1) as Array<{ id: string }>;
  // Another delete came first. What is left says why this one can't go on.
  if (!deleted) return deleteTeam(db, workspaceId, teamId, moveTo, by);
}
