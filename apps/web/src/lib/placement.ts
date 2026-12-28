// Which team and which repo a new ticket gets. One rule for people, agents and follow-ups.
import { and, eq } from "drizzle-orm";
import type { Db } from "../db";
import { workItems } from "../db/schema";
import { repoNamed, type RepoRow } from "./repos";
import { teamNamed, teamOfRepo, teamsOf, whichTeam, type Team } from "./teams";
import { repoOf } from "./ticket-repo";

async function read(db: Db, workspaceId: string, ticketId: string, missing: string) {
  const ticket = await db
    .select({ teamId: workItems.teamId, repoId: workItems.repoId })
    .from(workItems)
    .where(and(eq(workItems.id, ticketId), eq(workItems.workspaceId, workspaceId)))
    .get();
  if (!ticket) throw new Error(missing);
  return ticket;
}

/**
 * The team is the one it names, else that of the ticket it follows, of its parent, of its repo, or the only one there is.
 * The repo is the one it names, else that of the ticket it follows or of its parent. `team` and `repo` can be any way to
 * name one, and the tickets are ids.
 */
export async function placeTicket(
  db: Db,
  workspaceId: string,
  input: { team?: string; repo?: string; followsId?: string; parentId?: string },
): Promise<{ team: Team; repo: RepoRow | null }> {
  const found = await teamsOf(db, workspaceId);
  const near = [
    ...(input.followsId ? [await read(db, workspaceId, input.followsId, "Work item not found")] : []),
    ...(input.parentId ? [await read(db, workspaceId, input.parentId, "Parent not found")] : []),
  ];
  const repo = input.repo ? await repoNamed(db, workspaceId, input.repo) : await repoOf(db, workspaceId, near.find((ticket) => ticket.repoId)?.repoId);
  if (input.team) return { team: await teamNamed(db, workspaceId, input.team, found), repo };
  const [nearest] = near.flatMap((ticket) => found.find((team) => team.id === ticket.teamId) ?? []);
  const team = nearest ?? (repo ? teamOfRepo(found, repo) : found.length === 1 ? found[0] : undefined);
  if (!team) throw whichTeam(found);
  return { team, repo };
}
