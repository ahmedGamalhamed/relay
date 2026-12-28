// Tickets that go to another team: one that is moved, or all of a team that is deleted. The number a ticket had is kept in
// former_numbers, so it still opens the ticket. A claim, the proof, the merge and the repo stay as they are.
import { and, eq, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../db";
import { activity, formerNumbers, repos, teamKeys, teamMembers, teams, workItems } from "../db/schema";
import { asRead, KEEPS_CHANGING, TRIES } from "./as-read";
import { firstColumn, landing, landingIn } from "./columns";
import { activityRow } from "./handoff";
import { now } from "./ids";
import { insertIf } from "./insert-if";
import { DELETED, isLive } from "./team-rows";
import { activityFor, findTeam, keyOfTicket, settleRepos, TO_BACKLOG, teamsOf, written, type Team } from "./teams";
import type { WorkRow } from "./work";

/** The numbers that tickets have now, to keep before they get others. `which` picks the tickets. */
const keepNumbers = (db: Db, which: SQL) =>
  db.insert(formerNumbers).select(sql`SELECT workspace_id, team_id, number, id FROM work_items WHERE number IS NOT NULL AND ${which}`);

/**
 * Moves a ticket to another team, in its first column of the ticket's status, and returns its new number. Written only
 * while the ticket is as it was read and the team is there with the same Triage, or else it is all read again.
 */
export async function moveToTeam(db: Db, { id }: Pick<WorkRow, "id">, { id: teamId }: Pick<Team, "id">, by: { name: string }): Promise<string> {
  for (let tries = 0; tries < TRIES; tries++) {
    const [[found], [team]] = await db.batch([
      db.select({ item: workItems, key: teamKeys.key, was: asRead(id).as("as_read") }).from(workItems).leftJoin(teamKeys, keyOfTicket).where(eq(workItems.id, id)),
      db
        .select({ name: teams.name, key: teamKeys.key, triage: teams.triage })
        .from(teams)
        .innerJoin(teamKeys, and(eq(teamKeys.teamId, teams.id), sql`${teamKeys.current} = 1`))
        .where(and(eq(teams.id, teamId), isLive)),
    ]);
    if (!found) throw new Error("Work item not found");
    if (!team) throw new Error("Team not found");
    const { item } = found;
    const before = written(found.key, item.number);
    if (item.teamId === teamId && before) return before;
    const status = landing(team, item.status);
    const still = sql`(${asRead(id)} IS ${found.was} AND EXISTS (SELECT 1 FROM teams WHERE id = ${teamId} AND ${isLive} AND triage = ${team.triage ? 1 : 0}))`;
    const number = sql<number>`(SELECT last_number FROM teams WHERE id = ${teamId})`;
    const line = sql<string>`${`Moved ${before ? `from ${before} ` : ""}to ${team.name} as ${team.key}-`} || (${number} + 1)`;
    const adds: BatchItem<"sqlite">[] = [keepNumbers(db, sql`id = ${id} AND ${still}`), insertIf(db, activity, { ...activityRow(item, by.name, "team", ""), body: line }, still)];
    if (status !== item.status) adds.push(insertIf(db, activity, activityRow(item, by.name, "status", TO_BACKLOG), still));
    const update = db
      .update(workItems)
      .set({ teamId, number, status, columnId: firstColumn(teamId, status), updatedAt: now() })
      .where(and(eq(workItems.id, id), still))
      .returning({ number: workItems.number });
    const writes = [...adds, db.update(teams).set({ lastNumber: sql`${teams.lastNumber} + 1` }).where(and(eq(teams.id, teamId), still)), update];
    const [saved] = ((await db.batch(writes as unknown as [typeof update])) as unknown as Array<Array<{ number: number }>>).at(-1)!;
    if (saved) return written(team.key, saved.number)!;
  }
  throw new Error(KEEPS_CHANGING);
}

/**
 * Deletes a team. Its tickets, in the order of their numbers, and its repos go to the team `moveTo`, a key or an id. All in one batch, and
 * only while both teams are there: two owners who delete each other's team at once would otherwise leave none. The row and
 * its keys stay for the old numbers. The tickets' updated_at stays, as the lists of finished ones go by it.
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
  // The team's tickets with the number each one gets.
  const moving = sql`(
    SELECT id, workspace_id, number AS old, (SELECT last_number FROM teams WHERE id = ${target.id}) + ROW_NUMBER() OVER (ORDER BY number, rowid) AS number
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
        .set({ teamId: target.id, number: sql`moving.number`, status, columnId: firstColumn(target.id, status) })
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
