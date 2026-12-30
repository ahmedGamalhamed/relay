// Empties a workspace. It keeps its people, invites, agent tokens and subscription, and what it sent to the requests board.
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { Db } from "../db";
import {
  activity,
  agentRuns,
  boardColumns,
  checkpoints,
  comments,
  contextPages,
  formerNumbers,
  handoffs,
  members,
  notes,
  notifications,
  repos,
  revisions,
  rules,
  runChecks,
  sessions,
  teamKeys,
  teamMembers,
  teams,
  topics,
  workItems,
  workspaces,
} from "../db/schema";
import { firstTeamWrites } from "./teams";

// `sessions` are agents' claims on tickets, not sign-ins. The tickets come last: comments and handoffs are found by them.
const WIPED = [
  activity, agentRuns, runChecks, checkpoints, sessions, notes, topics, contextPages, rules, revisions, notifications,
  repos, teamKeys, teamMembers, boardColumns, formerNumbers, workItems,
];

/** All in one batch, so it happens completely or not at all. `name` has to be the workspace's own, as a check on slips. */
export async function wipeWorkspace(db: Db, workspaceId: string, name: unknown): Promise<void> {
  const [[workspace], people] = await db.batch([
    db.select().from(workspaces).where(eq(workspaces.id, workspaceId)),
    db.select({ userId: members.userId }).from(members).where(eq(members.workspaceId, workspaceId)),
  ]);
  if (!workspace) throw new Error("Workspace not found");
  if (typeof name !== "string" || name.trim() !== workspace.name.trim()) throw new Error("Invalid name: type the workspace's name exactly as shown");

  const first = `team_${workspaceId}`; // as firstTeamWrites names it
  const tickets = db.select({ id: workItems.id }).from(workItems).where(eq(workItems.workspaceId, workspaceId));
  await db.batch([
    // The first team's row stays, for its count: agents stay connected, and a number they still know must not lead to a new ticket.
    db
      .update(teams)
      .set({
        name: workspace.name,
        position: 0,
        triage: true,
        shipsCode: true,
        lastNumber: sql`(SELECT max(last_number) FROM teams WHERE workspace_id = ${workspaceId})`,
      })
      .where(and(eq(teams.id, first), eq(teams.workspaceId, workspaceId))),
    db.delete(teams).where(and(eq(teams.workspaceId, workspaceId), ne(teams.id, first))),
    db.delete(comments).where(inArray(comments.workItemId, tickets)),
    db.delete(handoffs).where(inArray(handoffs.workItemId, tickets)),
    ...WIPED.map((table) => db.delete(table).where(eq(table.workspaceId, workspaceId))),
    ...firstTeamWrites(db, workspace, people.map((person) => person.userId)),
  ]);
}
